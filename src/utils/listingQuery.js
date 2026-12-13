// The filters, sorting and fields the public and admin listing lists share.
import prisma from "../config/prisma.js";
import { ALLOWED_LISTING_TYPES } from "./listingFields.js";

const MAX_SEARCH_LENGTH = 100;

const SORT_ORDERS = {
  newest: { createdAt: "desc" },
  // Waiting longest first, for the review queue
  "longest-waiting": { updatedAt: "asc" },
  "price-asc": { pricePerUnit: "asc" },
  "price-desc": { pricePerUnit: "desc" },
};

/** Photos with the main one first. */
export const IMAGES_MAIN_FIRST = [{ isPrimary: "desc" }, { sortOrder: "asc" }];

/** Unknown values sort newest first. The id keeps pages stable when values are equal. */
export const buildListingOrder = (sort) => [
  Object.hasOwn(SORT_ORDERS, String(sort)) ? SORT_ORDERS[sort] : SORT_ORDERS.newest,
  { id: "desc" },
];

const readSearchText = (value) => String(value || "").trim().slice(0, MAX_SEARCH_LENGTH);

const contains = (text) => ({ contains: text, mode: "insensitive" });

/** A category's id with the ids of everything filed under it. */
const getCategoryBranchIds = async (rootId) => {
  const ids = new Set([rootId]);
  let parentIds = [rootId];
  while (parentIds.length > 0) {
    const children = await prisma.category.findMany({
      where: { parentId: { in: parentIds } },
      select: { id: true },
    });
    parentIds = children.map((child) => child.id).filter((id) => !ids.has(id));
    parentIds.forEach((id) => ids.add(id));
  }
  return [...ids];
};

const buildPriceFilter = (minPrice, maxPrice) => {
  const min = Number.parseFloat(minPrice);
  const max = Number.parseFloat(maxPrice);
  return {
    ...(min >= 0 && { gte: min }),
    ...(max >= 0 && { lte: max }),
  };
};

/** The Prisma filter for a listing search. Who may see which status is the caller's job. */
export const buildListingFilters = async (query) => {
  const filters = {
    pricePerUnit: buildPriceFilter(query.minPrice, query.maxPrice),
    AND: [],
  };

  const category = String(query.category || "").trim();
  if (category) filters.categoryId = { in: await getCategoryBranchIds(category) };

  const listingType = String(query.listingType || "").trim().toUpperCase();
  if (ALLOWED_LISTING_TYPES.includes(listingType)) filters.listingType = listingType;

  const location = readSearchText(query.location);
  if (location) {
    filters.AND.push({
      OR: [
        { location: contains(location) },
        { seller: { region: { equals: location, mode: "insensitive" } } },
      ],
    });
  }

  const search = readSearchText(query.search);
  if (search) {
    filters.AND.push({
      OR: [
        { title: contains(search) },
        { description: contains(search) },
        { seller: { fullName: contains(search) } },
      ],
    });
  }

  return filters;
};
