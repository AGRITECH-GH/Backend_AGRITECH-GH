/**
 * @file rateLimiter.js
 * @description Centralised rate-limiting middleware.
 *
 * OWASP A04 – Insecure Design / A07 – Identification & Authentication Failures:
 * All public and authenticated endpoints are rate-limited to prevent brute-force
 * attacks, credential stuffing, email flooding, and DoS.
 *
 * Key design decisions:
 * - IP-based limiting for unauthenticated requests (standard)
 * - User-based limiting for authenticated requests: the bucket is keyed on the
 *   user ID alone, so one account cannot get fresh allowances by rotating IP
 *   addresses, and users who share one public IP (mobile carrier NAT, offices)
 *   do not use up each other's allowance
 * - Separate, tighter limits for sensitive auth actions (password reset, etc.)
 * - Graceful 429 responses: always JSON with `retryAfter` (seconds until the
 *   window resets), plus `Retry-After` and `RateLimit-*` headers
 * - OAuth flow paths (Google redirect chain) and server-to-server webhooks are
 *   exempted from the general limiter; webhooks have their own limiter
 */

import jwt from "jsonwebtoken";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * IP component of a key. ipKeyGenerator() takes the IP string (not the
 * request) and groups IPv6 addresses by /56 subnet, so a client cannot
 * dodge the limit by cycling through the addresses of its own IPv6 block.
 *
 * @param {import('express').Request} req
 * @returns {string}
 */
const ipKey = (req) => `ip:${ipKeyGenerator(req.ip || req.socket?.remoteAddress || "unknown")}`;

/**
 * Key generator for routes that run after `authenticate`.
 * Signed-in callers are limited per user (whatever IP they use); anyone
 * else falls back to their IP.
 *
 * @param {import('express').Request} req
 * @returns {string}
 */
export const authenticatedKey = (req) => {
  const userId = req.user?.id;
  return userId ? `user:${userId}` : ipKey(req);
};

/**
 * Key generator for limiters that run BEFORE `authenticate` (the global
 * limiter). Verifies the bearer token itself so that a forged or expired
 * token cannot pick its own bucket: only a valid signature gives a user key,
 * everything else is limited by IP.
 *
 * @param {import('express').Request} req
 * @returns {string}
 */
export const userOrIpKey = (req) => {
  const header = req.headers?.authorization;
  if (typeof header === "string" && header.startsWith("Bearer ") && process.env.JWT_ACCESS_SECRET) {
    try {
      const decoded = jwt.verify(header.slice(7), process.env.JWT_ACCESS_SECRET);
      if (decoded?.id) return `user:${decoded.id}`;
    } catch {
      // Invalid or expired token: fall through to the IP key.
    }
  }
  return ipKey(req);
};

/**
 * Standard 429 JSON handler.
 * `retryAfter` is the number of seconds until this client's window resets
 * (not the full window length), so clients can back off for exactly as long
 * as needed. The same value goes in the `Retry-After` header (RFC 9110).
 *
 * @param {import('express').Request}  req
 * @param {import('express').Response} res
 * @param {Function}                   _next
 * @param {object}                     options  - rateLimit options
 */
export const handle429 = (req, res, _next, options) => {
  const resetTime = req.rateLimit?.resetTime;
  const secondsLeft =
    resetTime instanceof Date
      ? Math.ceil((resetTime.getTime() - Date.now()) / 1000)
      : Math.ceil(options.windowMs / 1000);
  const retryAfter = Math.max(1, secondsLeft);

  res.setHeader("Retry-After", String(retryAfter));
  res.status(429).json({
    message: options.message?.message ?? "Too many requests, please try again later",
    retryAfter,
  });
};

// ---------------------------------------------------------------------------
// OAuth paths — exempt from generalLimiter to prevent false-positives during
// the multi-redirect Google OAuth dance.
// ---------------------------------------------------------------------------
const OAUTH_FLOW_PATHS = new Set([
  "/api/auth/google",
  "/api/auth/google/callback",
]);

