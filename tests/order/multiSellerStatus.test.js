import "../setup/mockExternals.js";
import { beforeEach, describe, it, expect } from "vitest";
import { cleanDb } from "../setup/cleanDb.js";
import { prisma } from "../setup/testSetup.js";
import { createUser, createFarmer, createCategory, createListing } from "../setup/factories.js";
import { makeAuthHeader } from "../setup/auth.js";
import { api } from "../setup/app.js";

beforeEach(cleanDb);

// Buyer order with one 5-unit line from each of two farmers (listings start at 100, so 95 after order)
async function setupOrder({ paymentMethod = "CASH_ON_DELIVERY" } = {}) {
  const buyer = await createUser();
  const farmerA = await createFarmer();
  const farmerB = await createFarmer();
  const category = await createCategory();
  const listingA = await createListing(farmerA.id, category.id, { quantityAvailable: 95 });
  const listingB = await createListing(farmerB.id, category.id, { quantityAvailable: 95 });
  const order = await prisma.order.create({
    data: {
      buyerId: buyer.id,
      paymentMethod,
      totalPrice: 100,
      items: {
        create: [
          { listingId: listingA.id, quantityOrdered: 5, unitPriceAtOrder: 10, totalPrice: 50 },
          { listingId: listingB.id, quantityOrdered: 5, unitPriceAtOrder: 10, totalPrice: 50 },
        ],
      },
    },
  });
  return { buyer, farmerA, farmerB, listingA, listingB, order };
}

const setStatus = (orderId, user, status) =>
  api
    .put(`/api/orders/${orderId}/status`)
    .set("Authorization", makeAuthHeader(user.id, user.role))
    .send({ status });

const itemStatuses = async (orderId) => {
  const items = await prisma.orderItem.findMany({
    where: { orderId },
    include: { listing: { select: { sellerId: true } } },
  });
  return Object.fromEntries(items.map((i) => [i.listing.sellerId, i.status]));
};

const orderStatus = async (orderId) =>
  (await prisma.order.findUnique({ where: { id: orderId } })).status;

describe("Per-seller order status", () => {
  it("a seller only changes their own items; order follows the least-advanced item", async () => {
    const { farmerA, farmerB, order } = await setupOrder();

    const res = await setStatus(order.id, farmerA, "CONFIRMED");
    expect(res.status).toBe(200);
    expect(await itemStatuses(order.id)).toEqual({ [farmerA.id]: "CONFIRMED", [farmerB.id]: "PENDING" });
    expect(await orderStatus(order.id)).toBe("PENDING");

    await setStatus(order.id, farmerA, "DISPATCHED");
    await setStatus(order.id, farmerA, "DELIVERED");
    await setStatus(order.id, farmerB, "CONFIRMED");
    await setStatus(order.id, farmerB, "DISPATCHED");
    expect(await orderStatus(order.id)).toBe("DISPATCHED");

    await setStatus(order.id, farmerB, "DELIVERED");
    const final = await prisma.order.findUnique({ where: { id: order.id } });
    expect(final.status).toBe("DELIVERED");
    expect(final.deliveredAt).not.toBeNull();
  });

  it("a seller sees only their own items, subtotal and status", async () => {
    const { buyer, farmerA, order } = await setupOrder();
    await setStatus(order.id, farmerA, "CONFIRMED");
    const get = (path, user) =>
      api.get(path).set("Authorization", makeAuthHeader(user.id, user.role));

    const detail = (await get(`/api/orders/${order.id}`, farmerA)).body.order;
    const [listed] = (await get("/api/orders?status=CONFIRMED", farmerA)).body.orders;
    for (const seen of [detail, listed]) {
      expect(seen.items).toHaveLength(1);
      expect(Number(seen.totalPrice)).toBe(50);
      expect(seen.status).toBe("CONFIRMED");
      expect(seen.orderStatus).toBe("PENDING");
    }

    const whole = (await get(`/api/orders/${order.id}`, buyer)).body.order;
    expect(whole.items).toHaveLength(2);
    expect(whole.status).toBe("PENDING");
  });

  it("one seller cancelling restocks only their listing and leaves the order active", async () => {
    const { farmerA, farmerB, listingA, listingB, order } = await setupOrder();

    const res = await setStatus(order.id, farmerA, "CANCELLED");
    expect(res.status).toBe(200);
    expect(Number((await prisma.listing.findUnique({ where: { id: listingA.id } })).quantityAvailable)).toBe(100);
    expect(Number((await prisma.listing.findUnique({ where: { id: listingB.id } })).quantityAvailable)).toBe(95);
    expect(await orderStatus(order.id)).toBe("PENDING");

    await setStatus(order.id, farmerB, "CANCELLED");
    expect(await orderStatus(order.id)).toBe("CANCELLED");
  });

  it("buyer cancelling a pending order cancels every item and restocks both listings", async () => {
    const { buyer, listingA, listingB, order } = await setupOrder();

    const res = await setStatus(order.id, buyer, "CANCELLED");
    expect(res.status).toBe(200);
    expect(Object.values(await itemStatuses(order.id))).toEqual(["CANCELLED", "CANCELLED"]);
    expect(await orderStatus(order.id)).toBe("CANCELLED");
    for (const listing of [listingA, listingB]) {
      expect(Number((await prisma.listing.findUnique({ where: { id: listing.id } })).quantityAvailable)).toBe(100);
    }
  });
});

