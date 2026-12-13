import "../setup/mockExternals.js";
import { beforeEach, describe, it, expect } from "vitest";
import { cleanDb } from "../setup/cleanDb.js";
import { prisma } from "../setup/testSetup.js";
import { createCategory, createFarmer, createListing, createUser } from "../setup/factories.js";
import { makeAuthHeader } from "../setup/auth.js";
import { api } from "../setup/app.js";

let agentUser;

beforeEach(async () => {
  await cleanDb();
  agentUser = await createUser({ role: "AGENT" });
});

const as = (request, user = agentUser) => request.set("Authorization", makeAuthHeader(user.id, user.role));
const OUT_OF_RANGE = ["1.99", "10.01", "-5", "100"];
const MESSAGE = "Commission rate must be between 2% and 10%";

const createProfile = (commissionRate) =>
  prisma.fieldAgent.create({
    data: { userId: agentUser.id, assignedRegion: "Volta", commissionRate, bio: "Ho" },
  });

describe("The allowed commission range", () => {
  it("is public, so the sign-up form can show it", async () => {
    expect((await api.get("/api/agents/commission-range")).body).toEqual({ min: 2, max: 10, suggested: 5 });
  });

  it("is enforced at sign-up, leaving no account behind", async () => {
    const signUp = (commissionRate) =>
      api.post("/api/auth/register").send({
        fullName: "Yaw Agent",
        email: "yaw@test.com",
        password: "Harvest2026",
        role: "AGENT",
        assignedRegion: "Volta",
        commissionRate,
      });
    for (const rate of OUT_OF_RANGE) {
      expect((await signUp(rate)).body.message).toBe(MESSAGE);
    }
    expect(await prisma.user.count({ where: { email: "yaw@test.com" } })).toBe(0);
    expect((await signUp("2")).status).toBe(201);
  });

  it("is enforced on the agent profile", async () => {
    const register = (commissionRate) =>
      as(api.post("/api/agents/register")).send({ assignedRegion: "Volta", commissionRate });
    for (const rate of OUT_OF_RANGE) {
      expect((await register(rate)).body.message).toBe(MESSAGE);
    }
    expect((await register(10)).status).toBe(201);
  });

  it("is enforced when an agent changes their rate", async () => {
    const change = (commissionRate, user) =>
      as(api.put("/api/agents/commission-rate"), user).send({ commissionRate });
    expect((await change(5)).status).toBe(404);

    await createProfile(5);
    for (const rate of [...OUT_OF_RANGE, "5abc", ""]) {
      expect((await change(rate)).status).toBe(400);
    }
    expect((await change(7.5, await createFarmer())).status).toBe(403);
    expect((await change(7.5)).body.commissionRate).toBe("7.5");
    expect((await as(api.get("/api/agents/commission"))).body.commissionRate).toBe("7.5");
  });

  it("asks an agent with an older rate for a new one", async () => {
    await prisma.user.update({ where: { id: agentUser.id }, data: { phoneNumber: "0240000000" } });
    await createProfile(40);
    const readStatus = async () => (await as(api.get("/api/auth/role-setup-status"))).body;
    expect(await readStatus()).toMatchObject({ roleSetupComplete: false, missingFields: ["commissionRate"] });

    const save = (body) => as(api.post("/api/auth/complete-role-setup")).send(body);
    expect((await save({})).body.message).toBe(MESSAGE);
    expect((await save({ commissionRate: "8" })).body.roleSetupComplete).toBe(true);
    expect((await readStatus()).roleSetupComplete).toBe(true);
  });

  it("tells the agent's own farmers, and only when the rate really changes", async () => {
    const agent = await createProfile(5);
    const farmer = await createFarmer({ agentId: agent.id });
    await createFarmer();
    const change = (commissionRate) =>
      as(api.put("/api/agents/commission-rate")).send({ commissionRate });

    await change(5);
    await change(11);
    expect(await prisma.notification.count()).toBe(0);

    await change(7.5);
    const { body } = await as(api.get("/api/notifications"), farmer);
    expect(body.notifications).toHaveLength(1);
    expect(body.notifications[0].message).toContain("from 5% to 7.5%");

    // Role setup can change the rate too
    await as(api.post("/api/auth/complete-role-setup")).send({ phoneNumber: "0240000000", commissionRate: "3" });
    const messages = (await prisma.notification.findMany()).map((notification) => notification.message);
    expect(messages).toHaveLength(2);
    expect(messages.some((message) => message.includes("from 7.5% to 3%"))).toBe(true);
  });

  it("limits what an older rate earns until it is changed", async () => {
    const agent = await createProfile(40);
    const farmer = await createFarmer({ agentId: agent.id });
    const listing = await createListing(farmer.id, (await createCategory()).id);
    const order = await prisma.order.create({
      data: {
        buyerId: (await createUser()).id,
        paymentMethod: "CASH_ON_DELIVERY",
        totalPrice: 100,
        status: "DISPATCHED",
        items: {
          create: { listingId: listing.id, quantityOrdered: 1, unitPriceAtOrder: 100, totalPrice: 100, status: "DISPATCHED" },
        },
      },
    });
    const res = await as(api.put(`/api/orders/${order.id}/status`), farmer).send({ status: "DELIVERED" });
    expect(res.status).toBe(200);

    const commission = await prisma.agentCommission.findFirst();
    expect([Number(commission.rate), Number(commission.amount)]).toEqual([10, 10]);
  });
});
