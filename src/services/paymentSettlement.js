import prisma from "../config/prisma.js";
import { syncOrderStatus } from "../utils/orderStatus.js";

const PESEWAS_PER_CEDI = 100;

/** Paystack works in the smallest currency unit. */
export const toPesewas = (amount) => Math.round(Number(amount) * PESEWAS_PER_CEDI);

export const isAmountCorrect = (payment, transaction) =>
  transaction.amount === toPesewas(payment.amount);

/**
 * Records a successful Paystack transaction and confirms the order's pending
 * items. Safe to call twice: the webhook and the buyer's return can both arrive.
 */
export const settlePayment = async (payment, transaction) =>
  prisma.$transaction(async (tx) => {
    const { count } = await tx.payment.updateMany({
      where: { id: payment.id, status: { not: "SUCCESS" } },
      data: {
        status: "SUCCESS",
        paidAt: new Date(),
        paystackResponse: transaction,
        transactionRef: String(transaction.id),
      },
    });
    if (count === 0) return;

    // Only pending items: a cancelled one is never brought back.
    await tx.orderItem.updateMany({
      where: { orderId: payment.orderId, status: "PENDING" },
      data: { status: "CONFIRMED" },
    });
    const order = await syncOrderStatus(tx, payment.orderId);
    if (order.status === "CANCELLED") {
      console.error(
        `Payment ${payment.id} arrived for cancelled order ${payment.orderId}: it needs a refund`,
      );
    }
  });
