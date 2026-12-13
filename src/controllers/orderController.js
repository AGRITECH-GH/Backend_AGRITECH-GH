import prisma from "../config/prisma.js";
import { announceRefunds } from "../services/refunds.js";
import { clampPaging } from "../utils/pagination.js";
import { checkCartItems, parseCartItemIds, pickCartItems } from "../utils/cartCheckout.js";
import { OutOfStockError, takeStock } from "../utils/listingStock.js";
import { ORDER_TRANSITIONS, deriveOrderStatus, moveOrderItems } from "../utils/orderStatus.js";

// OWASP A03 – Injection: only these payment methods are accepted.
const ALLOWED_PAYMENT_METHODS = new Set(["CASH_ON_DELIVERY", "PAY_ONLINE"]);

// Allow-list for order status filter in getMyOrders
const ALLOWED_ORDER_STATUSES = new Set([
  "PENDING",
  "CONFIRMED",
  "DISPATCHED",
  "DELIVERED",
  "CANCELLED",
]);

const isSoldBy = (item, userId) => item.listing.seller.id === userId;

/**
 * An order as this user should see it. A seller gets only their own items,
 * with the total and status of that share; `orderStatus` is the whole order's.
 */
const viewOrderAs = (order, user) => {
  const seesWholeOrder =
    order.buyerId === user.id || order.agentId === user.id || user.role === "ADMIN";
  if (seesWholeOrder) return { ...order, sellerStatus: null };

  const items = order.items.filter((item) => isSoldBy(item, user.id));
  const sellerStatus = deriveOrderStatus(items);
  return {
    ...order,
    items,
    totalPrice: items.reduce((sum, item) => sum + Number(item.totalPrice), 0).toFixed(2),
    status: sellerStatus,
    sellerStatus,
    orderStatus: order.status,
  };
};

