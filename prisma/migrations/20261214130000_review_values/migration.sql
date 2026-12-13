-- New enum values can't be used in the transaction that adds them, so they get their own migration
ALTER TYPE "ListingStatus" ADD VALUE 'IN_REVIEW' AFTER 'DRAFT';
ALTER TYPE "ModerationAction" ADD VALUE 'APPROVE';
ALTER TYPE "ModerationAction" ADD VALUE 'REJECT';
