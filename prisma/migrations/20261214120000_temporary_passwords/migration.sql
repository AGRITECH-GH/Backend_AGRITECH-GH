-- AlterTable
ALTER TABLE "User" ADD COLUMN "mustChangePassword" BOOLEAN NOT NULL DEFAULT false;

-- Farmers whose agent chose their password and who never changed it: managed by
-- an agent without having asked for one, and no password change since (a change
-- raises tokenVersion).
UPDATE "User" u SET "mustChangePassword" = true
WHERE u."role" = 'FARMER' AND u."agentId" IS NOT NULL AND u."tokenVersion" = 0
  AND u."passwordHash" <> ''
  AND NOT EXISTS (
    SELECT 1 FROM "AgentRequest" ar
    WHERE ar."farmerId" = u."id" AND ar."status" = 'ACCEPTED'
  );
