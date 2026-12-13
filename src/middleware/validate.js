/**
 * @file validate.js
 * @description Schema-based request validation middleware.
 *
 * OWASP A03 – Injection / A04 – Insecure Design / A08 – Mass Assignment:
 * Provides centralised, schema-driven input validation and sanitisation for
 * request bodies and query parameters. Avoids mass-assignment by only
 * permitting explicitly declared fields through to the controller.
 *
 * Types are checked on the RAW value, never on a coerced copy: an object or
 * array sent where a string is expected (e.g. `{"email": {"$ne": ""}}`) is
 * rejected instead of being stringified to "[object Object]" and passed on.
 *
 * Usage:
 *   import { validate, schemas } from '../middleware/validate.js';
 *   router.post('/login', validate(schemas.login), loginHandler);
 *   router.get('/', validate(schemas.listingQuery, { source: 'query' }), list);
 *
 * Schema field options:
 *   - required   {boolean}  Field must be present and non-empty
 *   - optional   {boolean}  Field may be absent; validated only when present
 *   - type       {string}   'string' | 'email' | 'number' | 'boolean' | 'date' | 'array'
 *                           A rule without a type accepts only a single
 *                           primitive value (no objects or arrays).
 *   - minLength  {number}   Minimum string length (after trimming)
 *   - maxLength  {number}   Maximum string length (after trimming)
 *   - min / max  {number}   Numeric bounds (type 'number')
 *   - integer    {boolean}  Number must be a whole number (type 'number')
 *   - enum       {Array}    Value must be one of these (case-insensitive for
 *                           strings; replaced by the declared spelling)
 *   - pattern    {RegExp}   Value must match this regex
 *   - maxItems   {number}   Maximum array length (type 'array')
 *   - items      {object}   Rule applied to every array element (type 'array')
 */

// ---------------------------------------------------------------------------
// Email regex — RFC 5321-ish; intentionally simple and fast.
// Length is capped at 254 (RFC 5321 path limit) before the regex runs.
// ---------------------------------------------------------------------------
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/i;
const EMAIL_MAX_LENGTH = 254;

// Numeric strings as sent by multipart forms and query strings: "12", "-3.5", ".5"
const NUMERIC_STRING = /^-?(\d+\.?\d*|\.\d+)$/;

const isPlainValue = (value) =>
  value === null || ["string", "number", "boolean"].includes(typeof value);

/**
 * Reads a number from a JSON number or a numeric string.
 * Returns NaN for anything else (arrays, objects, "", "1e400", "12abc").
 *
 * @param {*} value
 * @returns {number}
 */
function toNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
  if (typeof value === "string" && NUMERIC_STRING.test(value.trim())) {
    const n = Number(value.trim());
    return Number.isFinite(n) ? n : NaN;
  }
  return NaN;
}

/**
 * Validates a single field value against its schema rule.
 *
 * @param {string} field      - Field name (for error messages)
 * @param {*}      value      - The raw value from the request
 * @param {object} rule       - Schema rule object (see file header)
 * @returns {string|null}     - Error message string, or null if valid
 */
