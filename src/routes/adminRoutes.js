/**
 * @file adminRoutes.js
 * @description Admin-only management routes.
 *
 * Security:
 *  - authenticate + authorize("ADMIN"): applied to the entire router (A01/A07)
 *  - authenticatedWriteLimiter (60/15 min per user) on all mutating routes
 *    (A04 — admins are privileged users; limiting writes prevents runaway scripts
 *    or compromised admin sessions from bulk-deleting data)
 */
import { Router } from "express";
import { authenticate, authorize } from "../middleware/authenticate.js";
import {
  getAllUsers,
  updateUser,
  getAllOrders,
  deleteUser,
  getPendingKYCSubmissions,
  getReviewedKYCSubmissions,
  approveKYC,
  rejectKYC,
  getKYCStatus,
  resendKYCDecisionEmail,
} from "../controllers/adminController.js";
import {
  createCategory,
  getAdminCategories,
  updateCategory,
} from "../controllers/categoryController.js";
import { getDashboardStats, getRevenueReport } from "../controllers/adminReportController.js";
import { recordPayout } from "../controllers/commissionController.js";
import { getRefunds, markRefundSent } from "../controllers/refundController.js";
import {
  approveListing,
  getAdminListings,
  rejectListing,
  pauseListing,
  removeListing,
} from "../controllers/adminListingController.js";
import {
  getDisputes,
  getDisputeById,
  mediateDispute,
} from "../controllers/disputeController.js";
import { authenticatedWriteLimiter } from "../middleware/rateLimiter.js";
import { validate, schemas } from "../middleware/validate.js";

const router = Router();

router.use(authenticate, authorize("ADMIN"));

// Read-only — covered by globalLimiter applied at app level
router.get("/stats",          getDashboardStats);
router.get("/revenue",        getRevenueReport);
router.get("/users",          getAllUsers);
router.get("/orders",         getAllOrders);
router.get("/categories",     getAdminCategories);
router.get("/listings",       getAdminListings);
router.get("/refunds",        getRefunds);

// Write — additionally rate-limited per user
router.put("/users/:id",      authenticatedWriteLimiter, validate(schemas.adminUpdateUser), updateUser);
router.delete("/users/:id",   authenticatedWriteLimiter, deleteUser);
router.post("/categories",    authenticatedWriteLimiter, validate(schemas.createCategory), createCategory);
router.put("/categories/:id", authenticatedWriteLimiter, validate(schemas.updateCategory), updateCategory);

// Listing moderation — the reason is recorded and sent to the seller
router.put("/listings/:id/approve", authenticatedWriteLimiter, validate(schemas.approveListing), approveListing);
router.put("/listings/:id/reject", authenticatedWriteLimiter, validate(schemas.moderateListing), rejectListing);
router.put("/listings/:id/pause",  authenticatedWriteLimiter, validate(schemas.moderateListing), pauseListing);
router.put("/listings/:id/remove", authenticatedWriteLimiter, validate(schemas.moderateListing), removeListing);

// Refunds — a record of money returned in Paystack
router.put("/refunds/:id/sent", authenticatedWriteLimiter, validate(schemas.markRefundSent), markRefundSent);

// Agent payouts — a record of money paid outside the app
router.post("/agents/:agentId/payouts", authenticatedWriteLimiter, validate(schemas.recordPayout), recordPayout);

// KYC Management
router.get("/kyc/pending",                    getPendingKYCSubmissions);
router.get("/kyc/reviewed",                   getReviewedKYCSubmissions);
router.get("/kyc/:userId",                    getKYCStatus);
router.put("/kyc/:userId/approve",            authenticatedWriteLimiter, approveKYC);
router.put("/kyc/:userId/reject",             authenticatedWriteLimiter, validate(schemas.rejectKyc), rejectKYC);
router.post("/kyc/:userId/resend-email",      authenticatedWriteLimiter, resendKYCDecisionEmail);

// Dispute mediation
router.get("/disputes",       getDisputes);
router.get("/disputes/:id",   getDisputeById);
router.patch("/disputes/:id", authenticatedWriteLimiter, validate(schemas.mediateDispute), mediateDispute);

export default router;
