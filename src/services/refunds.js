import { Prisma } from "../../prisma/prisma-client-js/index.js";
import prisma from "../config/prisma.js";
import { sendRefundOwedAdminEmail, sendRefundOwedBuyerEmail } from "./emailService.js";

/**
 * Records what a buyer is owed for cancelled items they had paid for. Call it
 * inside the transaction, after the order's status was synced: that locks the
 * order, so two cancellations at once can't both claim the same items.
 */
export const recordRefundOwed = async (tx, orderId) => {
  const payment = await tx.payment.findUnique({
    where: { orderId },
    select: { status: true },
  });
  if (payment?.status !== "SUCCESS") return;

  const items = await tx.orderItem.findMany({
    where: { orderId, status: "CANCELLED", refundId: null },
    select: { id: true, totalPrice: true },
  });
  if (items.length === 0) return;

  await tx.refund.create({
    data: {
      orderId,
      amount: Prisma.Decimal.sum(...items.map((item) => item.totalPrice)),
      items: { connect: items.map(({ id }) => ({ id })) },
    },
  });
};

const emailAboutRefund = async (refund) => {
  const admins = await prisma.user.findMany({
    where: { role: "ADMIN", isActive: true, email: { not: null } },
    select: { email: true, fullName: true },
  });
  const { buyer } = refund.order;
  const details = { orderId: refund.orderId, amount: refund.amount };

  const results = await Promise.allSettled([
    ...admins.map((admin) =>
      sendRefundOwedAdminEmail({ ...details, email: admin.email, fullName: admin.fullName, buyerName: buyer.fullName }),
    ),
    ...(buyer.email
      ? [sendRefundOwedBuyerEmail({ ...details, email: buyer.email, fullName: buyer.fullName })]
      : []),
  ]);

  const failures = results.filter((result) => result.status === "rejected");
  failures.forEach(({ reason }) => console.error(`Refund email for order ${refund.orderId} failed:`, reason));
  return results.length === 0 || failures.length < results.length;
};

/**
 * Emails the admins and the buyer about refunds nobody was told about yet, for
 * one order or all of them. Never throws: the refund is already recorded, and
 * the daily job tries again when no email got through.
 */
export const announceRefunds = async (orderId) => {
  try {
    const refunds = await prisma.refund.findMany({
      where: { announcedAt: null, status: "OWED", ...(orderId && { orderId }) },
      include: { order: { select: { buyer: { select: { email: true, fullName: true } } } } },
    });

    for (const refund of refunds) {
      // Claimed first, so two callers don't both send
      const { count } = await prisma.refund.updateMany({
        where: { id: refund.id, announcedAt: null },
        data: { announcedAt: new Date() },
      });
      if (count === 1 && !(await emailAboutRefund(refund))) {
        await prisma.refund.update({ where: { id: refund.id }, data: { announcedAt: null } });
      }
    }
  } catch (error) {
    console.error("Announcing refunds failed:", error);
  }
};
