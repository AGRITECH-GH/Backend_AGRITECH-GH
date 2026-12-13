import bcrypt from "bcryptjs";
import { prisma } from "./testSetup.js";

const DEFAULT_PASSWORD = "Password1";
let _seq = 0;
const seq = () => ++_seq;

export async function createUser(overrides = {}) {
  const n = seq();
  return prisma.user.create({
    data: {
      fullName: `Test User ${n}`,
      email: `user${n}@test.com`,
      passwordHash: await bcrypt.hash(DEFAULT_PASSWORD, 4), // low cost for speed
      role: "BUYER",
      isVerified: true,
      isActive: true,
      kycStatus: "APPROVED",
      ...overrides,
    },
  });
}

export async function createFarmer(overrides = {}) {
  return createUser({
    role: "FARMER",
    kycStatus: "APPROVED",
    region: "Ashanti",
    ...overrides,
  });
}

export async function createAdmin(overrides = {}) {
  return createUser({ role: "ADMIN", ...overrides });
}

export async function createCategory(overrides = {}) {
  const n = seq();
  return prisma.category.create({
    data: { name: `Category ${n}`, ...overrides },
  });
}

export async function createListing(sellerId, categoryId, overrides = {}) {
  const n = seq();
  return prisma.listing.create({
    data: {
      title: `Listing ${n}`,
      description: "Test listing",
      pricePerUnit: 10.0,
      quantity: 100,
      quantityAvailable: 100,
      unit: "KG",
      location: "Accra",
      listingType: "SELL",
      status: "ACTIVE",
      approvedAt: new Date(),
      sellerId,
      categoryId,
      ...overrides,
    },
  });
}

export async function createCart(userId) {
  return prisma.cart.upsert({
    where: { userId },
    update: {},
    create: { userId },
  });
}

export async function addToCart(userId, listingId, quantity = 2) {
  const cart = await createCart(userId);
  return prisma.cartItem.create({
    data: { cartId: cart.id, listingId, quantity },
  });
}

export const DEFAULT_PASSWORD_PLAIN = DEFAULT_PASSWORD;
