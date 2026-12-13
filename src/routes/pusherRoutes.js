import express from "express";
import { authenticate } from "../middleware/authenticate.js";
import { authorizePusherChannel, handlePusherWebhook } from "../controllers/pusherController.js";

const router = express.Router();

// Webhook must use express.raw to properly validate the signature
router.post(
  "/webhook",
  express.raw({ type: "application/json" }),
  handlePusherWebhook
);

// This router is mounted before the app's own body parsers, so it brings its own.
// pusher-js sends a form by default.
router.post(
  "/auth",
  authenticate,
  express.urlencoded({ extended: false, limit: "1kb" }),
  express.json({ limit: "1kb" }),
  authorizePusherChannel,
);

export default router;
