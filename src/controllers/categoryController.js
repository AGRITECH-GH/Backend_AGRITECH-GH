import prisma from "../config/prisma.js";

const UNIQUE_VIOLATION = "P2002";

/** A category the admin has to correct. Answered with 400. */
class InvalidCategoryError extends Error {}

const answerSaveError = (res, error, action) => {
  if (error instanceof InvalidCategoryError) {
    return res.status(400).json({ message: error.message });
  }
  if (error.code === UNIQUE_VIOLATION) {
    return res
      .status(409)
      .json({ message: "A category with this name already exists" });
  }
  console.error(`${action} category error:`, error);
  return res.status(500).json({ message: "Internal server error" });
};

/**
 * Reads the parent a category should go under. Walks up from that parent, so a
 * category can't end up inside itself or one of its own subcategories.
 */
const readParentId = async (parentId, categoryId = null) => {
  if (!parentId) return null;

  let ancestorId = String(parentId);
  while (ancestorId) {
    if (ancestorId === categoryId) {
      throw new InvalidCategoryError(
        "A category can't be placed under itself or one of its subcategories",
      );
    }
    const ancestor = await prisma.category.findUnique({
      where: { id: ancestorId },
      select: { parentId: true },
    });
    if (!ancestor) throw new InvalidCategoryError("Parent category not found");
    ancestorId = ancestor.parentId;
  }
  return String(parentId);
};

const readName = (name) => {
  const text = String(name ?? "").trim();
  if (!text) throw new InvalidCategoryError("Category name is required");
  return text;
};

const readOptionalText = (value) => String(value ?? "").trim() || null;

/** GET /api/categories — what buyers and sellers choose from. */
export const getCategories = async (req, res) => {
  try {
    const categories = await prisma.category.findMany({
      where: { isActive: true, parentId: null },
      include: {
        children: {
          where: { isActive: true },
          select: { id: true, name: true, description: true, iconUrl: true },
        },
      },
      orderBy: { name: "asc" },
    });

    return res.status(200).json({ categories });
  } catch (error) {
    console.error("Get categories error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

const nestUnder = (parentId, categories) =>
  categories
    .filter((category) => category.parentId === parentId)
    .map((category) => ({ ...category, children: nestUnder(category.id, categories) }));

/** GET /api/admin/categories — every category, hidden ones included, nested under its parent. */
export const getAdminCategories = async (req, res) => {
  try {
    const rows = await prisma.category.findMany({
      include: { _count: { select: { listings: true } } },
      orderBy: { name: "asc" },
    });
    const categories = rows.map(({ _count, ...category }) => ({
      ...category,
      listingCount: _count.listings,
    }));

    return res.status(200).json({ categories: nestUnder(null, categories) });
  } catch (error) {
    console.error("Get admin categories error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
};

export const createCategory = async (req, res) => {
  try {
    const { name, description, iconUrl, parentId } = req.body ?? {};

    const category = await prisma.category.create({
      data: {
        name: readName(name),
        description: readOptionalText(description),
        iconUrl: readOptionalText(iconUrl),
        parentId: await readParentId(parentId),
      },
    });

    return res
      .status(201)
      .json({ message: "Category created successfully", category });
  } catch (error) {
    return answerSaveError(res, error, "Create");
  }
};

export const updateCategory = async (req, res) => {
  try {
    const { id } = req.params;
    const { name, description, iconUrl, isActive, parentId } = req.body ?? {};

    const category = await prisma.category.findUnique({ where: { id } });
    if (!category) {
      return res.status(404).json({ message: "Category not found" });
    }

    const updated = await prisma.category.update({
      where: { id },
      data: {
        ...(name !== undefined && { name: readName(name) }),
        ...(description !== undefined && { description: readOptionalText(description) }),
        ...(iconUrl !== undefined && { iconUrl: readOptionalText(iconUrl) }),
        ...(isActive !== undefined && { isActive }),
        ...(parentId !== undefined && { parentId: await readParentId(parentId, id) }),
      },
    });

    return res
      .status(200)
      .json({ message: "Category updated successfully", category: updated });
  } catch (error) {
    return answerSaveError(res, error, "Update");
  }
};
