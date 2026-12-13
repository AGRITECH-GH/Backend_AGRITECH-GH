import "../setup/mockExternals.js";
import { beforeEach, describe, it, expect } from "vitest";
import { cleanDb } from "../setup/cleanDb.js";
import { prisma } from "../setup/testSetup.js";
import { createAdmin, createCategory, createFarmer, createListing, createUser } from "../setup/factories.js";
import { makeAuthHeader } from "../setup/auth.js";
import { api } from "../setup/app.js";

let admin;
let agentUser;
let agent;
let buyer;
let farmer;
let otherFarmer;
let category;

beforeEach(async () => {
  await cleanDb();
  admin = await createAdmin();
  buyer = await createUser();
  agentUser = await createUser({ role: "AGENT" });
  agent = await prisma.fieldAgent.create({
    data: { userId: agentUser.id, assignedRegion: "Ashanti", commissionRate: 10 },
  });
  farmer = await createFarmer({ agentId: agent.id });
  otherFarmer = await createFarmer({ region: "Volta" });
  category = await createCategory();
});

const as = (request, user) => request.set("Authorization", makeAuthHeader(user.id, user.role));
const get = async (url, user) => (await as(api.get(url), user)).body;

// One order holding one line per seller
const createOrder = async (lines, overrides = {}) => {
  const items = [];
  for (const { seller, totalPrice } of lines) {
    const listing = await createListing(seller.id, category.id);
    items.push({ listingId: listing.id, quantityOrdered: 1, unitPriceAtOrder: totalPrice, totalPrice });
  }
  return prisma.order.create({
    data: {
      buyerId: buyer.id,
      paymentMethod: "CASH_ON_DELIVERY",
      totalPrice: lines.reduce((sum, line) => sum + line.totalPrice, 0),
      items: { create: items },
      ...overrides,
    },
  });
};

const deliver = async (order, seller) => {
  for (const status of ["CONFIRMED", "DISPATCHED", "DELIVERED"]) {
    const res = await as(api.put(`/api/orders/${order.id}/status`), seller).send({ status });
    expect(res.status).toBe(200);
  }
};

const pay = (order, amount, overrides = {}) =>
  prisma.payment.create({
    data: {
      orderId: order.id,
      payerId: buyer.id,
      amount,
      method: "PAY_ONLINE",
      status: "SUCCESS",
      paidAt: new Date(),
      ...overrides,
    },
  });

describe("Agent commission", () => {
  it("is earned on delivery, only on the agent's own farmers, at the rate of that day", async () => {
    const order = await createOrder([
      { seller: farmer, totalPrice: 55.55 },
      { seller: otherFarmer, totalPrice: 100 },
    ]);
    expect(await get("/api/agents/commission", agentUser)).toMatchObject({ totalEarned: 0, commissions: [] });

    await deliver(order, farmer);
    await deliver(order, otherFarmer);
    await prisma.fieldAgent.update({ where: { id: agent.id }, data: { commissionRate: 2 } });

    const result = await get("/api/agents/commission", agentUser);
    expect(result).toMatchObject({ totalEarned: 5.56, totalPaid: 0, balance: 5.56 });
    expect(result.commissions).toHaveLength(1);
    expect(result.commissions[0]).toMatchObject({ rate: "10", farmer: { id: farmer.id } });

    const { farmers } = await get("/api/agents/my-farmers", agentUser);
    expect(farmers).toHaveLength(1);
    expect(farmers[0]).toMatchObject({ id: farmer.id, totalCommission: 5.56, lastActivity: expect.any(String) });
    expect(farmers[0]).toHaveProperty("profilePhotoUrl");
  });

  it("a recorded payout lowers the balance and can't exceed it, even twice at once", async () => {
    await deliver(await createOrder([{ seller: farmer, totalPrice: 100 }]), farmer);
    const payOut = (amount, user = admin) =>
      as(api.post(`/api/admin/agents/${agent.id}/payouts`), user).send({ amount, reference: "MoMo 1" });

    expect((await payOut(1, agentUser)).status).toBe(403);
    expect((await payOut(0)).status).toBe(400);
    expect((await payOut(10.01)).status).toBe(400);
    const both = await Promise.all([payOut(6), payOut(6)]);
    expect(both.map((res) => res.status).sort()).toEqual([201, 400]);

    const result = await get("/api/agents/commission", agentUser);
    expect(result).toMatchObject({ totalEarned: 10, totalPaid: 6, balance: 4 });
    expect(result.payouts).toHaveLength(1);
  });
});

