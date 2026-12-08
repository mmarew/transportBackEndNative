"use strict";

/**
 * SignedUploadUrl.js
 * ==================
 * Uploaded files (compliance PDFs, driver licences, signatures, proof photos)
 * live on the API host under /uploads/<filename>. Serving that directory with
 * `express.static` made every file world-readable to anyone who knew or guessed
 * the URL (CWE-306 / INSA finding). This module adds a capability signature so
 * the API can hand out short-lived, tamper-proof links.
 *
 * Design:
 *  - The signature is an HMAC-SHA256 over the normalised file path and the
 *    expiry timestamp, keyed with the application SECRET_KEY.
 *  - Links expire (default 24h, configurable via UPLOAD_URL_TTL_SECONDS, capped
 *    at 7 days) so a leaked URL stops working on its own.
 *  - The verifier also accepts a valid authenticated session (see
 *    Middleware/VerifyUploadAccess.js) for clients that load legacy raw
 *    /uploads/... paths directly; anonymous requests never pass.
 *
 * Stored values in the database remain the unsigned relative path
 * ("/uploads/foo.pdf"). Signing happens only when building a response, so a URL
 * is always fresh and no migration is needed.
 */

const crypto = require("crypto");
const path = require("path");
const Config = require("./Config");
const logger = require("./logger");

const UPLOAD_PATH_PREFIX = "/uploads/";
const MILLISECONDS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;
const DAYS_PER_WEEK = 7;
const DEFAULT_TTL_SECONDS =
  HOURS_PER_DAY * MINUTES_PER_HOUR * SECONDS_PER_MINUTE; // 24 hours
const MAX_TTL_SECONDS = DAYS_PER_WEEK * DEFAULT_TTL_SECONDS; // 7 days

const getTtlSeconds = () => {
  const configured = Number(Config.UPLOAD_URL_TTL_SECONDS);
  if (!Number.isFinite(configured) || configured <= 0) {
    return DEFAULT_TTL_SECONDS;
  }
  return Math.min(Math.floor(configured), MAX_TTL_SECONDS);
};

/**
 * Normalises any of these inputs to a safe path relative to the uploads root:
 *   "/uploads/foo.pdf", "foo.pdf", "https://host/uploads/foo.pdf?x=1"
 *
 * Returns null for anything that could escape the uploads directory.
 */
const normalizeUploadRelativePath = (input) => {
  if (typeof input !== "string" || input.length === 0) {
    return null;
  }

  let value = input;
  const uploadsIndex = value.indexOf(UPLOAD_PATH_PREFIX);
  if (uploadsIndex !== -1) {
    value = value.slice(uploadsIndex + UPLOAD_PATH_PREFIX.length);
  }
  value = value.split(/[?#]/)[0].replace(/^\/+/, "");

  if (!value || value.includes("\0")) {
    return null;
  }

  const normalized = path.posix.normalize(value);
  if (
    !normalized ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.includes("/../") ||
    path.posix.isAbsolute(normalized)
  ) {
    return null;
  }
  return normalized;
};

const getSecret = () => {
  const secret = Config.SECRET_KEY || process.env.SECRET_KEY;
  return typeof secret === "string" && secret.length > 0 ? secret : null;
};

const computeSignature = (relativePath, expiresAt, secret) =>
  crypto
    .createHmac("sha256", secret)
    .update(`${relativePath}\n${expiresAt}`)
    .digest();

/**
 * Adds `exp` + `sig` query parameters to an absolute /uploads/ URL.
 *
 * @param {string} absoluteUrl - e.g. "https://api.example.com/uploads/a.pdf"
 * @returns {string|null} signed URL, or null when the path is unsafe/unusable
 */
const signUploadUrl = (absoluteUrl) => {
  if (typeof absoluteUrl !== "string" || !absoluteUrl.includes(UPLOAD_PATH_PREFIX)) {
    return absoluteUrl;
  }

  const relativePath = normalizeUploadRelativePath(absoluteUrl);
  if (!relativePath) {
    return null;
  }

  const secret = getSecret();
  if (!secret) {
    // Fail closed: without a key we cannot mint a verifiable link. Returning
    // the unsigned URL would silently reintroduce the anonymous-access bug.
    logger.error("Cannot sign upload URL: SECRET_KEY is not configured");
    return null;
  }

  const expiresAt =
    Math.floor(Date.now() / MILLISECONDS_PER_SECOND) + getTtlSeconds();
  const signature = computeSignature(relativePath, expiresAt, secret).toString(
    "hex",
  );

  const baseUrl = absoluteUrl.split(/[?#]/)[0];
  return `${baseUrl}?exp=${expiresAt}&sig=${signature}`;
};

/**
 * Verifies a signature supplied on a GET /uploads/<path> request.
 *
 * @param {object} params
 * @param {string} params.relativePath - path relative to the uploads root
 * @param {string|undefined} params.exp - expiry (unix seconds)
 * @param {string|undefined} params.sig - hex HMAC
 * @returns {boolean}
 */
const verifyUploadSignature = ({ relativePath, exp, sig } = {}) => {
  if (typeof exp !== "string" || typeof sig !== "string") {
    return false;
  }
  if (!/^[0-9]{1,15}$/.test(exp) || !/^[a-f0-9]{64}$/i.test(sig)) {
    return false;
  }

  const normalized = normalizeUploadRelativePath(relativePath);
  if (!normalized) {
    return false;
  }

  const expiresAt = Number(exp);
  const nowSeconds = Math.floor(Date.now() / MILLISECONDS_PER_SECOND);
  if (!Number.isSafeInteger(expiresAt) || expiresAt < nowSeconds) {
    return false;
  }

  const secret = getSecret();
  if (!secret) {
    return false;
  }

  const expected = computeSignature(normalized, expiresAt, secret);
  const provided = Buffer.from(sig, "hex");
  if (provided.length !== expected.length) {
    return false;
  }
  return crypto.timingSafeEqual(provided, expected);
};

module.exports = {
  UPLOAD_PATH_PREFIX,
  normalizeUploadRelativePath,
  signUploadUrl,
  verifyUploadSignature,
  getTtlSeconds,
};
