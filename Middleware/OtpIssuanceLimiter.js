"use strict";

// CWE-799: per-identity OTP ISSUANCE throttle for POST /api/user/loginUser.
//
// This is deliberately independent of the per-IP express-rate-limit bucket:
// rotating IPs must not multiply the number of SMS/email messages a victim
// receives. Counters live in a shared MySQL table keyed by a SHA-256 hash of
// the normalized identity, so all PM2 instances enforce the same cap and no
// raw phone/email is stored in the throttle. The same bucket is applied to
// registered AND unregistered identities so a 429 pattern cannot be used to
// enumerate accounts (CWE-204).

const crypto = require("crypto");
const Config = require("../Utils/Config");
const { HTTP_STATUS, TIME } = require("../Utils/Constants");
const { executeInTransaction } = require("../Utils/DatabaseTransaction");
const { phoneNumberVariants } = require("../Utils/PhoneNumber");
const logger = require("../Utils/logger");

const TABLE = "OtpIssuanceThrottle";
const IDENTITY_HASH_LENGTH = 64;
const MAX_DUPLICATE_RETRIES = 3;
const DUPLICATE_ENTRY_ERRNO = 1062;

// Alerting: a window-cap decision is the point where the limiter applies its
// temporary block. Notify connected admins so a flood is visible in real time,
// but coalesce alerts globally so a distributed attacker cannot turn the
// notification channel into a second denial-of-service. The per-request
// structured security event below is always emitted for monitoring/SIEM.
const OTP_BLOCK_ALERT_COOLDOWN_MS = TIME.FIVE_MINUTES_MS;
let lastOtpBlockAlertAt = 0;

const notifyAdminsOfOtpBlock = (details) => {
  const now = Date.now();
  if (now - lastOtpBlockAlertAt < OTP_BLOCK_ALERT_COOLDOWN_MS) return;
  lastOtpBlockAlertAt = now;

  try {
    // Lazy require to keep this middleware's startup path free of the
    // Notification/socket dependency graph.
    const {
      sendSocketIONotificationToAdmin,
    } = require("../Utils/Notifications");
    Promise.resolve(
      sendSocketIONotificationToAdmin({
        message:
          "Security alert: repeated OTP requests were temporarily blocked. " +
          "Check the OTP issuance throttle security events.",
        eventName: "otp_issuance_blocked",
      }),
    ).catch((error) => {
      logger.error("Failed to alert admins about an OTP issuance block", {
        error: error?.message,
        reason: details?.reason,
      });
    });
  } catch (error) {
    logger.error("Failed to load the admin notification helper", {
      error: error?.message,
    });
  }
};

const normalizeIdentity = (value) => {
  const trimmed = String(value || "").trim().toLowerCase();
  if (!trimmed) return "";
  // A phone number has several natural stored spellings; collapse them to the
  // canonical one before hashing so +251…, 251… and 0… share a bucket.
  if (/^[+\d][\d\s()-]+$/.test(trimmed) && !trimmed.includes("@")) {
    return phoneNumberVariants(trimmed)[0] || trimmed;
  }
  return trimmed;
};

const hashIdentity = (normalized) =>
  crypto
    .createHash("sha256")
    .update(`login-otp:${normalized}`)
    .digest("hex")
    .slice(0, IDENTITY_HASH_LENGTH);

const retryAfterSeconds = (target, now) =>
  Math.max(
    1,
    Math.ceil((target.getTime() - now.getTime()) / TIME.MILLISECONDS_PER_SECOND),
  );

/**
 * Atomically consume one OTP-issuance slot for an identity.
 *
 * Uses SELECT ... FOR UPDATE so concurrent requests, including requests that
 * land on different Node processes, serialize on the same row. Returns a plain
 * decision object; no raw identity is ever returned or logged.
 */
