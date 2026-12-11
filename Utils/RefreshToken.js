"use strict";

/**
 * Refresh-token helpers (CWE-613).
 *
 * A refresh token is `<sessionUniqueId>.<32 random bytes hex>`. The random part
 * is the secret; the prefix lets the API find the session row with one lookup.
 * Only a SHA-256 hash of the whole token is stored, so a database leak does not
 * hand out usable tokens. Every successful refresh rotates the token: the old
 * value stops working immediately.
 */

const crypto = require("crypto");

const SECRET_BYTES = 32;
const SECRET_HEX_LENGTH = SECRET_BYTES * 2;
const SEPARATOR = ".";
const SESSION_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const generateRefreshToken = (sessionUniqueId) =>
  `${sessionUniqueId}${SEPARATOR}${crypto.randomBytes(SECRET_BYTES).toString("hex")}`;

const hashRefreshToken = (token) =>
  crypto.createHash("sha256").update(String(token)).digest("hex");

/**
 * Splits a refresh token into its session id and secret.
 * @returns {{sessionUniqueId: string, secret: string}|null}
 */
const parseRefreshToken = (token) => {
  if (typeof token !== "string") return null;
  const separatorIndex = token.indexOf(SEPARATOR);
  if (separatorIndex <= 0) return null;

  const sessionUniqueId = token.slice(0, separatorIndex);
  const secret = token.slice(separatorIndex + 1);
  if (!SESSION_ID_PATTERN.test(sessionUniqueId)) return null;
  if (secret.length !== SECRET_HEX_LENGTH || !/^[0-9a-f]+$/i.test(secret)) {
    return null;
  }
  return { sessionUniqueId, secret };
};

/** Constant-time comparison of two hex digests of equal length. */
const digestsMatch = (left, right) => {
  if (typeof left !== "string" || typeof right !== "string") return false;
  if (left.length !== right.length || left.length === 0) return false;
  return crypto.timingSafeEqual(Buffer.from(left), Buffer.from(right));
};

module.exports = {
  generateRefreshToken,
  hashRefreshToken,
  parseRefreshToken,
  digestsMatch,
};
