import { sendMail } from "../setup/mockExternals.js";
import axios from "axios";
import { beforeEach, describe, it, expect } from "vitest";
import { cleanDb } from "../setup/cleanDb.js";
import { prisma } from "../setup/testSetup.js";
import { createAdmin, createCategory, createFarmer, createListing, createUser } from "../setup/factories.js";
import { makeAuthHeader } from "../setup/auth.js";
import { api } from "../setup/app.js";
import { announceRefunds } from "../../src/services/refunds.js";

const sentEmails = () => sendMail.mock.calls.map(([{ to, subject }]) => ({ to, subject }));

let admin;
let buyer;
let farmerA;
let farmerB;
let order;

beforeEach(async () => {
  await cleanDb();
  sendMail.mockClear();
  admin = await createAdmin();
  buyer = await createUser();
  farmerA = await createFarmer();
  farmerB = await createFarmer();
  const category = await createCategory();
  const line = async (farmer, totalPrice) => ({
    listingId: (await createListing(farmer.id, category.id)).id,
    quantityOrdered: 1,
    unitPriceAtOrder: totalPrice,
    totalPrice,
    status: "CONFIRMED",
  });
  order = await prisma.order.create({
    data: {
      buyerId: buyer.id,
      paymentMethod: "PAY_ONLINE",
      totalPrice: 100.3,
      status: "CONFIRMED",
      items: { create: [await line(farmerA, 30.1), await line(farmerB, 70.2)] },
    },
  });
});

const as = (request, user) => request.set("Authorization", makeAuthHeader(user.id, user.role));
const pay = (status = "SUCCESS") =>
  prisma.payment.create({
    data: {
      orderId: order.id,
      payerId: buyer.id,
      amount: 100.3,
      method: "PAY_ONLINE",
      status,
      paidAt: status === "SUCCESS" ? new Date() : null,
      paystackReference: "REF-1",
    },
  });
const cancel = (farmer) =>
  as(api.put(`/api/orders/${order.id}/status`), farmer).send({ status: "CANCELLED" });
const listRefunds = async (query = "") => (await as(api.get(`/api/admin/refunds${query}`), admin)).body;
const markSent = (id, body = { reference: "RF-1" }, user = admin) =>
  as(api.put(`/api/admin/refunds/${id}/sent`), user).send(body);

describe("Owing a refund", () => {
  it("records only the cancelled seller's share and emails the admin and buyer once", async () => {
    await pay();
    expect((await cancel(farmerA)).status).toBe(200);

    const { refunds, owed } = await listRefunds();
    expect(owed).toEqual({ count: 1, amount: 30.1 });
    expect(refunds[0]).toMatchObject({
      amount: "30.1",
      status: "OWED",
      orderId: order.id,
      order: { buyer: { email: buyer.email }, payment: { paystackReference: "REF-1" } },
    });
    expect(refunds[0].items.map((item) => item.listing.seller.id)).toEqual([farmerA.id]);

    await announceRefunds();
    expect(sentEmails().map(({ to }) => to).sort()).toEqual([admin.email, buyer.email].sort());
  });

  it("keeps two sellers' cancellations apart, even at the same moment", async () => {
    await pay();
    await Promise.all([cancel(farmerA), cancel(farmerB)]);

    const { owed, refunds } = await listRefunds();
    expect(owed.amount).toBe(100.3);
    expect(refunds.flatMap((refund) => refund.items)).toHaveLength(2);
  });

  it("owes nothing for an order that was never paid", async () => {
    await pay("PENDING");
    await cancel(farmerA);
    expect((await listRefunds()).owed.count).toBe(0);
    expect(sentEmails()).toEqual([]);
  });

  it("owes the cancelled items when the payment arrives afterwards", async () => {
    await pay("PENDING");
    await cancel(farmerA);
    axios.get.mockResolvedValue({ data: { data: { id: 1, status: "success", amount: 10030 } } });

    expect((await as(api.get("/api/payments/verify/REF-1"), buyer)).body.status).toBe("SUCCESS");
    expect((await listRefunds()).owed).toEqual({ count: 1, amount: 30.1 });
  });

  it("still cancels when email is down, and the daily job emails later", async () => {
    await pay();
    const down = { data: null, error: { message: "down" } };
    sendMail.mockResolvedValueOnce(down).mockResolvedValueOnce(down);
    expect((await cancel(farmerA)).status).toBe(200);
    expect((await listRefunds()).owed.count).toBe(1);

    sendMail.mockClear();
    await announceRefunds();
    await announceRefunds();
    expect(sentEmails()).toHaveLength(2);
  });

  it("comes off the platform revenue", async () => {
    await pay();
    await cancel(farmerA);
    const { stats } = (await as(api.get("/api/admin/stats"), admin)).body;
    expect(stats.platformRevenue).toBe(70.2);
  });
});

describe("Sending a refund", () => {
  it("moves it to the sent list with its reference and tells the buyer", async () => {
    await pay();
    await cancel(farmerA);
    const [{ id }] = (await listRefunds("?status=OWED")).refunds;
    sendMail.mockClear();

    const res = await markSent(id);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      buyerNotified: true,
      refund: { status: "SENT", reference: "RF-1", sentBy: { id: admin.id } },
    });
    expect(sentEmails()).toEqual([{ to: buyer.email, subject: expect.stringContaining("was sent") }]);

    expect((await listRefunds("?status=OWED")).refunds).toEqual([]);
    expect((await listRefunds("?status=SENT")).refunds).toHaveLength(1);
    expect((await markSent(id)).status).toBe(409);
  });

  it("needs a reference, a known refund and an admin", async () => {
    await pay();
    await cancel(farmerA);
    const [{ id }] = (await listRefunds()).refunds;

    expect((await markSent(id, {})).status).toBe(400);
    expect((await markSent("missing")).status).toBe(404);
    expect((await markSent(id, undefined, farmerA)).status).toBe(403);
    expect((await as(api.get("/api/admin/refunds"), buyer)).status).toBe(403);
    expect((await as(api.get("/api/admin/refunds?status=LOST"), admin)).status).toBe(400);
  });
});