const consumeOtpIssuanceSlot = async (identityValue, now = new Date()) => {
  const normalized = normalizeIdentity(identityValue);
  if (!normalized) {
    // Shape validation runs before this middleware; a missing identity is a
    // validator concern, not a throttle decision.
    return { allowed: true, remaining: 0, skipped: true };
  }

  const identityHash = hashIdentity(normalized);
  const cooldownMs =
    Config.AUTH.OTP_ISSUE_COOLDOWN_SECONDS * TIME.MILLISECONDS_PER_SECOND;
  const windowMs = Config.AUTH.OTP_ISSUE_WINDOW_MINUTES * TIME.MINUTE_MS;
  const penaltyMs =
    Config.AUTH.OTP_ISSUE_BLOCK_PENALTY_MINUTES * TIME.MINUTE_MS;
  const maxPerWindow = Config.AUTH.OTP_ISSUE_MAX_PER_IDENTITY;

  const decideInTransaction = () =>
    executeInTransaction(async (connection) => {
      const [rows] = await connection.query(
        `SELECT windowStart, issueCount, lastIssuedAt, blockedUntil
         FROM ${TABLE}
         WHERE identityHash = ?
         FOR UPDATE`,
        [identityHash],
      );
      const row = rows?.[0];

      if (!row) {
        await connection.query(
          `INSERT INTO ${TABLE}
             (identityHash, windowStart, issueCount, lastIssuedAt, updatedAt)
           VALUES (?, ?, 1, ?, ?)`,
          [identityHash, now, now, now],
        );
        return {
          allowed: true,
          remaining: Math.max(0, maxPerWindow - 1),
          identityHash,
        };
      }

      const blockedUntil = row.blockedUntil ? new Date(row.blockedUntil) : null;
      if (blockedUntil && blockedUntil > now) {
        return {
          allowed: false,
          reason: "temporary-block",
          retryAfterSeconds: retryAfterSeconds(blockedUntil, now),
          identityHash,
        };
      }

      const lastIssuedAt = row.lastIssuedAt ? new Date(row.lastIssuedAt) : null;
      if (lastIssuedAt && cooldownMs > 0) {
        const cooldownEndsAt = new Date(lastIssuedAt.getTime() + cooldownMs);
        if (cooldownEndsAt > now) {
          return {
            allowed: false,
            reason: "cooldown",
            retryAfterSeconds: retryAfterSeconds(cooldownEndsAt, now),
            identityHash,
          };
        }
      }

      let windowStart = row.windowStart ? new Date(row.windowStart) : now;
      let issueCount = Number(row.issueCount) || 0;
      if (now.getTime() - windowStart.getTime() >= windowMs) {
        windowStart = now;
        issueCount = 0;
      }

      if (issueCount >= maxPerWindow) {
        const newBlockedUntil = new Date(now.getTime() + penaltyMs);
        await connection.query(
          `UPDATE ${TABLE}
           SET blockedUntil = ?, updatedAt = ?
           WHERE identityHash = ?`,
          [newBlockedUntil, now, identityHash],
        );
        return {
          allowed: false,
          reason: "window-cap",
          retryAfterSeconds: retryAfterSeconds(newBlockedUntil, now),
          identityHash,
        };
      }

      issueCount += 1;
      await connection.query(
        `UPDATE ${TABLE}
         SET windowStart = ?, issueCount = ?, lastIssuedAt = ?, blockedUntil = NULL, updatedAt = ?
         WHERE identityHash = ?`,
        [windowStart, issueCount, now, now, identityHash],
      );
      return {
        allowed: true,
        remaining: Math.max(0, maxPerWindow - issueCount),
        identityHash,
      };
    });

  // Two simultaneous first-time requests can both observe "no row" before
  // either INSERT commits; the loser gets ER_DUP_ENTRY. Retry so it re-reads
  // the winner's row and receives the correct cooldown decision.
  for (let attempt = 0; attempt < MAX_DUPLICATE_RETRIES; attempt += 1) {
    try {
      return await decideInTransaction();
    } catch (error) {
      const isDuplicate =
        Number(error?.errno) === DUPLICATE_ENTRY_ERRNO ||
        error?.code === "ER_DUP_ENTRY";
      if (!isDuplicate || attempt === MAX_DUPLICATE_RETRIES - 1) throw error;
    }
  }
  return {
    allowed: false,
    reason: "throttle-unavailable",
    retryAfterSeconds: 30,
    identityHash,
  };
};

const GENERIC_THROTTLE_MESSAGE =
  "Too many verification code requests, please try again later";

const otpIssuanceLimiter = async (req, res, next) => {
  const body = req.body || {};
  const identity = body.phoneNumber || body.email;

  try {
    const decision = await consumeOtpIssuanceSlot(identity);
    const limit = Config.AUTH.OTP_ISSUE_MAX_PER_IDENTITY;
    res.setHeader("RateLimit-Limit", String(limit));

    if (decision.skipped || decision.allowed) {
      res.setHeader("RateLimit-Remaining", String(decision.remaining ?? limit));
      return next();
    }

    res.setHeader("RateLimit-Remaining", "0");
    res.setHeader("Retry-After", String(decision.retryAfterSeconds));
    // Monitoring/SIEM event. Hash only: never log a phone number or email.
    logger.application.securityEvent("otp_issuance_throttled", {
      reason: decision.reason,
      identityHash: decision.identityHash,
      retryAfterSeconds: decision.retryAfterSeconds,
      limit,
      path: req.originalUrl,
      method: req.method,
      ip: req.ip,
    });
    if (decision.reason === "window-cap") {
      notifyAdminsOfOtpBlock({ reason: decision.reason });
    }
    return res.status(HTTP_STATUS.TOO_MANY_REQUESTS).json({
      status: "error",
      error: GENERIC_THROTTLE_MESSAGE,
    });
  } catch (error) {
    // Fail closed: the rest of the login path needs the same database, and
    // allowing an unverified OTP send would defeat the control entirely.
    logger.error("OTP issuance throttle unavailable", {
      type: "OTP_ISSUE_THROTTLE_ERROR",
      message: error?.message,
      path: req.originalUrl,
      ip: req.ip,
    });
    return res.status(HTTP_STATUS.SERVICE_UNAVAILABLE).json({
      status: "error",
      error: "Service temporarily unavailable",
    });
  }
};

module.exports = {
  consumeOtpIssuanceSlot,
  normalizeIdentity,
  hashIdentity,
  otpIssuanceLimiter,
};
