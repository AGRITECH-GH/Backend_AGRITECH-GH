import prisma from "../config/prisma.js";
import {
  COMMISSION_RANGE,
  COMMISSION_RANGE_MESSAGE,
  isCommissionRateAllowed,
} from "../config/commission.js";
import { announceRateChange, getCommissionBalance } from "../services/agentCommission.js";
import { clampPaging } from "../utils/pagination.js";

class PayoutTooLargeError extends Error {}

/** GET /api/agents/commission-range — public: the sign-up form shows it. */
export const getCommissionRange = (_req, res) => res.status(200).json(COMMISSION_RANGE);

/** PUT /api/agents/commission-rate — applies to sales delivered from now on, and tells the agent's farmers. */
export const updateMyCommissionRate = async (req, res) => {
  try {
    const { commissionRate } = req.body;
    if (!isCommissionRateAllowed(commissionRate)) {
      return res.status(400).json({ message: COMMISSION_RANGE_MESSAGE });
    }

    const agent = await prisma.fieldAgent.findUnique({ where: { userId: req.user.id } });
    if (!agent) {
      return res.status(404).json({ message: "Agent profile not found" });
    }

    const updated = await prisma.$transaction(async (tx) => {
      await announceRateChange(tx, agent.id, agent.commissionRate, commissionRate);
      return tx.fieldAgent.update({
        where: { id: agent.id },
        data: { commissionRate: Number(commissionRate) },
        select: { commissionRate: true },
      });
    });

    return res
      .status(200)
      .json({ message: "Commission rate updated", commissionRate: updated.commissionRate });
  } catch (error) {
    console.error("Update commission rate error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** GET /api/agents/commission — the signed-in agent's totals, earnings (paged) and payouts. */
export const getMyCommission = async (req, res) => {
  try {
    const { page, limit } = clampPaging(req.query.page, req.query.limit);
    const agent = await prisma.fieldAgent.findUnique({ where: { userId: req.user.id } });
    if (!agent) {
      return res.status(404).json({ message: "Agent profile not found" });
    }

    const where = { agentId: agent.id };
    const [totals, commissions, total, payouts] = await Promise.all([
      getCommissionBalance(agent.id),
      prisma.agentCommission.findMany({
        where,
        select: {
          id: true,
          saleAmount: true,
          rate: true,
          amount: true,
          earnedAt: true,
          farmer: { select: { id: true, fullName: true } },
          orderItem: { select: { orderId: true, listing: { select: { id: true, title: true } } } },
        },
        orderBy: [{ earnedAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.agentCommission.count({ where }),
      prisma.agentPayout.findMany({
        where,
        select: { id: true, amount: true, reference: true, paidAt: true },
        orderBy: { paidAt: "desc" },
      }),
    ]);

    return res.status(200).json({
      commissionRate: agent.commissionRate,
      ...totals,
      commissions,
      payouts,
      pagination: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (error) {
    console.error("Get commission error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * POST /api/admin/agents/:agentId/payouts — records a payout made outside the
 * app. It moves no money.
 */
export const recordPayout = async (req, res) => {
  try {
    const { agentId } = req.params;
    const amount = Number(Number(req.body.amount).toFixed(2));

    const agent = await prisma.fieldAgent.findUnique({ where: { id: agentId } });
    if (!agent) {
      return res.status(404).json({ message: "Agent not found" });
    }

    const payout = await prisma.$transaction(async (tx) => {
      // Locks the agent, so two payouts at once can't both spend the same balance
      await tx.$queryRaw`SELECT "id" FROM "FieldAgent" WHERE "id" = ${agentId} FOR UPDATE`;
      const { balance } = await getCommissionBalance(agentId, tx);
      if (amount > balance) {
        throw new PayoutTooLargeError(`This agent is only owed ${balance.toFixed(2)}`);
      }
      return tx.agentPayout.create({
        data: {
          agentId,
          amount,
          reference: req.body.reference || null,
          recordedById: req.user.id,
        },
      });
    });

    return res.status(201).json({ message: "Payout recorded", payout });
  } catch (error) {
    if (error instanceof PayoutTooLargeError) {
      return res.status(400).json({ message: error.message });
    }
    console.error("Record payout error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};
