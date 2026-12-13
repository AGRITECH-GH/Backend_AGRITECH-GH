-- AlterTable
ALTER TABLE "Listing" ADD COLUMN "approvedAt" TIMESTAMP(3);
ALTER TABLE "ListingModeration" ALTER COLUMN "reason" DROP NOT NULL;
ALTER TABLE "BarterRequest" ADD COLUMN "requestedQuantity" DECIMAL(10,2),
ADD COLUMN "stockReservedAt" TIMESTAMP(3);

-- Listings already published stay up: only new or changed ones are reviewed
UPDATE "Listing" SET "approvedAt" = CURRENT_TIMESTAMP WHERE "status" NOT IN ('DRAFT', 'REMOVED');