export const createOrder = async (req, res) => {
  try {
    const { paymentMethod, deliveryAddress, notes } = req.body;

    if (!paymentMethod) {
      return res.status(400).json({ message: "paymentMethod is required" });
    }

    // Validate payment method against allow-list (OWASP A03)
    const normalizedMethod = String(paymentMethod).trim().toUpperCase();
    if (!ALLOWED_PAYMENT_METHODS.has(normalizedMethod)) {
      return res.status(400).json({
        message: `paymentMethod must be one of: ${[...ALLOWED_PAYMENT_METHODS].join(", ")}`,
      });
    }

    // Enforce field length limits to prevent oversized DB writes (OWASP A04)
    if (deliveryAddress && String(deliveryAddress).length > 300) {
      return res
        .status(400)
        .json({ message: "deliveryAddress must be at most 300 characters" });
    }
    if (notes && String(notes).length > 500) {
      return res
        .status(400)
        .json({ message: "notes must be at most 500 characters" });
    }

    const cart = await prisma.cart.findUnique({
      where: { userId: req.user.id },
      include: { items: { include: { listing: true } } },
    });

    if (!cart || cart.items.length === 0) {
      return res.status(400).json({ message: "Your cart is empty" });
    }

    const cartItems = pickCartItems(cart.items, parseCartItemIds(req.body.cartItemIds));
    if (!cartItems || cartItems.length === 0) {
      return res
        .status(400)
        .json({ message: "Some of the chosen items are no longer in your cart" });
    }

    const { issues, lines, total } = checkCartItems(cartItems);
    if (issues.length > 0) {
      return res
        .status(400)
        .json({ message: "Some items in your cart have issues", issues });
    }

    // Create order + order items + reduce stock + empty the cart in one transaction
    const order = await prisma.$transaction(async (tx) => {
      const newOrder = await tx.order.create({
        data: {
          totalPrice: total,
          paymentMethod: normalizedMethod,
          deliveryAddress,
          notes,
          buyerId: req.user.id,
          items: { create: lines },
        },
        include: {
          items: {
            include: {
              listing: { select: { id: true, title: true, unit: true } },
            },
          },
        },
      });

      for (const line of lines) {
        await takeStock(tx, line.listingId, line.quantityOrdered);
      }

      // Items the buyer left out stay in the cart
      await tx.cartItem.deleteMany({
        where: { id: { in: cartItems.map((item) => item.id) } },
      });

      return newOrder;
    });

    return res
      .status(201)
      .json({ message: "Order placed successfully", order });
  } catch (error) {
    if (error instanceof OutOfStockError) {
      return res.status(409).json({
        message: "An item sold out while you were ordering. Check your cart and try again.",
      });
    }
    console.error("Create order error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

export const getMyOrders = async (req, res) => {
  try {
    const { role, id } = req.user;
    const { status } = req.query;
    const { page, limit } = clampPaging(req.query.page, req.query.limit);

    // Unknown statuses are ignored, so a client sending an old one still gets its orders.
    const normalizedStatus = String(status || "").trim().toUpperCase();
    const statusFilter = ALLOWED_ORDER_STATUSES.has(normalizedStatus)
      ? { status: normalizedStatus }
      : {};

    // Sellers filter by the status of their own items, which is the one they see.
    const isSeller = role === "FARMER" || role === "AGENT";
    const filters = isSeller
      ? { items: { some: { listing: { sellerId: id }, ...statusFilter } } }
      : { ...(role === "BUYER" && { buyerId: id }), ...statusFilter };

    const skip = (page - 1) * limit;

    const [orders, total] = await Promise.all([
      prisma.order.findMany({
        where: filters,
        include: {
          items: {
            include: {
              listing: { 
                select: { 
                  id: true, 
                  title: true, 
                  unit: true,
                  images: true,
                  seller: { select: { id: true, fullName: true } }
                } 
              },
            },
          },
          buyer: { select: { id: true, fullName: true, email: true } },
          payment: { select: { status: true, method: true, paidAt: true } },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      prisma.order.count({ where: filters }),
    ]);

    return res.status(200).json({
      orders: orders.map((order) => viewOrderAs(order, req.user)),
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    console.error("Get orders error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

export const getOrderById = async (req, res) => {
  try {
    const { id } = req.params;

    const order = await prisma.order.findUnique({
      where: { id },
      include: {
        items: {
          include: {
            listing: {
              select: {
                id: true,
                title: true,
                unit: true,
                pricePerUnit: true,
                images: true,
                seller: { select: { id: true, fullName: true } },
              },
            },
          },
        },
        buyer: { select: { id: true, fullName: true, email: true } },
        agent: { select: { id: true, fullName: true } },
        // Leaves out the raw Paystack reply and the buyer's IP address
        payment: {
          select: {
            id: true,
            amount: true,
            currency: true,
            method: true,
            status: true,
            paidAt: true,
            paystackReference: true,
            transactionRef: true,
            createdAt: true,
          },
        },
      },
    });

    if (!order) {
      return res.status(404).json({ message: "Order not found" });
    }

    const isBuyer = order.buyerId === req.user.id;
    const isSeller = order.items.some((item) => isSoldBy(item, req.user.id));
    const isAgent = order.agentId === req.user.id;
    const isAdmin = req.user.role === "ADMIN";

    if (!isBuyer && !isSeller && !isAgent && !isAdmin) {
      return res
        .status(403)
        .json({ message: "You do not have access to this order" });
    }

    return res.status(200).json({ order: viewOrderAs(order, req.user) });
  } catch (error) {
    console.error("Get order error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * The items this user acts on (OWASP A01). Each seller only changes their own
 * lines of a multi-seller order; the assigned agent and the buyer act on it all.
 */
const getItemsToChange = (order, userId) => {
  const ownItems = order.items.filter((item) => item.listing.sellerId === userId);
  return order.agentId === userId || order.buyerId === userId ? order.items : ownItems;
};

/** Why the items can't move to this status, or null when they can. */
const describeMoveProblem = ({ order, items, status, isBuyer }) => {
  const current = deriveOrderStatus(items);

  if (isBuyer) {
    if (status !== "CANCELLED") return "Buyers can only cancel orders";
    const isUntouched = items.every((item) => ["PENDING", "CANCELLED"].includes(item.status));
    return current === "PENDING" && isUntouched
      ? null
      : "You can only cancel an order no seller has confirmed yet";
  }

  const allowed = ORDER_TRANSITIONS[current];
  if (allowed.length === 0) return `Order is already ${current.toLowerCase()}`;
  if (!allowed.includes(status)) {
    return `Cannot change order status from ${current} to ${status}. Allowed: ${allowed.join(", ")}`;
  }

  const isUnpaidOnline =
    order.paymentMethod === "PAY_ONLINE" && order.payment?.status !== "SUCCESS";
  if (status === "DELIVERED" && isUnpaidOnline) {
    return "Online orders can only be delivered after payment succeeds";
  }
  return null;
};

export const updateOrderStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const status = String(req.body?.status || "").trim().toUpperCase();

    if (!status) {
      return res.status(400).json({ message: "Status is required" });
    }

    const order = await prisma.order.findUnique({
      where: { id },
      include: {
        items: { include: { listing: { select: { sellerId: true } } } },
        payment: { select: { status: true } },
      },
    });

    if (!order) {
      return res.status(404).json({ message: "Order not found" });
    }

    const items = getItemsToChange(order, req.user.id);
    if (items.length === 0) {
      return res
        .status(403)
        .json({ message: "You do not have access to this order" });
    }

    const isBuyer = order.buyerId === req.user.id;
    const problem = describeMoveProblem({ order, items, status, isBuyer });
    if (problem) {
      return res.status(400).json({ message: problem });
    }

    // An agent's order can hold items at different stages: only those that may make this move do.
    const movableItems = items.filter((item) => ORDER_TRANSITIONS[item.status].includes(status));
    await prisma.$transaction((tx) => moveOrderItems(tx, id, movableItems, status));
    if (status === "CANCELLED") await announceRefunds(id);

    return res
      .status(200)
      .json({ message: `Order status updated to ${status}` });
  } catch (error) {
    console.error("Update order status error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};
