import prisma from "../config/prisma.js";
import { clampPaging } from "../utils/pagination.js";
import { discardUploads } from "../utils/uploads.js";
import {
  ALLOWED_LISTING_TYPES,
  ALLOWED_UNITS,
  InvalidListingError,
  parseBoolean,
  parseHarvestDate,
  parsePositiveNumber,
  readListingChanges,
  resolveNewListingStatus,
} from "../utils/listingFields.js";
import {
  IMAGES_MAIN_FIRST,
  buildListingFilters,
  buildListingOrder,
} from "../utils/listingQuery.js";

// CSV bulk upload limits (OWASP A04): bound the work one upload can cause and
// match the column sizes in prisma/schema.prisma (title/location VarChar(200)).
const CSV_MAX_ROWS = 500;
const CSV_MAX_LENGTHS = { title: 200, location: 200, description: 5000, categoryid: 100 };
const CSV_ALLOWED_MIME_TYPES = new Set([
  "text/csv",
  "application/csv",
  "application/vnd.ms-excel",
  "text/plain",
]);

const OWNER_STATUS_FILTERS = new Set([
  "DRAFT",
  "IN_REVIEW",
  "ACTIVE",
  "PAUSED",
  "SOLD",
  "EXPIRED",
]);
const MAX_LISTING_IMAGES = 5;
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_HISTORY_DAYS = 30;
const MAX_HISTORY_DAYS = 365;

