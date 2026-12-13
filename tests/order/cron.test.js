import "../setup/mockExternals.js";
import { afterEach, beforeEach, describe, it, expect } from "vitest";
import { cleanDb } from "../setup/cleanDb.js";
import { prisma } from "../setup/testSetup.js";
import { createCategory, createFarmer, createListing, createUser } from "../setup/factories.js";
import { api } from "../setup/app.js";

const TWO_DAYS_MS = 48 * 60 * 60 * 1000;
const SECRET = "a-test-only-cron-secret";
let order;

beforeEach(async () => {
  await cleanDb();
  process.env.CRON_SECRET = SECRET;
  const farmer = await createFarmer();
  const listing = await createListing(farmer.id, (await createCategory()).id, {
    quantityAvailable: 0,
    status: "SOLD",
  });
  order = await prisma.order.create({
    data: {
      buyerId: (await createUser()).id,
      paymentMethod: "PAY_ONLINE",
      totalPrice: 50,
      createdAt: new Date(Date.now() - TWO_DAYS_MS),
      items: { create: { listingId: listing.id, quantityOrdered: 5, unitPriceAtOrder: 10, totalPrice: 50 } },
    },
  });
});

afterEach(() => {
  delete process.env.CRON_SECRET;
});

const callDaily = (authorization) => {
  const request = api.get("/api/cron/daily");
  return authorization ? request.set("Authorization", authorization) : request;
};
const readStatus = async () => (await prisma.order.findUnique({ where: { id: order.id } })).status;

describe("The daily jobs address", () => {
  it("releases unpaid orders' stock and stores inventory values for the scheduler", async () => {
    expect((await callDaily(`Bearer ${SECRET}`)).status).toBe(200);

    expect(await readStatus()).toBe("CANCELLED");
    const listing = await prisma.listing.findFirst();
    expect([listing.status, Number(listing.quantityAvailable)]).toEqual(["ACTIVE", 5]);
    expect(await prisma.inventorySnapshot.count()).toBe(1);
  });

  it("does nothing for anyone without the secret", async () => {
    expect((await callDaily()).status).toBe(401);
    expect((await callDaily("Bearer wrong")).status).toBe(401);
    expect(await readStatus()).toBe("PENDING");
  });

  it("refuses everyone while no secret is set", async () => {
    delete process.env.CRON_SECRET;
    expect((await callDaily("Bearer undefined")).status).toBe(503);
    expect(await readStatus()).toBe("PENDING");
  });
});
