// The rules checkout and cart validation share.

/**
 * Reads an optional list of cart item ids, from a JSON array or a
 * comma-separated query value. Null means "the whole cart".
 */
export const parseCartItemIds = (value) => {
  if (value === undefined || value === null || value === "") return null;
  const ids = Array.isArray(value) ? value : String(value).split(",");
  return [...new Set(ids.map((id) => String(id).trim()).filter(Boolean))];
};

/** The chosen cart items, or null when an id isn't in this cart. */
export const pickCartItems = (cartItems, ids) => {
  if (ids === null) return cartItems;
  const chosen = cartItems.filter((item) => ids.includes(item.id));
  return chosen.length === ids.length ? chosen : null;
};

const describeProblem = ({ listing, quantity }) => {
  if (listing.status !== "ACTIVE") return "Listing is no longer available";
  if (Number(listing.quantityAvailable) < Number(quantity)) {
    return `Only ${listing.quantityAvailable} ${listing.unit} available, you requested ${quantity}`;
  }
  return null;
};

/** Splits cart items into what can be ordered and what stops them, with the total. */
export const checkCartItems = (cartItems) => {
  const issues = [];
  const lines = [];

  for (const item of cartItems) {
    const issue = describeProblem(item);
    if (issue) {
      issues.push({ listingId: item.listing.id, title: item.listing.title, issue });
      continue;
    }
    const unitPrice = Number(item.listing.pricePerUnit);
    const quantity = Number(item.quantity);
    lines.push({
      listingId: item.listing.id,
      quantityOrdered: quantity,
      unitPriceAtOrder: unitPrice,
      totalPrice: unitPrice * quantity,
    });
  }

  return { issues, lines, total: lines.reduce((sum, line) => sum + line.totalPrice, 0) };
};
