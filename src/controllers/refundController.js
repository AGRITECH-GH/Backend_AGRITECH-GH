import prisma from "../config/prisma.js";
import { sendRefundSentEmail } from "../services/emailService.js";
import { clampPaging } from "../utils/pagination.js";

const REFUND_STATUSES = new Set(["OWED", "SENT"]);

const REFUND_DETAILS = {
  id: true,
  amount: true,
  status: true,
  reference: true,
  createdAt: true,
  sentAt: true,
  orderId: true,
  sentBy: { select: { id: true, fullName: true } },
  items: {
    select: {
      id: true,
      quantityOrdered: true,
      totalPrice: true,
      listing: {
        select: { id: true, title: true, unit: true, seller: { select: { id: true, fullName: true } } },
      },
    },
  },
  order: {
    select: {
      buyer: { select: { id: true, fullName: true, email: true } },
      payment: { select: { amount: true, paidAt: true, paystackReference: true } },
    },
  },
};

/** GET /api/admin/refunds?status=OWED|SENT — longest-waiting first, or latest sent first. */
export const getRefunds = async (req, res) => {
  try {
    const { page, limit } = clampPaging(req.query.page, req.query.limit);
    const status = String(req.query.status || "").trim().toUpperCase();
    if (status && !REFUND_STATUSES.has(status)) {
      return res.status(400).json({ message: "Unknown refund status" });
    }

    const where = status ? { status } : {};
    const [refunds, total, owed] = await Promise.all([
      prisma.refund.findMany({
        where,
        select: REFUND_DETAILS,
        orderBy: [status === "SENT" ? { sentAt: "desc" } : { createdAt: "asc" }, { id: "asc" }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.refund.count({ where }),
      prisma.refund.aggregate({ where: { status: "OWED" }, _count: true, _sum: { amount: true } }),
    ]);

    return res.status(200).json({
      refunds,
      owed: { count: owed._count, amount: Number(owed._sum.amount ?? 0) },
      pagination: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (error) {
    console.error("Get refunds error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * PUT /api/admin/refunds/:id/sent — records a refund the admin made in
 * Paystack, and tells the buyer. It moves no money.
 */
export const markRefundSent = async (req, res) => {
  try {
    const { id } = req.params;

    const { count } = await prisma.refund.updateMany({
      where: { id, status: "OWED" },
      data: {
        status: "SENT",
        reference: req.body.reference,
        sentAt: new Date(),
        sentById: req.user.id,
      },
    });
    const refund = await prisma.refund.findUnique({ where: { id }, select: REFUND_DETAILS });

    if (!refund) {
      return res.status(404).json({ message: "Refund not found" });
    }
    if (count === 0) {
      return res.status(409).json({ message: "This refund was already marked as sent" });
    }

    const { buyer } = refund.order;
    let buyerNotified = false;
    if (buyer.email) {
      try {
        await sendRefundSentEmail({
          email: buyer.email,
          fullName: buyer.fullName,
          orderId: refund.orderId,
          amount: refund.amount,
        });
        buyerNotified = true;
      } catch (error) {
        // The refund was made either way; the admin is told the email wasn't.
        console.error("Refund sent email failed:", error);
      }
    }

    return res.status(200).json({ message: "Refund marked as sent", refund, buyerNotified });
  } catch (error) {
    console.error("Mark refund sent error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};
