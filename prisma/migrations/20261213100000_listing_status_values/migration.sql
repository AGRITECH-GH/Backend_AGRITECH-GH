-- New enum values can't be used in the transaction that adds them, so they get their own migration
ALTER TYPE "ListingStatus" ADD VALUE 'DRAFT' BEFORE 'ACTIVE';
ALTER TYPE "ListingStatus" ADD VALUE 'REMOVED';