function validateField(field, value, rule) {
  const isAbsent = value === undefined || value === null || value === "";

  // Optional fields: skip all validation if not provided
  if (rule.optional && isAbsent) return null;

  // Required check
  if (rule.required && isAbsent) {
    return `${field} is required`;
  }

  // If not required and absent, nothing more to check
  if (isAbsent) return null;

  switch (rule.type) {
    case "string":
    case "email": {
      // Strict: must already be a string (blocks object/array injection)
      if (typeof value !== "string") {
        return rule.type === "email"
          ? `${field} must be a valid email address`
          : `${field} must be a string`;
      }
      const trimmed = value.trim();
      if (rule.required && trimmed === "") return `${field} is required`;
      if (rule.type === "email") {
        if (trimmed.length > EMAIL_MAX_LENGTH || !EMAIL_REGEX.test(trimmed)) {
          return `${field} must be a valid email address`;
        }
      }
      if (rule.minLength !== undefined && trimmed.length < rule.minLength)
        return `${field} must be at least ${rule.minLength} characters`;
      if (rule.maxLength !== undefined && trimmed.length > rule.maxLength)
        return `${field} must be at most ${rule.maxLength} characters`;
      if (rule.pattern && !rule.pattern.test(trimmed)) {
        return `${field} has an invalid format`;
      }
      if (rule.enum) {
        const match = rule.enum.find(
          (e) => String(e).toUpperCase() === trimmed.toUpperCase(),
        );
        if (match === undefined) {
          return `${field} must be one of: ${rule.enum.join(", ")}`;
        }
      }
      return null;
    }

    case "number": {
      const n = toNumber(value);
      if (Number.isNaN(n)) return `${field} must be a number`;
      if (rule.integer && !Number.isInteger(n))
        return `${field} must be a whole number`;
      if (rule.min !== undefined && n < rule.min)
        return `${field} must be at least ${rule.min}`;
      if (rule.max !== undefined && n > rule.max)
        return `${field} must be at most ${rule.max}`;
      return null;
    }

    case "boolean": {
      if (typeof value === "boolean") return null;
      if (typeof value === "string" && ["true", "false"].includes(value.trim().toLowerCase())) {
        return null;
      }
      return `${field} must be true or false`;
    }

    case "date": {
      if (typeof value !== "string" || value.length > 40) {
        return `${field} must be a date`;
      }
      if (Number.isNaN(new Date(value).getTime())) return `${field} must be a date`;
      return null;
    }

    case "array": {
      if (!Array.isArray(value)) return `${field} must be a list`;
      if (rule.maxItems !== undefined && value.length > rule.maxItems)
        return `${field} can have at most ${rule.maxItems} items`;
      if (rule.items) {
        for (let i = 0; i < value.length; i += 1) {
          // Each element is required: no empty or missing entries
          const error = validateField(`${field}[${i}]`, value[i], {
            ...rule.items,
            required: true,
            optional: false,
          });
          if (error) return error;
        }
      }
      return null;
    }

    default: {
      // Untyped rule: accept a single primitive only — never a nested
      // object or array, which could smuggle operators into a DB query.
      if (!isPlainValue(value)) return `${field} must be a single value`;
      if (rule.enum) {
        const normalized = typeof value === "string" ? value.toUpperCase() : value;
        const ok = rule.enum.some(
          (e) => (typeof e === "string" ? e.toUpperCase() : e) === normalized,
        );
        if (!ok) return `${field} must be one of: ${rule.enum.join(", ")}`;
      }
      if (rule.pattern && !rule.pattern.test(String(value))) {
        return `${field} has an invalid format`;
      }
      return null;
    }
  }
}

/**
 * Normalises a valid value in place for the controller:
 *  - strings are trimmed; emails are also lowercased
 *  - enum strings take the declared spelling ("active" -> "ACTIVE")
 *  - booleans sent as "true"/"false" (multipart forms) become real booleans
 * Numbers are left as sent: controllers already parse them.
 *
 * @param {*}      value
 * @param {object} rule
 * @returns {*}
 */
function sanitizeValue(value, rule) {
  if (value === undefined || value === null) return value;

  if ((rule.type === "string" || rule.type === "email") && typeof value === "string") {
    const trimmed = value.trim();
    if (rule.type === "email") return trimmed.toLowerCase();
    if (rule.enum) {
      const match = rule.enum.find((e) => String(e).toUpperCase() === trimmed.toUpperCase());
      if (match !== undefined) return match;
    }
    return trimmed;
  }

  if (rule.type === "boolean" && typeof value === "string") {
    return value.trim().toLowerCase() === "true";
  }

  if (rule.type === "array" && Array.isArray(value) && rule.items) {
    return value.map((item) => sanitizeValue(item, rule.items));
  }

  return value;
}

