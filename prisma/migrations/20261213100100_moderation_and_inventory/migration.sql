-- CreateEnum
CREATE TYPE "ModerationAction" AS ENUM ('PAUSE', 'REMOVE');

-- CreateTable
CREATE TABLE "ListingModeration" (
    "id" TEXT NOT NULL,
    "action" "ModerationAction" NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "listingId" TEXT NOT NULL,
    "adminId" TEXT NOT NULL,

    CONSTRAINT "ListingModeration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InventorySnapshot" (
    "id" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "value" DECIMAL(14,2) NOT NULL,
    "sellerId" TEXT NOT NULL,

    CONSTRAINT "InventorySnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ListingModeration_listingId_idx" ON "ListingModeration"("listingId");
CREATE UNIQUE INDEX "InventorySnapshot_sellerId_date_key" ON "InventorySnapshot"("sellerId", "date");

-- AddForeignKey
ALTER TABLE "ListingModeration" ADD CONSTRAINT "ListingModeration_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "Listing"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ListingModeration" ADD CONSTRAINT "ListingModeration_adminId_fkey" FOREIGN KEY ("adminId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InventorySnapshot" ADD CONSTRAINT "InventorySnapshot_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Listings that sold out before stock and status were kept in step
UPDATE "Listing" SET "status" = 'SOLD' WHERE "status" = 'ACTIVE' AND "quantityAvailable" <= 0;
