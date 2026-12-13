-- CreateTable
CREATE TABLE "AgentCommission" (
    "id" TEXT NOT NULL,
    "saleAmount" DECIMAL(12,2) NOT NULL,
    "rate" DECIMAL(5,2) NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "earnedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "agentId" TEXT NOT NULL,
    "farmerId" TEXT NOT NULL,
    "orderItemId" TEXT NOT NULL,

    CONSTRAINT "AgentCommission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentPayout" (
    "id" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "reference" VARCHAR(100),
    "paidAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "agentId" TEXT NOT NULL,
    "recordedById" TEXT NOT NULL,

    CONSTRAINT "AgentPayout_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AgentCommission_orderItemId_key" ON "AgentCommission"("orderItemId");
CREATE INDEX "AgentCommission_agentId_farmerId_idx" ON "AgentCommission"("agentId", "farmerId");
CREATE INDEX "AgentPayout_agentId_idx" ON "AgentPayout"("agentId");

-- AddForeignKey
ALTER TABLE "AgentCommission" ADD CONSTRAINT "AgentCommission_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "FieldAgent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentCommission" ADD CONSTRAINT "AgentCommission_farmerId_fkey" FOREIGN KEY ("farmerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentCommission" ADD CONSTRAINT "AgentCommission_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "OrderItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentPayout" ADD CONSTRAINT "AgentPayout_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "FieldAgent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentPayout" ADD CONSTRAINT "AgentPayout_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Sales delivered before commission was recorded, at each agent's current rate,
-- up to the 10% maximum: rates weren't limited before
INSERT INTO "AgentCommission" ("id", "saleAmount", "rate", "amount", "earnedAt", "agentId", "farmerId", "orderItemId")
SELECT gen_random_uuid()::text, oi."totalPrice", LEAST(fa."commissionRate", 10),
       ROUND(oi."totalPrice" * LEAST(fa."commissionRate", 10) / 100, 2),
       COALESCE(oi."deliveredAt", o."updatedAt"), fa."id", l."sellerId", oi."id"
FROM "OrderItem" oi
JOIN "Order" o ON o."id" = oi."orderId"
JOIN "Listing" l ON l."id" = oi."listingId"
JOIN "User" u ON u."id" = l."sellerId"
JOIN "FieldAgent" fa ON fa."id" = u."agentId"
LEFT JOIN "Payment" p ON p."orderId" = o."id"
WHERE oi."status" = 'DELIVERED'
  AND (o."paymentMethod" = 'CASH_ON_DELIVERY' OR p."status" = 'SUCCESS');