/**
 * Express middleware factory. Validates `req.body` (or `req.query`) against
 * the given schema. Rejects unexpected body fields (anti mass-assignment).
 * Returns 400 with per-field error details on failure.
 *
 * Query strings are validated but not rewritten (Express 5 exposes
 * `req.query` as a read-only getter), and unknown query keys are ignored
 * rather than rejected, because controllers only read the keys they know.
 *
 * @param {object} schema   - Map of fieldName → rule object
 * @param {object} [opts]   - Options
 * @param {boolean} [opts.allowExtra=false] - Allow body fields not in schema (default: reject them)
 * @param {string}  [opts.source='body']    - Where to read from: 'body' | 'query'
 * @returns {Function} Express middleware
 */
export function validate(schema, opts = {}) {
  const { allowExtra = false, source = "body" } = opts;

  return (req, res, next) => {
    const raw = source === "query" ? req.query : req.body;

    // A JSON body must be an object: reject arrays and bare primitives
    if (
      raw !== undefined &&
      raw !== null &&
      (typeof raw !== "object" || Array.isArray(raw))
    ) {
      return res.status(400).json({
        message: "Validation failed",
        errors: ["Request body must be a JSON object"],
      });
    }

    const data = raw || {};
    const errors = [];

    // Validate declared fields. Object.hasOwn: never read inherited
    // properties (e.g. "constructor") as if the client had sent them.
    for (const [field, rule] of Object.entries(schema)) {
      const value = Object.hasOwn(data, field) ? data[field] : undefined;
      const error = validateField(field, value, rule);
      if (error) errors.push(error);
    }

    // Reject unexpected fields (anti mass-assignment, incl. "__proto__")
    if (!allowExtra && source === "body") {
      const unexpected = Object.keys(data).filter((k) => !Object.hasOwn(schema, k));
      if (unexpected.length > 0) {
        errors.push(`Unexpected fields: ${unexpected.join(", ")}`);
      }
    }

    if (errors.length > 0) {
      return res.status(400).json({
        message: "Validation failed",
        errors,
      });
    }

    // Sanitise body fields in place so controllers get clean data
    if (source === "body" && raw) {
      for (const [field, rule] of Object.entries(schema)) {
        if (Object.hasOwn(raw, field)) {
          raw[field] = sanitizeValue(raw[field], rule);
        }
      }
    }

    return next();
  };
}

// ---------------------------------------------------------------------------
// Reusable field rules
// ---------------------------------------------------------------------------

// Database IDs are cuids; 100 is a generous ceiling that blocks oversized input.
const ID = { type: "string", minLength: 1, maxLength: 100 };
// E.164-ish: optional leading +, then digits, spaces, dashes, dots, parens
const PHONE = { type: "string", maxLength: 20, pattern: /^[+]?[\d\s\-().]{7,20}$/ };
const REGION = { type: "string", maxLength: 100 };
// The allowed range is configurable, so the controllers check it (config/commission.js)
const COMMISSION_RATE = { type: "number" };
const LISTING_UNITS = ["KG", "BAG", "CRATE", "PIECE", "LITRE", "BUNDLE"];
const LISTING_TYPES = ["SELL", "BARTER", "BOTH"];
const LISTING_STATUSES = ["DRAFT", "ACTIVE", "PAUSED", "SOLD", "EXPIRED"];
const ORDER_STATUSES = ["PENDING", "CONFIRMED", "DISPATCHED", "DELIVERED", "CANCELLED"];
const USER_ROLES = ["BUYER", "FARMER", "AGENT", "ADMIN"];
const PRICE = { type: "number", min: 0, max: 100_000_000 };
const QUANTITY = { type: "number", min: 0, max: 100_000_000 };

// ---------------------------------------------------------------------------
// Reusable schemas
// ---------------------------------------------------------------------------

