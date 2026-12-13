import "../setup/mockExternals.js";
import { beforeEach, describe, it, expect } from "vitest";
import { cleanDb } from "../setup/cleanDb.js";
import { prisma } from "../setup/testSetup.js";
import { createAdmin, createCategory, createFarmer, createListing, createUser } from "../setup/factories.js";
import { makeAuthHeader } from "../setup/auth.js";
import { api } from "../setup/app.js";
import { recordInventorySnapshots } from "../../src/services/inventorySnapshots.js";

let farmer;
let category;

beforeEach(async () => {
  await cleanDb();
  farmer = await createFarmer();
  category = await createCategory();
});

const as = (request, user) =>
  user ? request.set("Authorization", makeAuthHeader(user.id, user.role)) : request;
const titles = (res) => res.body.listings.map((listing) => listing.title).sort();
const update = (listing, body) => as(api.put(`/api/listings/${listing.id}`), farmer).send(body);

describe("Who sees which listings", () => {
  beforeEach(async () => {
    for (const status of ["DRAFT", "ACTIVE", "PAUSED", "SOLD", "REMOVED"]) {
      await createListing(farmer.id, category.id, { title: status, status });
    }
  });

  it("the public only gets active listings, whatever status or owner they ask for", async () => {
    const stranger = await createFarmer();
    for (const query of ["status=PAUSED", `ownerId=${farmer.id}`, `ownerId=${farmer.id}&status=DRAFT`]) {
      expect(titles(await api.get(`/api/listings?${query}`))).toEqual(["ACTIVE"]);
      expect(titles(await as(api.get(`/api/listings?${query}`), stranger))).toEqual(["ACTIVE"]);
    }
  });

  it("an owner gets all their own listings except removed ones, and can filter them", async () => {
    expect(titles(await as(api.get("/api/listings?mine=true"), farmer))).toEqual(["ACTIVE", "DRAFT", "PAUSED", "SOLD"]);
    expect(titles(await as(api.get("/api/listings?mine=true&status=PAUSED"), farmer))).toEqual(["PAUSED"]);
  });

  it("asking for your own listings without a valid token answers 401", async () => {
    expect((await api.get("/api/listings?mine=true")).status).toBe(401);
    const res = await api.get("/api/listings?mine=true").set("Authorization", "Bearer expired");
    expect(res.status).toBe(401);
  });

  it("a public profile shows and counts only listings for sale", async () => {
    await createListing(farmer.id, category.id, { title: "EMPTY", quantityAvailable: 0 });
    const profile = (await api.get(`/api/users/${farmer.id}/profile`)).body;
    expect(profile.portfolio.map((listing) => listing.title)).toEqual(["ACTIVE"]);
    expect(profile.stats.totalListings).toBe(1);

    const page = (await api.get(`/api/users/${farmer.id}/listings?limit=1`)).body;
    expect(page.pagination).toEqual({ total: 1, page: 1, limit: 1, totalPages: 1 });
  });
});

describe("One listing's page", () => {
  it("never shows the seller's email", async () => {
    const listing = await createListing(farmer.id, category.id);
    const res = await api.get(`/api/listings/${listing.id}`);
    expect(res.status).toBe(200);
    expect(res.body.listing.seller).toEqual({ id: farmer.id, fullName: farmer.fullName });
  });

  it("an unpublished listing is only there for its seller and admins", async () => {
    const admin = await createAdmin();
    const stranger = await createUser();
    const { id } = await createListing(farmer.id, category.id, { status: "PAUSED" });
    const statusFor = async (user) => (await as(api.get(`/api/listings/${id}`), user)).status;

    expect(await statusFor(null)).toBe(404);
    expect(await statusFor(stranger)).toBe(404);
    expect(await statusFor(farmer)).toBe(200);
    expect(await statusFor(admin)).toBe(200);
  });
});

describe("Finding listings", () => {
  it("a category includes its subcategories' listings", async () => {
    const child = await createCategory({ parentId: category.id });
    const other = await createCategory();
    await createListing(farmer.id, category.id, { title: "parent" });
    await createListing(farmer.id, child.id, { title: "child" });
    await createListing(farmer.id, other.id, { title: "other" });

    expect(titles(await api.get(`/api/listings?category=${category.id}`))).toEqual(["child", "parent"]);
    expect(titles(await api.get(`/api/listings?category=${child.id}`))).toEqual(["child"]);
  });

  it("sorts by price, and by newest for unknown values", async () => {
    for (const pricePerUnit of [20, 5, 10]) await createListing(farmer.id, category.id, { pricePerUnit });
    const prices = async (sort) =>
      (await api.get(`/api/listings?sort=${sort}`)).body.listings.map((listing) => Number(listing.pricePerUnit));

    expect(await prices("price-asc")).toEqual([5, 10, 20]);
    expect(await prices("price-desc")).toEqual([20, 10, 5]);
    expect(await prices("constructor")).toEqual([10, 5, 20]);
  });
});

