import prisma from "../config/prisma.js";
import { createNotification } from "../controllers/notificationController.js";
import { moveOrderItems } from "../utils/orderStatus.js";
import { isAmountCorrect, settlePayment } from "./paymentSettlement.js";
import { fetchTransaction, isUnknownReference } from "./paystack.js";

const HOUR_MS = 60 * 60 * 1000;
const DEFAULT_PAYMENT_WINDOW_HOURS = 24;
const BATCH_SIZE = 100;
// Paystack still expects these to finish, so the order must wait
const UNFINISHED_STATUSES = new Set(["ongoing", "pending", "processing", "queued"]);

const getPaymentWindowMs = () => {
  const hours = Number(process.env.UNPAID_ORDER_HOURS);
  return (hours > 0 ? hours : DEFAULT_PAYMENT_WINDOW_HOURS) * HOUR_MS;
};

/** Whether an online order has waited too long for its payment. */
export const isPaymentOverdue = (order, now = new Date()) =>
  order.createdAt.getTime() + getPaymentWindowMs() <= now.getTime();

const findOverdueOrders = (now) =>
  prisma.order.findMany({
    where: {
      paymentMethod: "PAY_ONLINE",
      createdAt: { lte: new Date(now.getTime() - getPaymentWindowMs()) },
      status: { in: ["PENDING", "CONFIRMED"] },
      items: { none: { status: { in: ["DISPATCHED", "DELIVERED"] } } },
      OR: [{ payment: null }, { payment: { status: { in: ["PENDING", "FAILED"] } } }],
    },
    include: { items: true, payment: true },
    orderBy: { createdAt: "asc" },
    take: BATCH_SIZE,
  });

const lookUpTransaction = async (payment) => {
  if (!payment?.paystackReference) return null;
  try {
    return await fetchTransaction(payment.paystackReference);
  } catch (error) {
    if (isUnknownReference(error)) return null;
    throw error;
  }
};

const cancelUnpaidOrder = async (order) => {
  await prisma.$transaction(async (tx) => {
    const payment = await tx.payment.findUnique({ where: { orderId: order.id } });
    if (payment?.status === "SUCCESS") return;
    const openItems = order.items.filter((item) => item.status !== "CANCELLED");
    await moveOrderItems(tx, order.id, openItems, "CANCELLED");
  });
  await createNotification({
    userId: order.buyerId,
    type: "ORDER",
    title: "Order cancelled",
    message: `Order #${order.id.slice(-8).toUpperCase()} was cancelled because it wasn't paid in time.`,
    referenceId: order.id,
  });
};

/** Asks Paystack before cancelling, in case the payment went through but we never heard. */
const resolveOverdueOrder = async (order) => {
  const transaction = await lookUpTransaction(order.payment);

  if (UNFINISHED_STATUSES.has(transaction?.status)) return;
  if (transaction?.status === "success") {
    if (!isAmountCorrect(order.payment, transaction)) {
      throw new Error(`Paid amount doesn't match payment ${order.payment.id}`);
    }
    await settlePayment(order.payment, transaction);
    return;
  }
  await cancelUnpaidOrder(order);
};

/** Cancels online orders nobody paid for in time and puts their stock back. */
export const releaseUnpaidOrders = async (now = new Date()) => {
  const orders = await findOverdueOrders(now);
  for (const order of orders) {
    try {
      await resolveOverdueOrder(order);
    } catch (error) {
      // One order that can't be checked mustn't hold up the rest; the next run retries it.
      console.error(`Releasing unpaid order ${order.id} failed:`, error.message);
    }
  }
};