describe("Order status transition rules", () => {
  it("blocks reviving a cancelled item", async () => {
    const { farmerA, order } = await setupOrder();
    await setStatus(order.id, farmerA, "CANCELLED");

    const res = await setStatus(order.id, farmerA, "DELIVERED");
    expect(res.status).toBe(400);
    expect((await itemStatuses(order.id))[farmerA.id]).toBe("CANCELLED");
  });

  it("blocks moving backwards or repeating a status", async () => {
    const { farmerA, order } = await setupOrder();
    await setStatus(order.id, farmerA, "CONFIRMED");
    await setStatus(order.id, farmerA, "DISPATCHED");

    for (const status of ["CONFIRMED", "DISPATCHED", "CANCELLED"]) {
      const res = await setStatus(order.id, farmerA, status);
      expect(res.status).toBe(400);
      expect(res.body.message).toContain("Allowed: DELIVERED");
    }
  });

  it("blocks skipping a step", async () => {
    const { farmerA, order } = await setupOrder();
    expect((await setStatus(order.id, farmerA, "DISPATCHED")).status).toBe(400);
  });

  it("blocks delivering an unpaid online order, allows it once paid", async () => {
    const { buyer, farmerA, order } = await setupOrder({ paymentMethod: "PAY_ONLINE" });
    await setStatus(order.id, farmerA, "CONFIRMED");
    await setStatus(order.id, farmerA, "DISPATCHED");

    expect((await setStatus(order.id, farmerA, "DELIVERED")).status).toBe(400);

    await prisma.payment.create({
      data: {
        orderId: order.id,
        payerId: buyer.id,
        amount: 100,
        currency: "GHS",
        method: "PAY_ONLINE",
        status: "SUCCESS",
        paystackReference: "TEST-REF-1",
      },
    });
    expect((await setStatus(order.id, farmerA, "DELIVERED")).status).toBe(200);
  });

  it("buyers cannot cancel once any seller has confirmed", async () => {
    const { buyer, farmerA, order } = await setupOrder();
    await setStatus(order.id, farmerA, "CONFIRMED");

    expect((await setStatus(order.id, buyer, "CANCELLED")).status).toBe(400);
  });

  it("users with no part in the order get 403", async () => {
    const { order } = await setupOrder();
    const stranger = await createFarmer();

    expect((await setStatus(order.id, stranger, "CONFIRMED")).status).toBe(403);
  });
});

describe("Negotiation offers are scoped to the caller", () => {
  it("?listingId= only returns offers the caller made or received", async () => {
    const seller = await createFarmer();
    const buyer = await createUser();
    const stranger = await createUser();
    const category = await createCategory();
    const listing = await createListing(seller.id, category.id, { negotiable: true });
    await prisma.negotiationOffer.create({
      data: { proposerId: buyer.id, listingId: listing.id, offeredPrice: 8 },
    });

    const get = (user) =>
      api
        .get(`/api/negotiations?listingId=${listing.id}`)
        .set("Authorization", makeAuthHeader(user.id, user.role));

    expect((await get(stranger)).body).toHaveLength(0);
    expect((await get(buyer)).body).toHaveLength(1);
    expect((await get(seller)).body).toHaveLength(1);
  });
});
