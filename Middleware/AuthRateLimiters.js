"use strict";

// CWE-770 (and CWE-307/CWE-799): reusable rate limiters for the
// unauthenticated authentication surface.
//
// These limiters are deliberately kept in one module:
//
//   * every sensitive auth route must be mounted with one, and
//   * the per-identity buckets key on a SHA-256 hash of the normalized phone
//     number/email, so raw PII never appears in limiter keys, headers or logs.
//
// IP keying uses express-rate-limit's `ipKeyGenerator`, which handles IPv6
// subnets correctly. `app.set("trust proxy", 1)` in Config/Express.config.js
// makes `req.ip` the client address behind the reverse proxy.
//
// Notes on ordering:
//   * limiters run BEFORE the Joi validator on purpose. A malformed request is
//     still an attempt; if validation ran first, an attacker could bypass the
//     IP throttle by sending shapes that fail validation.
//   * The authoritative OTP protections remain the atomic per-account lockout
//     (Services/User/auth/otp.service.js) and the shared per-identity issuance
//     throttle (Middleware/OtpIssuanceLimiter.js). These IP buckets are
//     defence-in-depth.

const crypto = require("crypto");
const rateLimit = require("express-rate-limit");
const { ipKeyGenerator } = rateLimit;
const Config = require("../Utils/Config");
const { HTTP_STATUS, TIME } = require("../Utils/Constants");
const { phoneNumberVariants } = require("../Utils/PhoneNumber");

const IDENTITY_HASH_LENGTH = 32;

/** Hash an identity before it is used as a limiter key. */
const hashIdentity = (value) =>
  crypto
    .createHash("sha256")
    .update(String(value || "").trim().toLowerCase())
    .digest("hex")
    .slice(0, IDENTITY_HASH_LENGTH);

/**
 * Extract the account identity from a request body and hash it.
 *
 * Phone numbers have several natural spellings (+251…, 251…, 0…), so collapse
 * them to the canonical form first. Missing identities share the "unknown"
 * bucket rather than skipping throttling entirely.
 */
const verificationIdentityKey = (req) => {
  const body = req.body || {};
  const identity = body.phoneNumber
    ? phoneNumberVariants(body.phoneNumber)[0] || body.phoneNumber
    : body.email || "unknown";
  return hashIdentity(identity);
};

const ipIdentityKey = (req) =>
  `${ipKeyGenerator(req.ip || "unknown")}:${verificationIdentityKey(req)}`;

const throttledHandler = (message) => (req, res) => {
  res
    .status(HTTP_STATUS.TOO_MANY_REQUESTS)
    .json({ status: "error", error: message });
};

/**
 * Per-IP limiter factory.
 *
 * @param {object} options
 * @param {number} options.max       Attempts allowed per window.
 * @param {string} options.message   Safe client-facing message.
 * @param {number} [options.windowMs]
 */
const createIpLimiter = ({ max, message, windowMs = TIME.FIFTEEN_MINUTES_MS }) =>
  rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    handler: throttledHandler(message),
  });

/**
 * Per-IP + per-identity limiter factory.
 *
 * One identity (phone/email) from one IP gets `max` attempts per window, and a
 * different identity from the same IP gets its own bucket.
 *
 * @param {object} options
 * @param {number} options.max       Attempts allowed per identity+IP window.
 * @param {string} options.message   Safe client-facing message.
 * @param {number} [options.windowMs]
 */
const createIdentityIpLimiter = ({
  max,
  message,
  windowMs = TIME.FIFTEEN_MINUTES_MS,
}) =>
  rateLimit({
    windowMs,
    max,
    keyGenerator: ipIdentityKey,
    standardHeaders: true,
    legacyHeaders: false,
    handler: throttledHandler(message),
  });

// ---------------------------------------------------------------------------
// Production instances (config-driven per route family)
// ---------------------------------------------------------------------------

const loginIpLimiter = createIpLimiter({
  max: Config.AUTH.LOGIN_RATE_MAX_ATTEMPTS,
  message: "Too many login attempts, please try again later",
});

const otpVerifyIdentityLimiter = createIdentityIpLimiter({
  max: Config.AUTH.OTP_VERIFY_RATE_MAX_ATTEMPTS,
  message: "Too many OTP verification attempts, please try again later",
});

const otpVerifyIpLimiter = createIpLimiter({
  max: Config.AUTH.OTP_VERIFY_IP_RATE_MAX_ATTEMPTS,
  message:
    "Too many OTP verification attempts from this IP, please try again later",
});

// Registration issues a phone OTP and an email verification token, so it is a
// direct SMS/email flood target. Keep it tighter than the generic /api/user
// bucket and independent of it.
const registrationIpLimiter = createIpLimiter({
  max: Config.AUTH.REGISTRATION_RATE_MAX_ATTEMPTS,
  message: "Too many registration attempts from this IP, please try again later",
});

// Verification links/emails do not issue OTPs, but they are unauthenticated
// and can be hammered. A generous per-IP cap prevents scripted abuse without
// affecting shared corporate NATs.
const verificationIpLimiter = createIpLimiter({
  max: Config.AUTH.VERIFICATION_RATE_MAX_ATTEMPTS,
  message:
    "Too many verification requests from this IP, please try again later",
});

module.exports = {
  hashIdentity,
  verificationIdentityKey,
  ipIdentityKey,
  createIpLimiter,
  createIdentityIpLimiter,
  loginIpLimiter,
  otpVerifyIdentityLimiter,
  otpVerifyIpLimiter,
  registrationIpLimiter,
  verificationIpLimiter,
};