export const schemas = {
  /**
   * POST /api/auth/register
   */
  register: {
    fullName: {
      required: true,
      type: "string",
      minLength: 2,
      maxLength: 100,
    },
    email: {
      required: true,
      type: "email",
    },
    password: {
      required: true,
      type: "string",
      minLength: 8,
      maxLength: 128,
    },
    role: {
      required: true,
      type: "string",
      enum: ["BUYER", "FARMER", "AGENT"],
    },
    // FARMER / AGENT optional fields — further validated in controller.
    // KYC documents arrive as files (req.files), not body fields.
    nationalIdNumber:          { optional: true, type: "string", maxLength: 50 },
    farmRegistrationNumber:    { optional: true, type: "string", maxLength: 50 },
    businessCertificateNumber: { optional: true, type: "string", maxLength: 50 },
    region:                    { optional: true, ...REGION },
    phoneNumber:               { optional: true, ...PHONE },
    assignedRegion:            { optional: true, ...REGION },
    commissionRate:            { optional: true, ...COMMISSION_RATE },
    bio:                       { optional: true, type: "string", maxLength: 1000 },
  },

  /**
   * POST /api/auth/login
   */
  login: {
    email:      { required: true, type: "email" },
    password:   { required: true, type: "string", minLength: 1, maxLength: 128 },
    rememberMe: { optional: true, type: "boolean" },
  },

  /**
   * POST /api/auth/forgot-password
   */
  forgotPassword: {
    email: { required: true, type: "email" },
  },

  /**
   * POST /api/auth/reset-password
   */
  resetPassword: {
    token:    { required: true, type: "string", minLength: 1, maxLength: 256 },
    password: { required: true, type: "string", minLength: 8, maxLength: 128 },
  },

  /**
   * POST /api/auth/verify-email
   */
  verifyEmail: {
    token: { required: true, type: "string", minLength: 1, maxLength: 256 },
  },

  /**
   * POST /api/auth/resend-verification
   */
  resendVerification: {
    email: { required: true, type: "email" },
  },

  /**
   * PUT /api/auth/edit-profile
   */
  editProfile: {
    fullName:    { optional: true, type: "string", minLength: 2, maxLength: 100 },
    phoneNumber: { optional: true, ...PHONE },
    region:      { optional: true, ...REGION },
    bio:    { optional: true, type: "string", maxLength: 1000 },
  },

  /**
   * POST /api/auth/request-email-change
   */
  requestEmailChange: {
    newEmail: { required: true, type: "email" },
    password: { required: true, type: "string", minLength: 1, maxLength: 128 },
  },

  /**
   * POST /api/auth/confirm-email-change
   */
  confirmEmailChange: {
    token: { required: true, type: "string", minLength: 1, maxLength: 256 },
    // newEmail is no longer used by the server (it reads pendingEmail from DB)
    // but kept as optional so existing clients don't break during the rollout.
    newEmail: { optional: true, type: "email" },
  },

  /**
   * POST /api/orders
   */
  createOrder: {
    paymentMethod:   {
      required: true,
      type: "string",
      // Values match Checkout.jsx PAYMENT_METHODS
      enum: ["CASH_ON_DELIVERY", "PAY_ONLINE"],
    },
    deliveryAddress: { optional: true, type: "string", maxLength: 300 },
    notes:           { optional: true, type: "string", maxLength: 500 },
    // Cart item ids to order. Absent means the whole cart.
    cartItemIds:     { optional: true, type: "array", maxItems: 200, items: ID },
  },

  /**
   * POST /api/conversations/:id/messages
   */
  sendMessage: {
    content: {
      required: true,
      type: "string",
      minLength: 1,
      maxLength: 2000,
    },
  },

  /**
   * POST /api/reviews
   */
  createReview: {
    orderId: { required: true, type: "string", maxLength: 100 },
    rating:  { required: true, type: "number", integer: true, min: 1, max: 5 },
    type:    {
      optional: true,
      type: "string",
      enum: ["BUYER", "SELLER", "AGENT"],
    },
    comment: { optional: true, type: "string", maxLength: 1000 },
  },

  /**
   * POST /api/conversations
   */
  createConversation: {
    otherUserId: { required: true, type: "string", maxLength: 100 },
    listingId:   { optional: true, type: "string", maxLength: 100 },
  },

  /**
   * POST /api/auth/google/exchange
   */
  exchangeGoogleCode: {
    code: { required: true, type: "string", minLength: 1, maxLength: 1024 },
  },

  /**
   * PUT /api/auth/change-password
   * currentPassword is opaque (no length floor beyond "non-empty").
   * newPassword enforces the same policy as registration (8+ chars).
   * Digit requirement is enforced by the controller for a clearer error message.
   */
  changePassword: {
    currentPassword: { required: true, type: "string", minLength: 1, maxLength: 128 },
    newPassword:     { required: true, type: "string", minLength: 8, maxLength: 128 },
  },

  /**
   * POST /api/barter
   * offeredListingId OR offeredDescription must be present — the controller
   * enforces the "at least one of" rule; both are optional here so the schema
   * passes and the controller provides a descriptive error.
   */
  createBarterRequest: {
    targetListingId:    { required: true, type: "string", minLength: 1,  maxLength: 100 },
    offeredListingId:   { optional: true, type: "string",                maxLength: 100 },
    offeredDescription: { optional: true, type: "string",                maxLength: 500 },
    // Must be > 0: the controller enforces the strict positive check.
    offeredQuantity:    { optional: true, ...QUANTITY },
    requestedQuantity:  { required: true, ...QUANTITY },
    message:            { optional: true, type: "string",                maxLength: 1000 },
  },

  /**
   * PUT /api/barter/:id
   */
  updateBarterStatus: {
    status: {
      required: true,
      type: "string",
      enum: ["ACCEPTED", "REJECTED", "CANCELLED"],
    },
  },

  /**
   * POST /api/negotiations
   * offeredPrice / quantity must be numbers; the controller also enforces > 0.
   */
  makeOffer: {
    listingId:      { required: true, type: "string", minLength: 1, maxLength: 100 },
    offeredPrice:   { required: true, ...PRICE },
    quantity:       { optional: true, ...QUANTITY },
    note:           { optional: true, type: "string", maxLength: 1000 },
    conversationId: { optional: true, type: "string", maxLength: 100 },
  },

  /**
   * PATCH /api/negotiations/:offerId
   */
  respondToOffer: {
    status: {
      required: true,
      type: "string",
      enum: ["ACCEPTED", "REJECTED", "COUNTERED", "WITHDRAWN"],
    },
    note: { optional: true, type: "string", maxLength: 1000 },
  },

  /**
   * POST /api/disputes
   * evidenceUrls: up to 10 strings of at most 500 characters; the controller
   * also checks that each is an http(s) URL.
   */
  createDispute: {
    orderId:      { required: true, type: "string", minLength: 1, maxLength: 100 },
    reason:       { required: true, type: "string", minLength: 1, maxLength: 500 },
    details:      { optional: true, type: "string",               maxLength: 2000 },
    evidenceUrls: {
      optional: true,
      type: "array",
      maxItems: 10,
      items: { type: "string", maxLength: 500 },
    },
  },

  /**
   * POST /api/cart/items
   * quantity: positive number enforced by min: 0.001 (supports fractional kg etc.)
   */
  addToCart: {
    listingId: { required: true, type: "string", minLength: 1, maxLength: 100 },
    quantity:  { required: true, type: "number", min: 0.01 },
  },

  /**
   * PUT /api/cart/items/:listingId
   */
  setCartItemQuantity: {
    quantity: { required: true, type: "number", min: 0.01 },
  },

  /**
   * PUT /api/agents/commission-rate — the controller checks the allowed range
   */
  updateCommissionRate: {
    commissionRate: { required: true, type: "number" },
  },

  /**
   * POST /api/admin/agents/:agentId/payouts
   */
  recordPayout: {
    amount:    { required: true, type: "number", min: 0.01 },
    reference: { optional: true, type: "string", maxLength: 100 },
  },

  /**
   * PUT /api/admin/refunds/:id/sent — the reference Paystack gave the refund
   */
  markRefundSent: {
    reference: { required: true, type: "string", minLength: 1, maxLength: 100 },
  },

  /**
   * PUT /api/admin/listings/:id/reject, /pause and /remove
   */
  moderateListing: {
    reason: { required: true, type: "string", minLength: 1, maxLength: 500 },
  },

  /**
   * PUT /api/admin/listings/:id/approve — updatedAt is the listing as the admin saw it
   */
  approveListing: {
    updatedAt: { required: true, type: "date" },
  },

  // -------------------------------------------------------------------------
  // Listings
  // -------------------------------------------------------------------------

  /**
   * POST /api/listings
   * Drafts may omit price, quantity, unit and location; the controller
   * enforces which fields are required for a published listing.
   */
  createListing: {
    title:             { required: true, type: "string", minLength: 1, maxLength: 200 },
    description:       { optional: true, type: "string", maxLength: 5000 },
    pricePerUnit:      { optional: true, ...PRICE },
    quantity:          { optional: true, ...QUANTITY },
    // Sent by the web app alongside quantity; the server derives it.
    quantityAvailable: { optional: true, ...QUANTITY },
    unit:              { optional: true, type: "string", enum: LISTING_UNITS },
    location:          { optional: true, type: "string", maxLength: 200 },
    categoryId:        { required: true, ...ID },
    listingType:       { optional: true, type: "string", enum: LISTING_TYPES },
    harvestDate:       { optional: true, type: "date" },
    minimumOrderQty:   { optional: true, ...QUANTITY },
    negotiable:        { optional: true, type: "boolean" },
    isDraft:           { optional: true, type: "boolean" },
    status:            { optional: true, type: "string", enum: LISTING_STATUSES },
  },

  /**
   * PUT /api/listings/:id
   */
  updateListing: {
    title:             { optional: true, type: "string", minLength: 1, maxLength: 200 },
    description:       { optional: true, type: "string", maxLength: 5000 },
    pricePerUnit:      { optional: true, ...PRICE },
    quantity:          { optional: true, ...QUANTITY },
    quantityAvailable: { optional: true, ...QUANTITY },
    unit:              { optional: true, type: "string", enum: LISTING_UNITS },
    location:          { optional: true, type: "string", maxLength: 200 },
    categoryId:        { optional: true, ...ID },
    listingType:       { optional: true, type: "string", enum: LISTING_TYPES },
    status:            { optional: true, type: "string", enum: LISTING_STATUSES },
    harvestDate:       { optional: true, type: "date" },
    minimumOrderQty:   { optional: true, ...QUANTITY },
    negotiable:        { optional: true, type: "boolean" },
    isDraft:           { optional: true, type: "boolean" },
    publish:           { optional: true, type: "boolean" },
  },

  /**
   * GET /api/listings (query string, public)
   * Types and lengths only: values the controller does not recognise are
   * already ignored there, so they are not rejected here.
   */
  listingQuery: {
    category:    { optional: true, type: "string", maxLength: 100 },
    listingType: { optional: true, type: "string", maxLength: 20 },
    location:    { optional: true, type: "string", maxLength: 200 },
    minPrice:    { optional: true, ...PRICE },
    maxPrice:    { optional: true, ...PRICE },
    search:      { optional: true, type: "string", maxLength: 200 },
    status:      { optional: true, type: "string", maxLength: 20 },
    ownerId:     { optional: true, ...ID },
    mine:        { optional: true, type: "string", maxLength: 10 },
    sort:        { optional: true, type: "string", maxLength: 20 },
    page:        { optional: true, type: "number", integer: true, min: 1, max: 100_000 },
    limit:       { optional: true, type: "number", integer: true, min: 1, max: 200 },
  },

  // -------------------------------------------------------------------------
  // Orders & payments
  // -------------------------------------------------------------------------

  /**
   * PUT /api/orders/:id/status
   * Which transitions a buyer or seller may make is checked in the controller.
   */
  updateOrderStatus: {
    status: { required: true, type: "string", enum: ORDER_STATUSES },
  },

  /**
   * POST /api/payments/initialize
   */
  initializePayment: {
    orderId: { required: true, ...ID },
  },

  // -------------------------------------------------------------------------
  // Role setup & agents
  // -------------------------------------------------------------------------

  /**
   * POST /api/auth/complete-role-setup
   * Farmers send multipart (phoneNumber, region + KYC files); agents send
   * JSON (phoneNumber, assignedRegion, commissionRate, bio).
   */
  completeRoleSetup: {
    phoneNumber:    { optional: true, ...PHONE },
    region:         { optional: true, ...REGION },
    assignedRegion: { optional: true, ...REGION },
    commissionRate: { optional: true, ...COMMISSION_RATE },
    bio:            { optional: true, type: "string", maxLength: 1000 },
  },

  /**
   * POST /api/agents/register
   */
  registerAsAgent: {
    assignedRegion: { required: true, ...REGION },
    commissionRate: { required: true, ...COMMISSION_RATE },
    bio:            { optional: true, type: "string", maxLength: 1000 },
  },

  /**
   * POST /api/agents/register-farmer (multipart; KYC documents are files)
   */
  registerFarmerAsAgent: {
    fullName:    { required: true, type: "string", minLength: 2, maxLength: 100 },
    email:       { required: true, type: "email" },
    password:    { required: true, type: "string", minLength: 8, maxLength: 128 },
    phoneNumber: { optional: true, ...PHONE },
    region:      { optional: true, ...REGION },
  },

  /**
   * PUT /api/agents/requests/:requestId
   */
  handleAgentRequest: {
    status: { required: true, type: "string", enum: ["ACCEPTED", "REJECTED"] },
  },

  /**
   * PUT /api/agents/orders/:orderId/assign
   */
  assignAgentToOrder: {
    agentId: { required: true, ...ID },
  },

  // -------------------------------------------------------------------------
  // Admin
  // -------------------------------------------------------------------------

  /**
   * PUT /api/admin/users/:id
   * Values go straight into a Prisma update, so the types must be exact:
   * booleans for the flags and a known role.
   */
  adminUpdateUser: {
    role:       { optional: true, type: "string", enum: USER_ROLES },
    isActive:   { optional: true, type: "boolean" },
    isVerified: { optional: true, type: "boolean" },
  },

  /**
   * POST /api/admin/categories
   */
  createCategory: {
    name:        { required: true, type: "string", minLength: 1, maxLength: 100 },
    description: { optional: true, type: "string", maxLength: 500 },
    iconUrl:     { optional: true, type: "string", maxLength: 500 },
    parentId:    { optional: true, ...ID },
  },

  /**
   * PUT /api/admin/categories/:id
   * parentId is sent by the web app's edit form; declared so it is accepted.
   */
  updateCategory: {
    name:        { optional: true, type: "string", minLength: 1, maxLength: 100 },
    description: { optional: true, type: "string", maxLength: 500 },
    iconUrl:     { optional: true, type: "string", maxLength: 500 },
    parentId:    { optional: true, ...ID },
    isActive:    { optional: true, type: "boolean" },
  },

  /**
   * PUT /api/admin/kyc/:userId/reject
   */
  rejectKyc: {
    reason: { optional: true, type: "string", maxLength: 1000 },
  },

  /**
   * PATCH /api/admin/disputes/:id
   */
  mediateDispute: {
    status:         { required: true, type: "string", enum: ["UNDER_REVIEW", "RESOLVED", "REJECTED"] },
    resolutionNote: { optional: true, type: "string", maxLength: 2000 },
    mediationNote:  { optional: true, type: "string", maxLength: 2000 },
  },
};
