import "../setup/mockExternals.js";
import { beforeEach, describe, it, expect } from "vitest";
import { cleanDb } from "../setup/cleanDb.js";
import { prisma } from "../setup/testSetup.js";
import { createAdmin, createCategory, createFarmer, createListing } from "../setup/factories.js";
import { makeAuthHeader } from "../setup/auth.js";
import { api } from "../setup/app.js";

let admin;

beforeEach(async () => {
  await cleanDb();
  admin = await createAdmin();
});

const as = (request, user) => request.set("Authorization", makeAuthHeader(user.id, user.role));

describe("Categories", () => {
  const save = (id, body) => as(api.put(`/api/admin/categories/${id}`), admin).send(body);

  it("admins see hidden categories and subcategories with their details; the public doesn't", async () => {
    const parent = await createCategory({ name: "Vegetables", isActive: false });
    const child = await createCategory({ name: "Leafy greens", parentId: parent.id, isActive: false });
    await createListing((await createFarmer()).id, child.id);

    const { categories } = (await as(api.get("/api/admin/categories"), admin)).body;
    expect(categories).toHaveLength(1);
    expect(categories[0]).toMatchObject({ id: parent.id, isActive: false, parentId: null, listingCount: 0 });
    expect(categories[0].children[0]).toMatchObject({
      id: child.id,
      isActive: false,
      parentId: parent.id,
      listingCount: 1,
    });

    expect((await api.get("/api/categories")).body.categories).toEqual([]);
  });

  it("an edit can move a category and clear its fields", async () => {
    const parent = await createCategory();
    const category = await createCategory({ description: "old", iconUrl: "https://res.cloudinary.com/x.png" });
    const res = await save(category.id, { parentId: parent.id, description: "", iconUrl: null });
    expect(res.body.category).toMatchObject({ parentId: parent.id, description: null, iconUrl: null });
    expect((await save(category.id, { parentId: null })).body.category.parentId).toBeNull();
  });

  it("refuses a parent that is missing, itself, or one of its subcategories", async () => {
    const top = await createCategory();
    const child = await createCategory({ parentId: top.id });
    const grandchild = await createCategory({ parentId: child.id });
    for (const parentId of ["missing", top.id, child.id, grandchild.id]) {
      expect((await save(top.id, { parentId })).status).toBe(400);
    }
  });

  it("answers a duplicate name with 409 and an unknown parent with 400", async () => {
    const taken = await createCategory({ name: "Grains" });
    const other = await createCategory();
    const create = (body) => as(api.post("/api/admin/categories"), admin).send(body);
    expect((await create({ name: taken.name })).status).toBe(409);
    expect((await save(other.id, { name: taken.name })).status).toBe(409);
    expect((await create({ name: "New", parentId: "missing" })).status).toBe(400);
    expect((await create({ name: "New" })).status).toBe(201);
  });
});

describe("Listing moderation", () => {
  let farmer;
  let listing;
  const moderate = (action, body, user = admin) =>
    as(api.put(`/api/admin/listings/${listing.id}/${action}`), user).send(body);
  const asFarmer = (request) => as(request, farmer);

  beforeEach(async () => {
    farmer = await createFarmer();
    listing = await createListing(farmer.id, (await createCategory()).id);
  });

  it("admins list every status, filter by it, and see the seller's email", async () => {
    await createListing(farmer.id, listing.categoryId, { status: "DRAFT" });
    const list = async (query) => (await as(api.get(`/api/admin/listings${query}`), admin)).body;
    expect((await list("")).pagination.total).toBe(2);
    const drafts = (await list("?status=draft")).listings;
    expect(drafts).toHaveLength(1);
    expect(drafts[0].seller.email).toBe(farmer.email);
    expect((await asFarmer(api.get("/api/admin/listings"))).status).toBe(403);
  });

  it("pausing records the reason and tells the seller, who can publish again", async () => {
    expect((await moderate("pause", {})).status).toBe(400);
    expect((await moderate("pause", { reason: "Wrong photo" }, farmer)).status).toBe(403);
    expect((await moderate("pause", { reason: "Wrong photo" })).body.listing.status).toBe("PAUSED");

    expect(await prisma.listingModeration.findFirst()).toMatchObject({
      action: "PAUSE",
      reason: "Wrong photo",
      adminId: admin.id,
    });
    await expect
      .poll(() => prisma.notification.findFirst({ where: { userId: farmer.id } }))
      .toMatchObject({ message: expect.stringContaining("Wrong photo") });

    const republished = await asFarmer(api.put(`/api/listings/${listing.id}`)).send({ status: "ACTIVE" });
    expect(republished.body.listing.status).toBe("ACTIVE");
  });

  it("a removed listing can't be brought back by its seller", async () => {
    const url = `/api/listings/${listing.id}`;
    expect((await moderate("remove", { reason: "Fraud" })).body.listing.status).toBe("REMOVED");
    expect((await asFarmer(api.put(url)).send({ status: "ACTIVE" })).status).toBe(404);
    expect((await asFarmer(api.get(url))).status).toBe(404);
    expect((await asFarmer(api.delete(url))).status).toBe(404);
    expect((await moderate("remove", { reason: "Again" })).status).toBe(400);
  });
});

describe("KYC decisions", () => {
  it("every decision returns the farmer's full record", async () => {
    const documentUrl = "https://example.test/id.png";
    const farmer = await createFarmer({
      kycStatus: "PENDING",
      phoneNumber: "0200000001",
      nationalIdImageUrl: documentUrl,
      kycSubmittedAt: new Date(),
    });
    const record = {
      phoneNumber: "0200000001",
      region: "Ashanti",
      nationalIdImageUrl: documentUrl,
      kycSubmittedAt: expect.any(String),
    };
    const url = `/api/admin/kyc/${farmer.id}`;

    const approved = await as(api.put(`${url}/approve`), admin);
    expect(approved.body.user).toMatchObject({ ...record, kycStatus: "APPROVED" });
    const rejected = await as(api.put(`${url}/reject`), admin).send({ reason: "Blurry" });
    expect(rejected.body.user).toMatchObject({ ...record, kycStatus: "REJECTED" });
    const resent = await as(api.post(`${url}/resend-email`), admin);
    expect(resent.body.user).toMatchObject(record);
  });
});