// Server-to-server webhooks. Paystack calls from a handful of shared IPs, so
// counting it against the per-IP general limit would make it 429 under load
// and drop payment confirmations. These routes use webhookLimiter instead.
const WEBHOOK_PATHS = new Set(["/api/payments/webhook"]);

// ---------------------------------------------------------------------------
// Limiters
// ---------------------------------------------------------------------------

/**
 * General limiter — applied globally to all API routes.
 * 100 requests per 15 minutes per signed-in user, or per IP for anonymous
 * callers (see userOrIpKey).
 * OAuth redirect paths and webhooks are skipped (see OAUTH_FLOW_PATHS,
 * WEBHOOK_PATHS).
 */
export const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100,
  message: { message: "Too many requests, please try again later" },
  standardHeaders: true,  // sets RateLimit-* headers (RFC 6585)
  legacyHeaders: false,
  keyGenerator: userOrIpKey,
  handler: handle429,
  skip: (req) => OAUTH_FLOW_PATHS.has(req.path) || WEBHOOK_PATHS.has(req.path),
});

/**
 * Auth limiter — login and register endpoints.
 * 10 requests per 15 minutes per IP.
 * Prevents credential stuffing and registration flooding.
 */
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10,
  message: { message: "Too many attempts, please try again after 15 minutes" },
  standardHeaders: true,
  legacyHeaders: false,
  handler: handle429,
});

/**
 * Sensitive auth limiter — forgot-password, reset-password,
 * resend-verification, verify-email endpoints.
 * Tighter: 5 requests per 15 minutes per IP.
 * Prevents token brute-force and email flooding.
 */
export const sensitiveAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5,
  message: {
    message: "Too many attempts on a sensitive action, please try again after 15 minutes",
  },
  standardHeaders: true,
  legacyHeaders: false,
  handler: handle429,
});

/**
 * Payment limiter — payment initialisation endpoint.
 * 10 requests per hour per IP.
 * Prevents abuse of payment gateway (Paystack charges per attempt).
 */
export const paymentLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 10,
  message: { message: "Too many payment attempts, please try again later" },
  standardHeaders: true,
  legacyHeaders: false,
  handler: handle429,
});

/**
 * Public read limiter — unauthenticated GET endpoints (listings, user profiles).
 * 60 requests per minute per IP.
 * Prevents scraping and lightweight DoS on expensive DB queries.
 */
export const publicReadLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 60,
  message: { message: "Too many requests, please slow down" },
  standardHeaders: true,
  legacyHeaders: false,
  handler: handle429,
});

/**
 * OAuth exchange limiter — the code-exchange step after Google callback.
 * 30 requests per 15 minutes per IP.
 * One-time-use codes; 30 is generous for normal usage but blocks scanners.
 */
export const oauthExchangeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 30,
  message: {
    message: "Too many Google sign-in attempts, please try again shortly",
  },
  standardHeaders: true,
  legacyHeaders: false,
  handler: handle429,
});

/**
 * Webhook limiter — server-to-server webhook endpoints (Pusher, Paystack).
 * These are exempt from the global limiter (Pusher is mounted before it;
 * Paystack is skipped by path), so they need their own ceiling.
 * 120 requests per minute per IP — generous for legitimate webhook bursts,
 * blocks brute-force attempts against the HMAC signature.
 */
export const webhookLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 120,
  message: { message: "Too many requests" },
  standardHeaders: true,
  legacyHeaders: false,
  handler: handle429,
});

/**
 * Authenticated action limiter — write operations on authenticated routes.
 * 60 requests per 15 minutes, keyed on the user ID (IP for anonymous callers).
 * Applied to mutating endpoints (orders, messages, reviews, etc.).
 */
export const authenticatedWriteLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 60,
  keyGenerator: authenticatedKey,
  message: { message: "Too many requests, please try again later" },
  standardHeaders: true,
  legacyHeaders: false,
  handler: handle429,
});
