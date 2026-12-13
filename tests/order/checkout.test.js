import "../setup/mockExternals.js";
import axios from "axios";
import { beforeEach, describe, it, expect, vi } from "vitest";
import { cleanDb } from "../setup/cleanDb.js";
import { prisma } from "../setup/testSetup.js";
import { addToCart, createCategory, createFarmer, createListing, createUser } from "../setup/factories.js";
import { makeAuthHeader } from "../setup/auth.js";
import { api } from "../setup/app.js";
import { releaseUnpaidOrders } from "../../src/services/unpaidOrders.js";

const DAY_MS = 24 * 60 * 60 * 1000;
let buyer;
let farmer;
let listing;

beforeEach(async () => {
  await cleanDb();
  vi.clearAllMocks();
  buyer = await createUser();
  farmer = await createFarmer();
  listing = await createListing(farmer.id, (await createCategory()).id, { quantityAvailable: 10 });
});

const asBuyer = (request, user = buyer) => request.set("Authorization", makeAuthHeader(user.id, "BUYER"));
const add = (quantity) => asBuyer(api.post("/api/cart/items")).send({ listingId: listing.id, quantity });
const placeOrder = (body = {}, user = buyer) =>
  asBuyer(api.post("/api/orders"), user).send({ paymentMethod: "CASH_ON_DELIVERY", ...body });
const readListing = async () => {
  const { status, quantityAvailable } = await prisma.listing.findUnique({ where: { id: listing.id } });
  return { status, stock: Number(quantityAvailable) };
};

describe("Cart quantities", () => {
  it("adding again adds up, within the stock", async () => {
    await add(5);
    expect(Number((await add(3)).body.cartItem.quantity)).toBe(8);
    expect((await add(3)).status).toBe(400);
  });

  it("setting replaces the quantity of an item that is in the cart", async () => {
    const set = (quantity) => asBuyer(api.put(`/api/cart/items/${listing.id}`)).send({ quantity });
    expect((await set(2)).status).toBe(404);
    await add(5);
    expect(Number((await set(2)).body.cartItem.quantity)).toBe(2);
    expect((await set(11)).status).toBe(400);
    expect((await set(0)).status).toBe(400);
  });
});

describe("Checkout", () => {
  it("sells out a listing at 0, and cancelling puts it back on sale", async () => {
    await add(10);
    const { order } = (await placeOrder()).body;
    expect(await readListing()).toEqual({ status: "SOLD", stock: 0 });

    await asBuyer(api.put(`/api/orders/${order.id}/status`)).send({ status: "CANCELLED" });
    expect(await readListing()).toEqual({ status: "ACTIVE", stock: 10 });
  });

  it("orders only the chosen items and leaves the rest in the cart", async () => {
    const other = await createListing(farmer.id, listing.categoryId);
    const chosen = await addToCart(buyer.id, listing.id, 2);
    const left = await addToCart(buyer.id, other.id, 3);

    const check = await asBuyer(api.get(`/api/cart/validate?cartItemIds=${chosen.id}`));
    expect(check.body).toEqual({ valid: true, issues: [], total: 20 });

    const res = await placeOrder({ cartItemIds: [chosen.id] });
    expect(res.status).toBe(201);
    expect(res.body.order.items.map((item) => item.listingId)).toEqual([listing.id]);
    const remaining = await prisma.cartItem.findMany();
    expect(remaining.map((item) => item.id)).toEqual([left.id]);
  });

  it("refuses items that aren't in the buyer's cart", async () => {
    await add(1);
    expect((await placeOrder({ cartItemIds: ["nope"] })).status).toBe(400);
    expect((await placeOrder({ cartItemIds: [] })).status).toBe(400);
  });

  it("two buyers can't both take the last of the stock", async () => {
    const rival = await createUser();
    await addToCart(buyer.id, listing.id, 10);
    await addToCart(rival.id, listing.id, 10);

    const results = await Promise.all([placeOrder(), placeOrder({}, rival)]);

    expect(results.filter((res) => res.status === 201)).toHaveLength(1);
    expect(await readListing()).toEqual({ status: "SOLD", stock: 0 });
    expect(await prisma.order.count()).toBe(1);
  });
});

