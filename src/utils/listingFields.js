// Reading and checking the listing fields sellers send.

export const ALLOWED_UNITS = ["KG", "BAG", "CRATE", "PIECE", "LITRE", "BUNDLE"];
export const ALLOWED_LISTING_TYPES = ["SELL", "BARTER", "BOTH"];
const SELLER_STATUSES = ["ACTIVE", "PAUSED", "SOLD", "EXPIRED"];
const MAX_TEXT_LENGTH = 200;

export const parseBoolean = (value) => {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    return normalized === "true" || normalized === "1" || normalized === "yes";
  }
  if (typeof value === "number") return value === 1;
  return false;
};

export const parsePositiveNumber = (value) => {
  if (value === undefined || value === null || value === "") return null;
  const parsed = Number.parseFloat(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
};

export const parseHarvestDate = (value) => {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date;
};

const normalizeStatus = (status) => {
  const normalized = String(status || "").trim().toUpperCase();
  return SELLER_STATUSES.includes(normalized) ? normalized : null;
};

/** A new listing is a draft, whichever way that was asked for, or goes to an admin for review. */
export const resolveNewListingStatus = ({ isDraft, status }) => {
  const isDraftStatus = ["DRAFT", "PAUSED"].includes(String(status || "").trim().toUpperCase());
  return parseBoolean(isDraft) || isDraftStatus ? "DRAFT" : "IN_REVIEW";
};

const isBlank = (value) => value === null || String(value).trim() === "";

/** A change the seller has to correct. Answered with 400. */
export class InvalidListingError extends Error {
  constructor(message) {
    super(message);
    this.name = "InvalidListingError";
  }
}

const readText = (value, label) => {
  const text = String(value ?? "").trim();
  if (!text) throw new InvalidListingError(`${label} cannot be empty`);
  if (text.length > MAX_TEXT_LENGTH) {
    throw new InvalidListingError(`${label} must be at most ${MAX_TEXT_LENGTH} characters`);
  }
  return text;
};

const readPositive = (value, message) => {
  const number = isBlank(value) ? NaN : Number(value);
  if (!Number.isFinite(number) || number <= 0) throw new InvalidListingError(message);
  return number;
};

const readStock = (value) => {
  const stock = isBlank(value) ? NaN : Number(value);
  if (!Number.isFinite(stock) || stock < 0) {
    throw new InvalidListingError("Available quantity must be 0 or more");
  }
  return stock;
};

const readChoice = (value, allowed, message) => {
  const choice = String(value ?? "").trim().toUpperCase();
  if (!allowed.includes(choice)) throw new InvalidListingError(message);
  return choice;
};

const readHarvestDate = (value) => {
  if (isBlank(value)) return null;
  const date = parseHarvestDate(value);
  if (!date) throw new InvalidListingError("Invalid harvest date");
  return date;
};

// How to read each field a seller may change. Absent fields are left alone.
const FIELD_READERS = {
  title: (value) => readText(value, "Title"),
  location: (value) => readText(value, "Location"),
  categoryId: (value) => readText(value, "Category"),
  description: (value) => (isBlank(value) ? null : String(value)),
  pricePerUnit: (value) => readPositive(value, "Price must be greater than 0"),
  quantity: (value) => readPositive(value, "Quantity must be greater than 0"),
  quantityAvailable: readStock,
  minimumOrderQty: (value) =>
    isBlank(value) ? null : readPositive(value, "Invalid minimum order quantity"),
  unit: (value) => readChoice(value, ALLOWED_UNITS, "Invalid unit provided"),
  listingType: (value) =>
    readChoice(value, ALLOWED_LISTING_TYPES, "Invalid listing type provided"),
  negotiable: parseBoolean,
  harvestDate: readHarvestDate,
};

const resolveRequestedStatus = ({ publish, isDraft, status }, listing) => {
  if (parseBoolean(publish)) return "ACTIVE";
  const requested = parseBoolean(isDraft) ? "PAUSED" : normalizeStatus(status);
  // Taking down a listing that isn't published leaves it a draft.
  const isUnpublished = ["DRAFT", "IN_REVIEW"].includes(listing.status);
  return requested === "PAUSED" && isUnpublished ? "DRAFT" : requested;
};

// What an admin looks at. Price and stock can change without another review.
const REVIEWED_FIELDS = ["title", "description", "categoryId", "unit"];

const changesReviewedContent = (changes, listing) =>
  REVIEWED_FIELDS.some(
    (field) => changes[field] !== undefined && changes[field] !== (listing[field] ?? null),
  );

const resolveUpdatedStatus = (body, listing, { stock, isApproved }) => {
  const isRestocked =
    listing.status === "SOLD" && Number(listing.quantityAvailable) <= 0 && stock > 0;
  const status =
    resolveRequestedStatus(body, listing) ?? (isRestocked ? "ACTIVE" : listing.status);
  if (status !== "ACTIVE") return status;
  if (!isApproved) return "IN_REVIEW";
  return stock > 0 ? "ACTIVE" : "SOLD";
};

/**
 * The database changes for a seller's update: every field that was sent,
 * including zero and empty values, plus the status that follows from them. A
 * published listing whose content changed goes back to an admin.
 */
export const readListingChanges = (body, listing) => {
  const changes = {};
  for (const [field, read] of Object.entries(FIELD_READERS)) {
    if (body[field] !== undefined) changes[field] = read(body[field]);
  }

  const stock = changes.quantityAvailable ?? Number(listing.quantityAvailable);
  const minimum = changes.minimumOrderQty === undefined ? listing.minimumOrderQty : changes.minimumOrderQty;
  const limitsChanged =
    changes.quantityAvailable !== undefined || changes.minimumOrderQty !== undefined;
  // A sold-out listing keeps its minimum for when it is restocked.
  if (limitsChanged && stock > 0 && minimum !== null && Number(minimum) > stock) {
    throw new InvalidListingError("Minimum order quantity cannot exceed available quantity");
  }

  const needsReview = changesReviewedContent(changes, listing);
  const isApproved = Boolean(listing.approvedAt) && !needsReview;
  return {
    ...changes,
    ...(needsReview && { approvedAt: null }),
    status: resolveUpdatedStatus(body, listing, { stock, isApproved }),
  };
};
