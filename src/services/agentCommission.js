import { clampCommissionRate } from "../config/commission.js";
import prisma from "../config/prisma.js";

/**
 * Records the commission a farmer's agent earns on a delivered item (call
 * inside a transaction). Delivery means paid: cash changes hands then, and an
 * unpaid online order can't be delivered. The rate is stored with the sale, so
 * changing it later doesn't change what was already earned.
 */
export const recordCommission = async (tx, orderItemId) => {
  const item = await tx.orderItem.findUnique({
    where: { id: orderItemId },
    select: {
      totalPrice: true,
      listing: { select: { seller: { select: { id: true, managedBy: true } } } },
    },
  });
  const { id: farmerId, managedBy: agent } = item.listing.seller;
  if (!agent) return;

  const rate = clampCommissionRate(agent.commissionRate);

  await tx.agentCommission.create({
    data: {
      agentId: agent.id,
      farmerId,
      orderItemId,
      saleAmount: item.totalPrice,
      rate,
      amount: item.totalPrice.mul(rate).div(100).toDecimalPlaces(2),
    },
  });
};

/** What an agent has earned, been paid and is still owed. */
export const getCommissionBalance = async (agentId, client = prisma) => {
  const [earned, paid] = await Promise.all([
    client.agentCommission.aggregate({ where: { agentId }, _sum: { amount: true } }),
    client.agentPayout.aggregate({ where: { agentId }, _sum: { amount: true } }),
  ]);
  const totalEarned = Number(earned._sum.amount ?? 0);
  const totalPaid = Number(paid._sum.amount ?? 0);
  return { totalEarned, totalPaid, balance: Number((totalEarned - totalPaid).toFixed(2)) };
};
