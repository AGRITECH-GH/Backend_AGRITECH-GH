import prisma from "../config/prisma.js";
import crypto from "crypto";
import { clampPaging } from "../utils/pagination.js";
import { fetchTransaction, startTransaction } from "../services/paystack.js";
import { isAmountCorrect, settlePayment, toPesewas } from "../services/paymentSettlement.js";
import { isPaymentOverdue } from "../services/unpaidOrders.js";

const PAYSTACK_SECRET = process.env.PAYSTACK_SECRET_KEY;

const getPaystackCallbackUrl = () => {
  const clientUrl = (process.env.CLIENT_URL || "").trim().replace(/\/+$/, "");
  const configured = (process.env.PAYSTACK_CALLBACK_URL || "").trim();

  if (!configured) {
    return `${clientUrl}/payments/return`;
  }

  // Accept absolute URLs and normalize relative paths against CLIENT_URL.
  if (/^https?:\/\//i.test(configured)) {
    return configured;
  }

  const normalizedPath = configured.replace(/^\/+/, "");
  return `${clientUrl}/${normalizedPath}`;
};

// Generate unique payment reference
const generateReference = () => {
  return `AGRI-${Date.now()}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
};

export const initializePayment = async (req, res) => {
  try {
    const { orderId } = req.body;

    if (!orderId) {
      return res.status(400).json({ message: "orderId is required" });
    }

    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        buyer: { select: { id: true, email: true, fullName: true } },
        payment: true,
      },
    });

    if (!order) {
      return res.status(404).json({ message: "Order not found" });
    }

    if (order.buyerId !== req.user.id) {
      return res
        .status(403)
        .json({ message: "You can only pay for your own orders" });
    }

    if (order.status === "CANCELLED") {
      return res
        .status(400)
        .json({ message: "Cannot pay for a cancelled order" });
    }

    if (order.paymentMethod !== "PAY_ONLINE") {
      return res.status(400).json({
        message: "Paystack payments are only available for PAY_ONLINE orders",
      });
    }

    // Check if already paid
    if (order.payment && order.payment.status === "SUCCESS") {
      return res
        .status(400)
        .json({ message: "This order has already been paid" });
    }

    // Its stock is about to be released, so don't take money for it
    if (isPaymentOverdue(order)) {
      return res.status(400).json({
        message: "The time to pay for this order has passed. Please place it again.",
      });
    }

    const reference = generateReference();
    const callbackUrl = getPaystackCallbackUrl();

    // Log payment attempt
    await prisma.payment.upsert({
      where: { orderId },
      update: {
        paystackReference: reference,
        attemptCount: { increment: 1 },
        ipAddress: req.ip,
        amount: parseFloat(order.totalPrice),
        method: order.paymentMethod,
      },
      create: {
        orderId,
        payerId: req.user.id,
        amount: parseFloat(order.totalPrice),
        currency: "GHS",
        method: order.paymentMethod,
        paystackReference: reference,
        ipAddress: req.ip,
        attemptCount: 1,
      },
    });

    // Call Paystack initialize endpoint
    const paymentUrl = await startTransaction({
      email: order.buyer.email,
      amount: toPesewas(order.totalPrice),
      reference,
      currency: "GHS",
      callback_url: callbackUrl,
      metadata: {
        orderId: order.id,
        buyerId: req.user.id,
        fullName: order.buyer.fullName,
      },
    });

    return res.status(200).json({
      message: "Payment initialized",
      paymentUrl,
      reference,
      amount: parseFloat(order.totalPrice),
      currency: "GHS",
    });
  } catch (error) {
    console.error("Initialize payment error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

export const verifyPayment = async (req, res) => {
  try {
    const { reference } = req.params;

    if (!reference) {
      return res.status(400).json({ message: "Reference is required" });
    }

    // Find payment by reference
    const payment = await prisma.payment.findUnique({
      where: { paystackReference: reference },
      include: { order: true },
    });

    if (!payment) {
      return res.status(404).json({ message: "Payment not found" });
    }

    if (payment.payerId !== req.user.id) {
      return res.status(403).json({ message: "Unauthorized" });
    }

    if (payment.status === "SUCCESS") {
      return res
        .status(200)
        .json({ message: "Payment already verified", status: payment.status, payment });
    }

    // Verify with Paystack
    const transaction = await fetchTransaction(reference);

    if (transaction.status === "success") {
      // Verify amount matches — security check
      if (!isAmountCorrect(payment, transaction)) {
        console.error(`Amount mismatch for payment ${payment.id}: got ${transaction.amount}`);
        return res.status(400).json({ message: "Payment amount mismatch" });
      }

      await settlePayment(payment, transaction);

      return res
        .status(200)
        .json({ message: "Payment verified successfully", status: "SUCCESS" });
    } else {
      // The webhook may have recorded a success meanwhile; never overwrite that
      await prisma.payment.updateMany({
        where: { id: payment.id, status: { not: "SUCCESS" } },
        data: {
          status: "FAILED",
          paystackResponse: transaction,
        },
      });
      return res.status(400).json({ message: "Payment failed", status: transaction.status });
    }
  } catch (error) {
    console.error("Verify payment error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

export const paystackWebhook = async (req, res) => {
  try {
    const signature = req.headers["x-paystack-signature"];
    const rawBody = Buffer.isBuffer(req.body)
      ? req.body
      : Buffer.from(
          typeof req.body === "string"
            ? req.body
            : JSON.stringify(req.body || {}),
        );

    // Verify webhook signature (constant-time comparison)
    const hash = crypto
      .createHmac("sha512", PAYSTACK_SECRET)
      .update(rawBody)
      .digest("hex");

    const signatureValid =
      typeof signature === "string" &&
      signature.length > 0 &&
      Buffer.from(hash, "utf8").length ===
        Buffer.from(signature, "utf8").length &&
      crypto.timingSafeEqual(
        Buffer.from(hash, "utf8"),
        Buffer.from(signature, "utf8"),
      );

    if (!signatureValid) {
      console.error("Invalid webhook signature");
      return res.status(401).json({ message: "Invalid signature" });
    }

    const payload = Buffer.isBuffer(req.body)
      ? JSON.parse(req.body.toString("utf8"))
      : req.body;

    const { event, data } = payload || {};

    if (event === "charge.success") {
      const { reference } = data || {};

      const payment = await prisma.payment.findUnique({
        where: { paystackReference: reference },
      });

      if (!payment) {
        console.error(`Webhook: payment not found for reference ${reference}`);
        return res.status(200).json({ message: "OK" }); // Always return 200 to Paystack
      }

      if (payment.status === "SUCCESS") {
        return res.status(200).json({ message: "OK" }); // Already processed
      }

      // Verify amount
      if (!isAmountCorrect(payment, data)) {
        console.error(`Webhook amount mismatch for payment ${payment.id}: got ${data.amount}`);
        return res.status(200).json({ message: "OK" });
      }

      await settlePayment(payment, data);

      console.log(`Payment completed via webhook: ${reference}`);
    }

    // Always return 200 to Paystack immediately
    return res.status(200).json({ message: "OK" });
  } catch (error) {
    console.error("Webhook error:", error);
    return res.status(200).json({ message: "OK" }); // Always 200 to prevent Paystack retries
  }
};

export const getPaymentStatus = async (req, res) => {
  try {
    const { orderId } = req.params;

    const payment = await prisma.payment.findUnique({
      where: { orderId },
      select: {
        id: true,
        amount: true,
        currency: true,
        status: true,
        method: true,
        paidAt: true,
        paystackReference: true,
        createdAt: true,
        order: { select: { buyerId: true } },
      },
    });

    if (!payment) {
      return res
        .status(404)
        .json({ message: "No payment found for this order" });
    }

    if (payment.order.buyerId !== req.user.id && req.user.role !== "ADMIN") {
      return res.status(403).json({ message: "Unauthorized" });
    }

    const { order: _order, ...paymentData } = payment;
    return res.status(200).json({ payment: paymentData });
  } catch (error) {
    console.error("Get payment status error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * GET /api/payments/mine — payments on the signed-in seller's orders, newest
 * first. `amount` is the seller's share: an order can hold other sellers' items.
 */
export const getMySalesPayments = async (req, res) => {
  try {
    const { page, limit } = clampPaging(req.query.page, req.query.limit);
    const ownItems = { listing: { sellerId: req.user.id } };
    const where = { order: { items: { some: ownItems } } };

    const [payments, total] = await Promise.all([
      prisma.payment.findMany({
        where,
        select: {
          id: true,
          orderId: true,
          currency: true,
          method: true,
          status: true,
          paidAt: true,
          createdAt: true,
          order: { select: { items: { where: ownItems, select: { totalPrice: true } } } },
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.payment.count({ where }),
    ]);

    return res.status(200).json({
      payments: payments.map(({ order, ...payment }) => ({
        ...payment,
        amount: order.items.reduce((sum, item) => sum + Number(item.totalPrice), 0).toFixed(2),
      })),
      pagination: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (error) {
    console.error("Get sales payments error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};
