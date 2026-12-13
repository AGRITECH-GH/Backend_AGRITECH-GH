-- CreateEnum
CREATE TYPE "RefundStatus" AS ENUM ('OWED', 'SENT');

-- CreateTable
CREATE TABLE "Refund" (
    "id" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "status" "RefundStatus" NOT NULL DEFAULT 'OWED',
    "reference" VARCHAR(100),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "announcedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "orderId" TEXT NOT NULL,
    "sentById" TEXT,

    CONSTRAINT "Refund_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "OrderItem" ADD COLUMN "refundId" TEXT;

-- CreateIndex
CREATE INDEX "Refund_status_createdAt_idx" ON "Refund"("status", "createdAt");
CREATE INDEX "Refund_orderId_idx" ON "Refund"("orderId");

-- AddForeignKey
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "Refund"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_sentById_fkey" FOREIGN KEY ("sentById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Paid orders with items cancelled before refunds were recorded. Marked as
-- announced so nobody is emailed: some may have been refunded by hand already.
INSERT INTO "Refund" ("id", "amount", "announcedAt", "orderId")
SELECT gen_random_uuid()::text, SUM(oi."totalPrice"), CURRENT_TIMESTAMP, oi."orderId"
FROM "OrderItem" oi
JOIN "Payment" p ON p."orderId" = oi."orderId"
WHERE oi."status" = 'CANCELLED' AND p."status" = 'SUCCESS'
GROUP BY oi."orderId";

UPDATE "OrderItem" oi SET "refundId" = r."id"
FROM "Refund" r
WHERE r."orderId" = oi."orderId" AND oi."status" = 'CANCELLED';
