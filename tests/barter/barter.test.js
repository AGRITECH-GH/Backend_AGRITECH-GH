import "../setup/mockExternals.js";
import { beforeEach, describe, it, expect } from "vitest";
import { cleanDb } from "../setup/cleanDb.js";
import { prisma } from "../setup/testSetup.js";
import { createCategory, createFarmer, createListing, createUser } from "../setup/factories.js";
import { makeAuthHeader } from "../setup/auth.js";
import { api } from "../setup/app.js";

let requester;
let owner;
let target;
let offered;

beforeEach(async () => {
  await cleanDb();
  requester = await createFarmer();
  owner = await createFarmer();
  const category = await createCategory();
  target = await createListing(owner.id, category.id);
  offered = await createListing(requester.id, category.id, { quantityAvailable: 10 });
});

const as = (request, user) => request.set("Authorization", makeAuthHeader(user.id, user.role));
const propose = (body = {}, user = requester) =>
  as(api.post("/api/barter"), user).send({
    targetListingId: target.id,
    offeredListingId: offered.id,
    offeredQuantity: 4,
    requestedQuantity: 30,
    ...body,
  });

describe("Proposing a barter", () => {
  it("is for farmers only", async () => {
    expect((await propose({}, await createUser())).status).toBe(403);
    expect((await propose()).status).toBe(201);
  });

  it.each([0, -2, 11, "lots"])("refuses to offer a quantity of %s", async (offeredQuantity) => {
    expect((await propose({ offeredQuantity })).status).toBe(400);
  });

  it("refuses an offered listing that isn't active", async () => {
    await prisma.listing.update({ where: { id: offered.id }, data: { status: "PAUSED" } });
    expect((await propose()).status).toBe(400);
  });

  it("allows one open request per listing", async () => {
    const { barterRequest } = (await propose({ offeredQuantity: 10 })).body;
    expect((await propose()).status).toBe(409);
    await as(api.put(`/api/barter/${barterRequest.id}`), requester).send({ status: "CANCELLED" });
    expect((await propose()).status).toBe(201);
  });
});

describe("What an accepted trade does to stock", () => {
  const answer = (id, user, status) => as(api.put(`/api/barter/${id}`), user).send({ status });
  const readStock = async () => {
    const rows = await prisma.listing.findMany({ where: { id: { in: [target.id, offered.id] } } });
    const of = ({ id }) => rows.find((row) => row.id === id);
    return [target, offered].map((listing) => [of(listing).status, Number(of(listing).quantityAvailable)]);
  };

  it("accepting sets both sides' amounts aside, and cancelling puts them back once", async () => {
    const { id } = (await propose({ requestedQuantity: 100 })).body.barterRequest;
    expect(await readStock()).toEqual([["ACTIVE", 100], ["ACTIVE", 10]]);

    expect((await answer(id, owner, "ACCEPTED")).status).toBe(200);
    expect(await readStock()).toEqual([["SOLD", 0], ["ACTIVE", 6]]);

    expect((await answer(id, owner, "CANCELLED")).status).toBe(200);
    expect((await answer(id, requester, "CANCELLED")).status).toBe(400);
    expect(await readStock()).toEqual([["ACTIVE", 100], ["ACTIVE", 10]]);
    expect(await prisma.notification.findFirst({ where: { userId: requester.id } })).toMatchObject({ type: "BARTER" });
  });

  it("can't accept more than is left, and then nothing changes", async () => {
    const rival = await createFarmer();
    const rivalListing = await createListing(rival.id, target.categoryId);
    const first = (await propose({ requestedQuantity: 60 })).body.barterRequest;
    const second = (await propose({ requestedQuantity: 60, offeredListingId: rivalListing.id }, rival)).body.barterRequest;

    expect((await answer(first.id, owner, "ACCEPTED")).status).toBe(200);
    expect((await answer(second.id, owner, "ACCEPTED")).status).toBe(409);
    expect((await prisma.barterRequest.findUnique({ where: { id: second.id } })).status).toBe("PENDING");
    expect(Number((await prisma.listing.findUnique({ where: { id: rivalListing.id } })).quantityAvailable)).toBe(100);
  });

  it("calling off a trade accepted before stock was set aside returns nothing", async () => {
    const { id } = (await propose()).body.barterRequest;
    await prisma.barterRequest.update({ where: { id }, data: { status: "ACCEPTED" } });
    expect((await answer(id, requester, "CANCELLED")).status).toBe(200);
    expect(await readStock()).toEqual([["ACTIVE", 100], ["ACTIVE", 10]]);
  });

  it("an offer must say how much is wanted, within the stock", async () => {
    for (const requestedQuantity of [undefined, 0, 101]) {
      expect((await propose({ requestedQuantity })).status).toBe(400);
    }
    expect((await propose({ offeredQuantity: undefined })).status).toBe(400);
  });
});

describe("Barter photos", () => {
  const upload = (id, count) => {
    const request = as(api.post(`/api/barter/${id}/images`), requester);
    for (let i = 0; i < count; i += 1) {
      request.attach("images", Buffer.from("x"), { filename: `p${i}.png`, contentType: "image/png" });
    }
    return request;
  };

  it("only the requester can add them, up to 3, and they come back with the items' details", async () => {
    const { id } = (await propose()).body.barterRequest;
    expect((await as(api.post(`/api/barter/${id}/images`), owner)).status).toBe(403);
    expect((await upload(id, 2)).status).toBe(201);
    expect((await upload(id, 2)).status).toBe(400);

    const [request] = (await as(api.get("/api/barter"), owner)).body.barterRequests;
    expect(request.images).toHaveLength(2);
    expect(request.offeredListing).toMatchObject({
      unit: "KG",
      quantityAvailable: "10",
      location: "Accra",
      images: [],
    });
    expect(request.requester).toHaveProperty("profilePhotoUrl");
    expect(request.targetListing.seller).toHaveProperty("profilePhotoUrl");
  });
});
