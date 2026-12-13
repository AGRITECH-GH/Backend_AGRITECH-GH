-- AlterTable: per-seller fulfilment status on each order line
ALTER TABLE "OrderItem" ADD COLUMN "status" "OrderStatus" NOT NULL DEFAULT 'PENDING',
ADD COLUMN "deliveredAt" TIMESTAMP(3);

-- Backfill: existing items inherit their order's current status
UPDATE "OrderItem" AS oi
SET "status" = o."status", "deliveredAt" = o."deliveredAt"
FROM "Order" AS o
WHERE oi."orderId" = o."id";