describe("Admin figures", () => {
  it("the revenue report totals delivered sales by month and region, within the dates", async () => {
    const order = await createOrder([
      { seller: farmer, totalPrice: 100 },
      { seller: otherFarmer, totalPrice: 40 },
    ]);
    await deliver(order, farmer);
    await deliver(order, otherFarmer);
    await createOrder([{ seller: farmer, totalPrice: 999 }]);
    await prisma.orderItem.updateMany({
      where: { listing: { sellerId: otherFarmer.id } },
      data: { deliveredAt: new Date("2026-01-31T23:30:00Z") },
    });

    const all = await get("/api/admin/revenue", admin);
    expect(all).toMatchObject({ totalRevenue: 140, agentCommission: 10 });
    expect(all.byRegion).toEqual([
      { region: "Volta", revenue: 40, agentCommission: 0 },
      { region: "Ashanti", revenue: 100, agentCommission: 10 },
    ]);

    const january = await get("/api/admin/revenue?from=2026-01-01&to=2026-01-31", admin);
    expect(january).toMatchObject({ totalRevenue: 40, byMonth: [{ month: "2026-01", revenue: 40 }] });
  });

  it("stats give active listings, revenue, and counts for a date range", async () => {
    await createListing(farmer.id, category.id, { status: "PAUSED" });
    const paid = await createOrder([{ seller: farmer, totalPrice: 70 }], { paymentMethod: "PAY_ONLINE" });
    await pay(paid, 70);
    const refundDue = await createOrder([{ seller: farmer, totalPrice: 30 }], { status: "CANCELLED" });
    await pay(refundDue, 30);
    await prisma.refund.create({ data: { orderId: refundDue.id, amount: 30 } });

    const now = await get("/api/admin/stats", admin);
    expect(now.stats).toMatchObject({ totalListings: 3, activeListings: 2, totalOrders: 2, platformRevenue: 70 });
    expect(now).not.toHaveProperty("range");

    const old = await get("/api/admin/stats?from=2020-01-01&to=2020-01-31", admin);
    expect(old.range).toEqual({ users: 0, listings: 0, orders: 0, barterRequests: 0, revenue: 0 });
    expect(old.stats.totalOrders).toBe(2);
  });

  it.each(["from=rubbish", "from=2026-02-01&to=2026-01-01"])("refuses the dates %s", async (query) => {
    expect((await as(api.get(`/api/admin/stats?${query}`), admin)).status).toBe(400);
    expect((await as(api.get(`/api/admin/revenue?${query}`), admin)).status).toBe(400);
  });

  it("the orders list refuses an unknown status and always has a page", async () => {
    expect((await as(api.get("/api/admin/orders?status=LOST"), admin)).status).toBe(400);
    expect((await get("/api/admin/orders?status=pending", admin)).pagination.totalPages).toBe(1);
  });
});

describe("A farmer's payments", () => {
  it("lists payments on their orders with only their share", async () => {
    const shared = await createOrder([
      { seller: farmer, totalPrice: 25 },
      { seller: otherFarmer, totalPrice: 75 },
    ]);
    await pay(shared, 100);
    await pay(await createOrder([{ seller: otherFarmer, totalPrice: 9 }]), 9);

    const { payments, pagination } = await get("/api/payments/mine", farmer);
    expect(pagination.total).toBe(1);
    expect(payments[0]).toMatchObject({ orderId: shared.id, amount: "25.00", status: "SUCCESS", method: "PAY_ONLINE" });
    expect(payments[0]).not.toHaveProperty("order");
    expect((await as(api.get("/api/payments/mine"), buyer)).status).toBe(403);
  });
});

describe("Barter paging", () => {
  it("sends a page at a time and refuses an unknown status", async () => {
    const target = await createListing(otherFarmer.id, category.id);
    await prisma.barterRequest.createMany({
      data: Array.from({ length: 3 }, () => ({
        requesterId: farmer.id,
        targetListingId: target.id,
        offeredDescription: "Yams",
      })),
    });

    const second = await get("/api/barter?page=2&limit=2", farmer);
    expect(second.barterRequests).toHaveLength(1);
    expect(second.pagination).toEqual({ total: 3, page: 2, limit: 2, totalPages: 2 });
    expect((await as(api.get("/api/barter?status=LOST"), farmer)).status).toBe(400);
  });
});
