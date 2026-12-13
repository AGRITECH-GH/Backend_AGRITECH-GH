import prisma from "../config/prisma.js";
import { syncOrderStatus } from "../utils/orderStatus.js";
import { announceRefunds, recordRefundOwed } from "./refunds.js";

const PESEWAS_PER_CEDI = 100;

/** Paystack works in the smallest currency unit. */
export const toPesewas = (amount) => Math.round(Number(amount) * PESEWAS_PER_CEDI);

export const isAmountCorrect = (payment, transaction) =>
  transaction.amount === toPesewas(payment.amount);

/**
 * Records a successful Paystack transaction and confirms the order's pending
 * items. Items cancelled before the money arrived are owed back. Safe to call twice: the webhook and the buyer's return can both arrive.
 */
export const settlePayment = async (payment, transaction) => {
  await prisma.$transaction(async (tx) => {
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
    await syncOrderStatus(tx, payment.orderId);
    await recordRefundOwed(tx, payment.orderId);
  });
  await announceRefunds(payment.orderId);
};
