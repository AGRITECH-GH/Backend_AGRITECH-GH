import prisma from "../config/prisma.js";
import { clampPaging } from "../utils/pagination.js";
import {
  IMAGES_MAIN_FIRST,
  buildListingFilters,
  buildListingOrder,
} from "../utils/listingQuery.js";
import { createNotification } from "./notificationController.js";

const LISTING_STATUSES = new Set([
  "DRAFT",
  "IN_REVIEW",
  "ACTIVE",
  "PAUSED",
  "SOLD",
  "EXPIRED",
  "REMOVED",
]);

/** GET /api/admin/listings — every listing, with the public filters plus `status`. */
export const getAdminListings = async (req, res) => {
  try {
    const { page, limit } = clampPaging(req.query.page, req.query.limit);
    const status = String(req.query.status || "").trim().toUpperCase();
    const where = {
      ...(await buildListingFilters(req.query)),
      ...(LISTING_STATUSES.has(status) && { status }),
    };

    const [listings, total] = await Promise.all([
      prisma.listing.findMany({
        where,
        include: {
          seller: { select: { id: true, fullName: true, email: true } },
          category: { select: { id: true, name: true } },
          images: { orderBy: IMAGES_MAIN_FIRST },
          moderations: {
            orderBy: { createdAt: "desc" },
            take: 1,
            select: {
              action: true,
              reason: true,
              createdAt: true,
              admin: { select: { id: true, fullName: true } },
            },
          },
        },
        orderBy: buildListingOrder(req.query.sort),
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.listing.count({ where }),
    ]);

    return res.status(200).json({
      listings: listings.map(({ moderations, ...listing }) => ({
        ...listing,
        lastModeration: moderations[0] ?? null,
      })),
      pagination: { total, page, limit, totalPages: Math.ceil(total / limit) },
    });
  } catch (error) {
    console.error("Get admin listings error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

const tellSeller = (listing, title, message) =>
  // The decision already stands, so a failed notification doesn't undo it.
  createNotification({
    userId: listing.sellerId,
    type: "SYSTEM",
    title,
    message,
    referenceId: listing.id,
  }).catch((error) => console.error("Moderation notification failed:", error));

/** Records a decision on a listing, why it was made, and tells the seller. */
const moderateListing = ({ action, verb, allowedFrom, changesFor, describe }) => async (req, res) => {
  try {
    const { id } = req.params;
    const { reason = null, updatedAt } = req.body;

    const listing = await prisma.listing.findUnique({ where: { id } });
    if (!listing) {
      return res.status(404).json({ message: "Listing not found" });
    }
    if (!allowedFrom.includes(listing.status)) {
      const status = listing.status.toLowerCase().replace("_", " ");
      return res.status(400).json({ message: `A listing that is ${status} can't be ${verb}` });
    }

    const isStale = updatedAt && new Date(updatedAt).getTime() !== listing.updatedAt.getTime();
    const updated = isStale
      ? null
      : await prisma.$transaction(async (tx) => {
          const { count } = await tx.listing.updateMany({
            where: { id, updatedAt: listing.updatedAt },
            data: changesFor(listing),
          });
          if (count === 0) return null;
          await tx.listingModeration.create({
            data: { action, reason, listingId: id, adminId: req.user.id },
          });
          return tx.listing.findUnique({ where: { id } });
        });

    if (!updated) {
      return res
        .status(409)
        .json({ message: "This listing has changed since you opened it. Check it again." });
    }

    await tellSeller(listing, `Your listing was ${verb}`, describe(listing, reason));

    return res.status(200).json({ message: `Listing ${verb}`, listing: updated });
  } catch (error) {
    console.error("Moderate listing error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * PUT /api/admin/listings/:id/approve — puts it on sale. Body: { updatedAt }, as
 * the admin saw it, so a change made meanwhile isn't approved unseen.
 */
export const approveListing = moderateListing({
  action: "APPROVE",
  verb: "approved",
  allowedFrom: ["IN_REVIEW"],
  changesFor: (listing) => ({
    approvedAt: new Date(),
    status: Number(listing.quantityAvailable) > 0 ? "ACTIVE" : "SOLD",
  }),
  describe: ({ title }) => `"${title}" was approved. Buyers can see it now.`,
});

/** PUT /api/admin/listings/:id/reject — sends it back to the seller as a draft. */
export const rejectListing = moderateListing({
  action: "REJECT",
  verb: "sent back",
  allowedFrom: ["IN_REVIEW"],
  changesFor: () => ({ status: "DRAFT", approvedAt: null }),
  describe: ({ title }, reason) =>
    `"${title}" wasn't approved. Reason: ${reason} Correct it and publish it again.`,
});

/** PUT /api/admin/listings/:id/pause — publishing it again needs another review. */
export const pauseListing = moderateListing({
  action: "PAUSE",
  verb: "paused",
  allowedFrom: ["ACTIVE"],
  changesFor: () => ({ status: "PAUSED", approvedAt: null }),
  describe: ({ title }, reason) => `An admin paused "${title}". Reason: ${reason}`,
});

/** PUT /api/admin/listings/:id/remove — for good. Kept in the database because orders refer to it. */
export const removeListing = moderateListing({
  action: "REMOVE",
  verb: "removed",
  allowedFrom: ["DRAFT", "IN_REVIEW", "ACTIVE", "PAUSED", "SOLD", "EXPIRED"],
  changesFor: () => ({ status: "REMOVED", approvedAt: null }),
  describe: ({ title }, reason) => `An admin removed "${title}". Reason: ${reason}`,
});