describe("Online payments", () => {
  let order;
  const readOrder = () =>
    prisma.order.findUnique({ where: { id: order.id }, include: { payment: true } });
  const tomorrow = () => new Date(Date.now() + DAY_MS + 1000);
  const startPayment = () =>
    prisma.payment.create({
      data: {
        orderId: order.id,
        payerId: buyer.id,
        amount: 100,
        method: "PAY_ONLINE",
        paystackReference: "REF-1",
      },
    });
  const paystackSays = (status, amount = 10000) =>
    axios.get.mockResolvedValue({ data: { data: { id: 1, status, amount } } });

  beforeEach(async () => {
    axios.get.mockReset();
    await add(10);
    order = (await placeOrder({ paymentMethod: "PAY_ONLINE" })).body.order;
  });

  it("a second check of a payment still says it succeeded", async () => {
    await startPayment();
    paystackSays("success");
    const verify = () => asBuyer(api.get("/api/payments/verify/REF-1"));
    expect((await verify()).body.status).toBe("SUCCESS");
    expect((await verify()).body).toMatchObject({ message: "Payment already verified", status: "SUCCESS" });
    expect((await readOrder()).status).toBe("CONFIRMED");

    const [listed] = (await asBuyer(api.get("/api/orders"))).body.orders;
    expect(listed.payment).toMatchObject({ status: "SUCCESS", method: "PAY_ONLINE" });
    expect(listed.payment.paidAt).not.toBeNull();
  });

  it("an unpaid order is cancelled after a day and its stock returned once", async () => {
    await releaseUnpaidOrders();
    expect((await readOrder()).status).toBe("PENDING");

    await releaseUnpaidOrders(tomorrow());
    await releaseUnpaidOrders(tomorrow());
    expect((await readOrder()).status).toBe("CANCELLED");
    expect(await readListing()).toEqual({ status: "ACTIVE", stock: 10 });
    expect(await prisma.notification.count({ where: { userId: buyer.id } })).toBe(1);
  });

  it("an order paid without us hearing is confirmed, not cancelled", async () => {
    await startPayment();
    paystackSays("success");
    await releaseUnpaidOrders(tomorrow());
    expect(await readOrder()).toMatchObject({ status: "CONFIRMED", payment: { status: "SUCCESS" } });
  });

  it.each([
    ["Paystack can't be reached", () => axios.get.mockRejectedValue(new Error("down"))],
    ["the payment is still going through", () => paystackSays("processing")],
    ["the amount is wrong", () => paystackSays("success", 1)],
  ])("the order waits when %s", async (_name, arrange) => {
    await startPayment();
    arrange();
    await releaseUnpaidOrders(tomorrow());
    expect((await readOrder()).status).toBe("PENDING");
  });

  it("a payment Paystack doesn't know doesn't keep the order", async () => {
    await startPayment();
    axios.get.mockRejectedValue({ response: { status: 404 }, message: "not found" });
    await releaseUnpaidOrders(tomorrow());
    expect((await readOrder()).status).toBe("CANCELLED");
  });

  it("cash orders are never released", async () => {
    await prisma.order.update({ where: { id: order.id }, data: { paymentMethod: "CASH_ON_DELIVERY" } });
    await releaseUnpaidOrders(tomorrow());
    expect((await readOrder()).status).toBe("PENDING");
  });

  it("payment can't start once the window has passed", async () => {
    await prisma.order.update({
      where: { id: order.id },
      data: { createdAt: new Date(Date.now() - DAY_MS - 1000) },
    });
    const res = await asBuyer(api.post("/api/payments/initialize")).send({ orderId: order.id });
    expect(res.status).toBe(400);
    expect(axios.post).not.toHaveBeenCalled();
  });
});
