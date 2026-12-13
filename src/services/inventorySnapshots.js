import prisma from "../config/prisma.js";

/** Stores what each seller's active stock is worth today. Running again updates today's value. */
export const recordInventorySnapshots = async (now = new Date()) => {
  const today = now.toISOString().slice(0, 10);
  await prisma.$executeRaw`
    INSERT INTO "InventorySnapshot" ("id", "sellerId", "date", "value")
    SELECT
      gen_random_uuid()::text,
      "sellerId",
      ${today}::date,
      COALESCE(SUM("pricePerUnit" * "quantityAvailable") FILTER (WHERE "status" = 'ACTIVE'), 0)
    FROM "Listing"
    GROUP BY "sellerId"
    ON CONFLICT ("sellerId", "date") DO UPDATE SET "value" = EXCLUDED."value"`;
};
