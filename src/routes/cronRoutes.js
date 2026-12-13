/**
 * @file cronRoutes.js
 * @description Scheduled work, called once a day by a Vercel Schedule (see vercel.json).
 *
 * Security: Vercel sends `Authorization: Bearer <CRON_SECRET>`. Without that
 * secret nobody can start the jobs, and an unset secret refuses everyone.
 */
import crypto from "crypto";
import { Router } from "express";
import { runJobs } from "../jobs.js";

const digest = (value) => crypto.createHash("sha256").update(value).digest();

const requireCronSecret = (req, res, next) => {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    console.error("CRON_SECRET is not set, so the daily jobs can't run");
    return res.status(503).json({ message: "Scheduled jobs are not set up" });
  }

  // Equal-length digests allow a constant-time comparison
  const provided = digest(req.headers.authorization ?? "");
  if (!crypto.timingSafeEqual(provided, digest(`Bearer ${secret}`))) {
    return res.status(401).json({ message: "Unauthorized" });
  }
  return next();
};

const router = Router();

router.get("/daily", requireCronSecret, async (_req, res) => {
  const succeeded = await runJobs();
  return res
    .status(succeeded ? 200 : 500)
    .json({ message: succeeded ? "Jobs finished" : "Some jobs failed" });
});

export default router;
