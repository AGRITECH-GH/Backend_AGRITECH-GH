import { Router } from "express";
import {
  getPublicUserListings,
  getPublicUserProfile,
  getPublicUserReviews,
  getPublicUserStats,
} from "../controllers/userController.js";

const router = Router();

router.get("/:id/profile", getPublicUserProfile);
router.get("/:id/stats", getPublicUserStats);
router.get("/:id/listings", getPublicUserListings);
router.get("/:id/reviews", getPublicUserReviews);

export default router;
