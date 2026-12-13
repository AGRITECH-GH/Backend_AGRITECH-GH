// Keeps a listing's stock and its SOLD/ACTIVE status in step.
// Call these inside a transaction.

export class OutOfStockError extends Error {
  constructor(listingId) {
    super("Not enough stock left");
    this.name = "OutOfStockError";
    this.listingId = listingId;
  }
}

/** Takes stock for an order; a listing that reaches 0 becomes SOLD. */
export const takeStock = async (tx, listingId, quantity) => {
  // The stock check is part of the update, so two buyers can't take the last unit.
  const { count } = await tx.listing.updateMany({
    where: { id: listingId, status: "ACTIVE", quantityAvailable: { gte: quantity } },
    data: { quantityAvailable: { decrement: quantity } },
  });
  if (count === 0) throw new OutOfStockError(listingId);

  await tx.listing.updateMany({
    where: { id: listingId, quantityAvailable: { lte: 0 } },
    data: { status: "SOLD" },
  });
};

/** Puts stock back after a cancellation; a listing that had sold out is for sale
 * again, unless what an admin approved has changed since. */
export const returnStock = async (tx, listingId, quantity) => {
  const soldOut = { id: listingId, status: "SOLD", quantityAvailable: { lte: 0 } };
  await tx.listing.updateMany({
    where: { ...soldOut, approvedAt: { not: null } },
    data: { status: "ACTIVE" },
  });
  await tx.listing.updateMany({
    where: { ...soldOut, approvedAt: null },
    data: { status: "IN_REVIEW" },
  });
  await tx.listing.update({
    where: { id: listingId },
    data: { quantityAvailable: { increment: quantity } },
  });
};