describe("Updating a listing", () => {
  it("setting stock to 0 marks it sold, restocking puts it back on sale", async () => {
    const listing = await createListing(farmer.id, category.id, { minimumOrderQty: 5 });

    const emptied = await update(listing, { quantityAvailable: 0, status: "ACTIVE" });
    expect(emptied.status).toBe(200);
    expect(emptied.body.listing.status).toBe("SOLD");
    expect(Number(emptied.body.listing.quantityAvailable)).toBe(0);

    expect((await update(listing, { quantityAvailable: 8 })).body.listing.status).toBe("ACTIVE");
  });

  it("clears the description and minimum order", async () => {
    const listing = await createListing(farmer.id, category.id, { minimumOrderQty: 5 });
    const { body } = await update(listing, { description: "", minimumOrderQty: null });
    expect(body.listing.description).toBeNull();
    expect(body.listing.minimumOrderQty).toBeNull();
  });

  it.each([
    ["a minimum above the stock", { quantityAvailable: 3 }],
    ["negative stock", { quantityAvailable: -1 }],
    ["a price of 0", { pricePerUnit: 0 }],
    ["an empty title", { title: " " }],
    ["an unknown unit", { unit: "TONNE" }],
  ])("refuses %s", async (_name, body) => {
    const listing = await createListing(farmer.id, category.id, { minimumOrderQty: 5 });
    expect((await update(listing, body)).status).toBe(400);
  });

  it("keeps drafts apart from paused listings", async () => {
    const created = await as(api.post("/api/listings"), farmer).send({
      title: "Yams",
      categoryId: category.id,
      isDraft: true,
    });
    const draft = created.body.listing;
    expect(draft.status).toBe("DRAFT");
    expect((await update(draft, { status: "PAUSED" })).body.listing.status).toBe("DRAFT");
    expect((await update(draft, { publish: true })).body.listing.status).toBe("IN_REVIEW");
    await prisma.listing.update({ where: { id: draft.id }, data: { status: "ACTIVE", approvedAt: new Date() } });
    expect((await update(draft, { status: "PAUSED" })).body.listing.status).toBe("PAUSED");
  });
});

describe("Listing photos", () => {
  const upload = (listing, count, contentType = "image/png") => {
    const request = as(api.post(`/api/listings/${listing.id}/images`), farmer);
    for (let i = 0; i < count; i += 1) {
      request.attach("images", Buffer.from("x"), { filename: `photo${i}.png`, contentType });
    }
    return request;
  };

  it("keeps one main photo, continues the order and stops at 5", async () => {
    const listing = await createListing(farmer.id, category.id);
    expect((await upload(listing, 2)).status).toBe(201);
    expect((await upload(listing, 2)).status).toBe(201);
    expect((await upload(listing, 2)).status).toBe(400);

    const images = await prisma.listingImage.findMany({
      where: { listingId: listing.id },
      orderBy: { sortOrder: "asc" },
    });
    expect(images.map((image) => image.sortOrder)).toEqual([0, 1, 2, 3]);
    expect(images.map((image) => image.isPrimary)).toEqual([true, false, false, false]);
  });

  it("answers a wrong file type with 400 and the reason", async () => {
    const listing = await createListing(farmer.id, category.id);
    const res = await upload(listing, 1, "text/plain");
    expect(res.status).toBe(400);
    expect(res.body.message).toBe("Only JPG, PNG, and WEBP images are allowed");
  });
});

describe("Inventory value over time", () => {
  it("stores one value a day per seller, counting active stock only", async () => {
    await createListing(farmer.id, category.id, { pricePerUnit: 2, quantityAvailable: 10 });
    await createListing(farmer.id, category.id, { status: "PAUSED" });
    await recordInventorySnapshots();
    await recordInventorySnapshots();

    const res = await as(api.get("/api/listings/inventory-value"), farmer);
    expect(res.status).toBe(200);
    expect(res.body.snapshots).toHaveLength(1);
    expect(Number(res.body.snapshots[0].value)).toBe(20);
  });
});
