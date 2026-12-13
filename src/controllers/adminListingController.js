import prisma from "../config/prisma.js";
import { clampPaging } from "../utils/pagination.js";
import {
  IMAGES_MAIN_FIRST,
  buildListingFilters,
  buildListingOrder,
} from "../utils/listingQuery.js";
import { createNotification } from "./notificationController.js";

const LISTING_STATUSES = new Set(["DRAFT", "ACTIVE", "PAUSED", "SOLD", "EXPIRED", "REMOVED"]);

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
          images: { orderBy: IMAGES_MAIN_FIRST, take: 1 },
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

/** Takes a listing down, records why, and tells the seller. */
const moderateListing = ({ action, status, verb, allowedFrom }) => async (req, res) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;

    const listing = await prisma.listing.findUnique({ where: { id } });
    if (!listing) {
      return res.status(404).json({ message: "Listing not found" });
    }
    if (!allowedFrom.includes(listing.status)) {
      return res.status(400).json({
        message: `A listing that is ${listing.status.toLowerCase()} can't be ${verb}`,
      });
    }

    const [updated] = await prisma.$transaction([
      prisma.listing.update({ where: { id }, data: { status } }),
      prisma.listingModeration.create({
        data: { action, reason, listingId: id, adminId: req.user.id },
      }),
    ]);

    // The listing is already down, so a failed notification doesn't undo it.
    createNotification({
      userId: listing.sellerId,
      type: "SYSTEM",
      title: `Your listing was ${verb}`,
      message: `An admin ${verb} "${listing.title}". Reason: ${reason}`,
      referenceId: id,
    }).catch((error) => console.error("Moderation notification failed:", error));

    return res.status(200).json({ message: `Listing ${verb}`, listing: updated });
  } catch (error) {
    console.error("Moderate listing error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** PUT /api/admin/listings/:id/pause — the seller can publish it again once it's corrected. */
export const pauseListing = moderateListing({
  action: "PAUSE",
  status: "PAUSED",
  verb: "paused",
  allowedFrom: ["ACTIVE"],
});

/** PUT /api/admin/listings/:id/remove — for good. Kept in the database because orders refer to it. */
export const removeListing = moderateListing({
  action: "REMOVE",
  status: "REMOVED",
  verb: "removed",
  allowedFrom: ["DRAFT", "ACTIVE", "PAUSED", "SOLD", "EXPIRED"],
});