const parseCsvRows = (csvContent = "") => {
  const lines = csvContent
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length < 2) {
    return { headers: [], rows: [] };
  }

  const parseLine = (line) => {
    const result = [];
    let current = "";
    let inQuotes = false;

    for (let i = 0; i < line.length; i += 1) {
      const char = line[i];
      const nextChar = line[i + 1];

      if (char === '"') {
        if (inQuotes && nextChar === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (char === "," && !inQuotes) {
        result.push(current.trim());
        current = "";
      } else {
        current += char;
      }
    }

    result.push(current.trim());
    return result;
  };

  const headers = parseLine(lines[0]).map((header) => header.toLowerCase());
  const rows = lines.slice(1).map((line) => {
    const values = parseLine(line);
    return headers.reduce((acc, key, index) => {
      acc[key] = values[index] ?? "";
      return acc;
    }, {});
  });

  return { headers, rows };
};

export const createListing = async (req, res) => {
  try {
    const {
      title,
      description,
      pricePerUnit,
      quantity,
      unit,
      location,
      categoryId,
      listingType,
      harvestDate,
      minimumOrderQty,
      negotiable,
      isDraft,
      status,
    } = req.body;

    const resolvedStatus = resolveNewListingStatus({ isDraft, status });
    const isDraftListing = resolvedStatus === "DRAFT";
    const parsedPrice = parsePositiveNumber(pricePerUnit);
    const parsedQuantity = parsePositiveNumber(quantity);
    const parsedMinimumOrderQty = parsePositiveNumber(minimumOrderQty);
    const parsedHarvestDate = parseHarvestDate(harvestDate);

    const normalizedUnit =
      typeof unit === "string" ? unit.trim().toUpperCase() : "";
    const normalizedListingType =
      typeof listingType === "string"
        ? listingType.trim().toUpperCase()
        : "SELL";

    const requiredFields = {
      title,
      categoryId,
      ...(isDraftListing
        ? {}
        : {
            pricePerUnit: parsedPrice,
            quantity: parsedQuantity,
            unit: normalizedUnit,
            location,
            listingType: normalizedListingType,
          }),
    };
    const missingFields = Object.keys(requiredFields).filter(
      (key) => !requiredFields[key],
    );
    if (missingFields.length > 0) {
      return res.status(400).json({
        message: `Missing required fields: ${missingFields.join(", ")}`,
      });
    }

    if (normalizedUnit && !ALLOWED_UNITS.includes(normalizedUnit)) {
      return res.status(400).json({ message: "Invalid unit provided" });
    }

    if (
      normalizedListingType &&
      !ALLOWED_LISTING_TYPES.includes(normalizedListingType)
    ) {
      return res.status(400).json({ message: "Invalid listing type provided" });
    }

    if (harvestDate && !parsedHarvestDate) {
      return res.status(400).json({ message: "Invalid harvest date" });
    }

    if (minimumOrderQty !== undefined && !parsedMinimumOrderQty) {
      return res
        .status(400)
        .json({ message: "Invalid minimum order quantity" });
    }

    if (
      parsedMinimumOrderQty &&
      parsedQuantity &&
      parsedMinimumOrderQty > parsedQuantity
    ) {
      return res.status(400).json({
        message: "Minimum order quantity cannot exceed available quantity",
      });
    }

    const listing = await prisma.listing.create({
      data: {
        title: title.trim(),
        description,
        pricePerUnit: parsedPrice ?? 0.01,
        quantity: parsedQuantity ?? 0.01,
        quantityAvailable: parsedQuantity ?? 0.01,
        unit: normalizedUnit || "KG",
        location: location?.trim() || "Draft",
        listingType: normalizedListingType || "SELL",
        categoryId,
        negotiable: parseBoolean(negotiable),
        ...(parsedMinimumOrderQty && {
          minimumOrderQty: parsedMinimumOrderQty,
        }),
        status: resolvedStatus,
        ...(parsedHarvestDate && { harvestDate: parsedHarvestDate }),
        sellerId: req.user.id,
      },
      include: {
        seller: { select: { id: true, fullName: true, email: true } },
        category: true,
      },
    });

    return res
      .status(201)
      .json({
        message: isDraftListing ? "Draft saved" : "Listing sent for review",
        listing,
      });
  } catch (error) {
    console.error("Create listing error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** Owners see every listing of theirs an admin hasn't removed; everyone else sees what's for sale. */
const buildVisibilityFilter = ({ status, ownerId }, userId, isOwnList) => {
  if (!isOwnList) return { status: "ACTIVE", ...(ownerId && { sellerId: String(ownerId) }) };

  const wanted = String(status || "").trim().toUpperCase();
  return {
    sellerId: userId,
    status: OWNER_STATUS_FILTERS.has(wanted) ? wanted : { not: "REMOVED" },
  };
};

export const getAllListings = async (req, res) => {
  try {
    const userId = req.user?.id;
    const wantsOwn = parseBoolean(req.query.mine);

    // Say 401 rather than send public results, so the client can refresh its token.
    if (wantsOwn && !userId) {
      return res.status(401).json({ message: "Log in to see your own listings" });
    }

    const isOwnList = wantsOwn || (Boolean(userId) && req.query.ownerId === userId);
    const { page, limit } = clampPaging(req.query.page, req.query.limit);
    const where = {
      ...(await buildListingFilters(req.query)),
      ...buildVisibilityFilter(req.query, userId, isOwnList),
    };

    const [listings, total] = await Promise.all([
      prisma.listing.findMany({
        where,
        include: {
          seller: { select: { id: true, fullName: true } },
          category: { select: { id: true, name: true } },
          images: { orderBy: IMAGES_MAIN_FIRST, take: 1 },
        },
        orderBy: buildListingOrder(req.query.sort),
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.listing.count({ where }),
    ]);

    return res.status(200).json({
      listings,
      pagination: { total, page, limit, totalPages: Math.ceil(total / limit) },
    });
  } catch (error) {
    console.error("Get listings error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

export const getListingById = async (req, res) => {
  try {
    const { id } = req.params;

    const listing = await prisma.listing.findUnique({
      where: { id },
      include: {
        seller: { select: { id: true, fullName: true } },
        category: true,
        images: { orderBy: IMAGES_MAIN_FIRST },
      },
    });

    const isAdmin = req.user?.role === "ADMIN";
    const isSeller = Boolean(req.user) && listing?.sellerId === req.user.id;
    const isVisible =
      listing?.status === "ACTIVE" ||
      isAdmin ||
      (isSeller && listing.status !== "REMOVED");

    if (!listing || !isVisible) {
      // An expired token may belong to the seller: 401 lets the client refresh and retry.
      if (listing && req.hasInvalidToken) {
        return res.status(401).json({ message: "Invalid or expired token" });
      }
      return res.status(404).json({ message: "Listing not found" });
    }

    return res.status(200).json({ listing });
  } catch (error) {
    console.error("Get listing error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** Why this user can't change the listing, or null when they can. */
const describeOwnershipProblem = (listing, userId, action) => {
  if (!listing || listing.status === "REMOVED") {
    return { status: 404, message: "Listing not found" };
  }
  if (listing.sellerId !== userId) {
    return { status: 403, message: `You can only ${action} your own listings` };
  }
  return null;
};

export const updateListing = async (req, res) => {
  try {
    const { id } = req.params;
    const listing = await prisma.listing.findUnique({ where: { id } });

    const problem = describeOwnershipProblem(listing, req.user.id, "update");
    if (problem) {
      return res.status(problem.status).json({ message: problem.message });
    }

    const updated = await prisma.listing.update({
      where: { id },
      data: readListingChanges(req.body ?? {}, listing),
      include: {
        seller: { select: { id: true, fullName: true } },
        category: true,
      },
    });

    return res
      .status(200)
      .json({ message: "Listing updated successfully", listing: updated });
  } catch (error) {
    if (error instanceof InvalidListingError) {
      return res.status(400).json({ message: error.message });
    }
    console.error("Update listing error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

export const deleteListing = async (req, res) => {
  try {
    const { id } = req.params;
    const listing = await prisma.listing.findUnique({ where: { id } });

    const problem = describeOwnershipProblem(listing, req.user.id, "delete");
    if (problem) {
      return res.status(problem.status).json({ message: problem.message });
    }

    await prisma.listing.delete({ where: { id } });

    return res.status(200).json({ message: "Listing deleted successfully" });
  } catch (error) {
    console.error("Delete listing error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

export const uploadListingImages = async (req, res) => {
  const files = req.files ?? [];
  const refuse = async (status, message) => {
    await discardUploads(files);
    return res.status(status).json({ message });
  };

  try {
    const { id } = req.params;
    const listing = await prisma.listing.findUnique({
      where: { id },
      include: { images: { select: { isPrimary: true, sortOrder: true } } },
    });

    const problem = describeOwnershipProblem(listing, req.user.id, "upload images to");
    if (problem) return refuse(problem.status, problem.message);

    if (files.length === 0) {
      return res.status(400).json({ message: "No images uploaded" });
    }

    const existing = listing.images;
    const placesLeft = Math.max(0, MAX_LISTING_IMAGES - existing.length);
    if (files.length > placesLeft) {
      return refuse(
        400,
        `A listing can have at most ${MAX_LISTING_IMAGES} photos. You can add ${placesLeft} more.`,
      );
    }

    const hasPrimary = existing.some((image) => image.isPrimary);
    const nextSortOrder = Math.max(-1, ...existing.map((image) => image.sortOrder)) + 1;

    const [, ...images] = await prisma.$transaction([
      // Buyers would see photos no admin has looked at
      prisma.listing.update({
        where: { id },
        data: {
          approvedAt: null,
          ...(listing.status === "ACTIVE" && { status: "IN_REVIEW" }),
        },
      }),
      ...files.map((file, index) =>
        prisma.listingImage.create({
          data: {
            imageUrl: file.path,
            isPrimary: !hasPrimary && index === 0,
            sortOrder: nextSortOrder + index,
            listingId: id,
          },
        }),
      ),
    ]);

    return res
      .status(201)
      .json({ message: "Images uploaded successfully", images });
  } catch (error) {
    console.error("Upload listing images error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** GET /api/listings/inventory-value?days=30 — what the caller's active stock was worth each day. */
export const getInventoryValueHistory = async (req, res) => {
  try {
    const requestedDays = Number.parseInt(req.query.days, 10) || DEFAULT_HISTORY_DAYS;
    const days = Math.min(MAX_HISTORY_DAYS, Math.max(1, requestedDays));

    const snapshots = await prisma.inventorySnapshot.findMany({
      where: {
        sellerId: req.user.id,
        date: { gte: new Date(Date.now() - days * DAY_MS) },
      },
      select: { date: true, value: true },
      orderBy: { date: "asc" },
    });

    return res.status(200).json({ snapshots });
  } catch (error) {
    console.error("Get inventory value history error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

export const bulkUploadListings = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: "CSV file is required" });
    }

    const mimeType = String(req.file?.mimetype || "").toLowerCase();
    if (!CSV_ALLOWED_MIME_TYPES.has(mimeType)) {
      return res.status(400).json({ message: "Unsupported CSV file type" });
    }

    const fileName = String(req.file.originalname || "").toLowerCase();
    if (!fileName.endsWith(".csv")) {
      return res.status(400).json({ message: "Only CSV files are supported" });
    }

    const csvContent = req.file.buffer.toString("utf-8");
    const { rows } = parseCsvRows(csvContent);

    if (!rows.length) {
      return res.status(400).json({ message: "CSV has no data rows" });
    }

    if (rows.length > CSV_MAX_ROWS) {
      return res.status(400).json({
        message: `CSV can have at most ${CSV_MAX_ROWS} rows. Split it into smaller files.`,
      });
    }

    const results = [];

    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      const rowNumber = i + 2;

      const title = row.title?.trim();
      const categoryId = row.categoryid?.trim();
      const location = row.location?.trim();
      const unit = row.unit?.trim().toUpperCase() || "KG";
      const listingType = row.listingtype?.trim().toUpperCase() || "SELL";
      const pricePerUnit = parsePositiveNumber(row.priceperunit);
      const quantity = parsePositiveNumber(row.quantity);
      const harvestDate = parseHarvestDate(row.harvestdate);
      const minimumOrderQty = parsePositiveNumber(row.minimumorderqty);
      const negotiable = parseBoolean(row.negotiable);
      const isDraft = parseBoolean(row.isdraft);

      const rowErrors = [];
      if (!title) rowErrors.push("title is required");
      if (!categoryId) rowErrors.push("categoryId is required");
      if (!location && !isDraft) rowErrors.push("location is required");
      if (!pricePerUnit && !isDraft) rowErrors.push("pricePerUnit must be > 0");
      if (!quantity && !isDraft) rowErrors.push("quantity must be > 0");
      if (!ALLOWED_UNITS.includes(unit)) rowErrors.push("invalid unit");
      if (!ALLOWED_LISTING_TYPES.includes(listingType))
        rowErrors.push("invalid listingType");
      if (row.harvestdate && !harvestDate)
        rowErrors.push("invalid harvestDate");
      if (row.minimumorderqty && !minimumOrderQty)
        rowErrors.push("invalid minimumOrderQty");
      if (minimumOrderQty && quantity && minimumOrderQty > quantity) {
        rowErrors.push("minimumOrderQty cannot exceed quantity");
      }
      for (const [column, maxLength] of Object.entries(CSV_MAX_LENGTHS)) {
        if (String(row[column] ?? "").trim().length > maxLength) {
          rowErrors.push(`${column} must be at most ${maxLength} characters`);
        }
      }

      if (rowErrors.length > 0) {
        results.push({ row: rowNumber, status: "failed", errors: rowErrors });
        continue;
      }

      try {
        const created = await prisma.listing.create({
          data: {
            title,
            description: row.description?.trim() || title,
            pricePerUnit: pricePerUnit ?? 0.01,
            quantity: quantity ?? 0.01,
            quantityAvailable: quantity ?? 0.01,
            unit,
            location: location || "Draft",
            categoryId,
            listingType,
            negotiable,
            ...(minimumOrderQty && { minimumOrderQty }),
            status: isDraft ? "DRAFT" : "IN_REVIEW",
            ...(harvestDate && { harvestDate }),
            sellerId: req.user.id,
          },
          select: { id: true, title: true, status: true },
        });

        results.push({ row: rowNumber, status: "created", listing: created });
      } catch (error) {
        results.push({
          row: rowNumber,
          status: "failed",
          errors: [error?.message || "Failed to create listing"],
        });
      }
    }

    const createdCount = results.filter(
      (result) => result.status === "created",
    ).length;
    const failedCount = results.length - createdCount;

    return res.status(200).json({
      message: "CSV processing completed",
      summary: {
        totalRows: results.length,
        createdCount,
        failedCount,
      },
      results,
    });
  } catch (error) {
    console.error("Bulk upload listings error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};
