import prisma from "../config/prisma.js";
import { InvalidDateRangeError, readDateRange } from "../utils/dateRange.js";

const RECENT_ORDERS = 5;
const EARLIEST = new Date(0);
const LATEST = new Date("9999-12-31");

const answerReportError = (res, error, report) => {
  if (error instanceof InvalidDateRangeError) {
    return res.status(400).json({ message: error.message });
  }
  console.error(`${report} error:`, error);
  return res.status(500).json({ message: "Internal server error" });
};

/** Successful online payments, leaving out cancelled orders, whose buyers are owed a refund. */
const sumPayments = async (paidAt) => {
  const { _sum } = await prisma.payment.aggregate({
    where: {
      status: "SUCCESS",
      order: { status: { not: "CANCELLED" } },
      ...(paidAt && { paidAt }),
    },
    _sum: { amount: true },
  });
  return Number(_sum.amount ?? 0);
};

const countCreated = async (createdAt) => {
  const where = createdAt ? { createdAt } : {};
  const [users, listings, orders, barterRequests, revenue] = await Promise.all([
    prisma.user.count({ where }),
    prisma.listing.count({ where }),
    prisma.order.count({ where }),
    prisma.barterRequest.count({ where }),
    sumPayments(createdAt),
  ]);
  return { users, listings, orders, barterRequests, revenue };
};

/** GET /api/admin/stats?from=&to= — all-time totals, plus `range` when dates are given. */
export const getDashboardStats = async (req, res) => {
  try {
    const dates = readDateRange(req.query);
    const [totals, activeListings, range, recentOrders, usersByRole] = await Promise.all([
      countCreated(null),
      prisma.listing.count({ where: { status: "ACTIVE" } }),
      dates && countCreated(dates),
      prisma.order.findMany({
        take: RECENT_ORDERS,
        orderBy: { createdAt: "desc" },
        include: {
          buyer: { select: { id: true, fullName: true } },
          items: { include: { listing: { select: { title: true } } } },
        },
      }),
      prisma.user.groupBy({ by: ["role"], _count: { role: true } }),
    ]);

    return res.status(200).json({
      stats: {
        totalUsers: totals.users,
        totalListings: totals.listings,
        activeListings,
        totalOrders: totals.orders,
        totalBarterRequests: totals.barterRequests,
        platformRevenue: totals.revenue,
      },
      ...(range && { range }),
      usersByRole,
      recentOrders,
    });
  } catch (error) {
    return answerReportError(res, error, "Dashboard stats");
  }
};

/** Adds up rows that share a key: [{ [name]: key, revenue, agentCommission }] */
const totalBy = (rows, name) => {
  const totals = new Map();
  for (const row of rows) {
    const sum = totals.get(row[name]) ?? { [name]: row[name], revenue: 0, agentCommission: 0 };
    sum.revenue += Number(row.revenue);
    sum.agentCommission += Number(row.agentCommission);
    totals.set(row[name], sum);
  }
  return [...totals.values()].map((sum) => ({
    ...sum,
    revenue: Number(sum.revenue.toFixed(2)),
    agentCommission: Number(sum.agentCommission.toFixed(2)),
  }));
};

/**
 * GET /api/admin/revenue?from=&to= — delivered and paid sales by delivery date,
 * in total, by month and by the seller's region, with what agents earned on them.
 */
export const getRevenueReport = async (req, res) => {
  try {
    const dates = readDateRange(req.query);
    const rows = await prisma.$queryRaw`
      SELECT
        to_char(COALESCE(oi."deliveredAt", o."updatedAt"), 'YYYY-MM') AS "month",
        COALESCE(u."region", 'Unknown') AS "region",
        SUM(oi."totalPrice") AS "revenue",
        COALESCE(SUM(ac."amount"), 0) AS "agentCommission"
      FROM "OrderItem" oi
      JOIN "Order" o ON o."id" = oi."orderId"
      JOIN "Listing" l ON l."id" = oi."listingId"
      JOIN "User" u ON u."id" = l."sellerId"
      LEFT JOIN "Payment" p ON p."orderId" = o."id"
      LEFT JOIN "AgentCommission" ac ON ac."orderItemId" = oi."id"
      WHERE oi."status" = 'DELIVERED'
        AND (o."paymentMethod" = 'CASH_ON_DELIVERY' OR p."status" = 'SUCCESS')
        AND COALESCE(oi."deliveredAt", o."updatedAt") >= ${dates?.gte ?? EARLIEST}
        AND COALESCE(oi."deliveredAt", o."updatedAt") < ${dates?.lt ?? LATEST}
      GROUP BY 1, 2
      ORDER BY 1, 2`;

    const [total] = totalBy(rows.map((row) => ({ ...row, all: true })), "all");
    return res.status(200).json({
      totalRevenue: total?.revenue ?? 0,
      agentCommission: total?.agentCommission ?? 0,
      byMonth: totalBy(rows, "month"),
      byRegion: totalBy(rows, "region"),
    });
  } catch (error) {
    return answerReportError(res, error, "Revenue report");
  }
};
