import { PrismaClient } from "../../prisma/prisma-client-js/index.js";
import { config } from "dotenv";
import path from "path";
import { afterAll, beforeAll } from "vitest";

config({ path: path.resolve(process.cwd(), ".env.test") });

// cleanDb() deletes every row — never point the suite at a non-test database.
const dbName = new URL(process.env.DATABASE_URL || "postgresql://x/none").pathname.slice(1);
if (!dbName.endsWith("_test")) {
  throw new Error(
    `Refusing to run tests against database "${dbName}". Create .env.test with a DATABASE_URL whose database name ends in "_test".`,
  );
}

export const prisma = new PrismaClient({
  datasources: { db: { url: process.env.DATABASE_URL } },
});

beforeAll(async () => {
  await prisma.$connect();
});

afterAll(async () => {
  await prisma.$disconnect();
});
