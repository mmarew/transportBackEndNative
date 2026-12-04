"use strict";

// E2E-only coverage for the CWE-799 OTP issuance throttle.
//
// This replaces the former tests/otp-issuance-limiter.test.js Jest spec so all
// coverage lives under E2ETests/. It exercises the REAL MySQL table and the
// REAL middleware, but takes the clock as an argument (the decision function
// accepts `now`) so it can prove the cooldown / rolling cap / temporary block
// without sleeping for minutes or sending a single SMS.
//
// The running server keeps its own Config; mutating Config.AUTH here only
// affects this test process.

const Config = require("../../Utils/Config");
const { pool } = require("../../Middleware/Database.config");
const {
  consumeOtpIssuanceSlot,
  otpIssuanceLimiter,
  normalizeIdentity,
  hashIdentity,
} = require("../../Middleware/OtpIssuanceLimiter");
const { report } = require("../Reporter");

const TABLE = "OtpIssuanceThrottle";

// Production-safe values, forced for the duration of this suite regardless of
// the local .env relaxation used by the rest of the E2E run.
const STRICT_LIMITS = Object.freeze({
  OTP_ISSUE_COOLDOWN_SECONDS: 60,
  OTP_ISSUE_WINDOW_MINUTES: 10,
  OTP_ISSUE_MAX_PER_IDENTITY: 3,
  OTP_ISSUE_BLOCK_PENALTY_MINUTES: 15,
});

const originalAuthConfig = { ...Config.AUTH };

// A fixed second-aligned instant keeps MySQL DATETIME round-trips predictable.
const T0 = new Date(Math.floor(Date.now() / 1000) * 1000);
const at = (seconds) => new Date(T0.getTime() + seconds * 1000);

const makePhone = (seed) =>
  `+2519${String(seed).slice(-8).padStart(8, "0")}`;

const uniqueSeed = Date.now();
const emailSeed = String(uniqueSeed).slice(-9);

const phoneCooldown = makePhone(uniqueSeed);
const phoneVariants = makePhone(uniqueSeed + 1);
const phoneIndependent = makePhone(uniqueSeed + 2);
const phoneMiddlewareBlocked = makePhone(uniqueSeed + 3);
const phoneMiddlewareAllowed = makePhone(uniqueSeed + 4);
const emailNormalized = `otp.throttle.${emailSeed}@e2e-test.com`;
const emailIndependent = `otp.throttle.independent.${emailSeed}@e2e-test.com`;

const trackedIdentities = [
  phoneCooldown,
  phoneVariants,
  phoneIndependent,
  phoneMiddlewareBlocked,
  phoneMiddlewareAllowed,
  emailNormalized,
  emailIndependent,
  // Legacy fixed address used by an earlier revision of this suite. Keep it in
  // the cleanup list so a stale throttle row can never fail a rerun.
  "otp.throttle.case@e2e-test.com",
];

const ensure = (condition, message) => {
  if (!condition) throw new Error(message);
};

const expectBetween = (actual, min, max, label) => {
  ensure(
    Number.isFinite(actual) && actual >= min && actual <= max,
    `${label}: expected ${min}-${max}, got ${actual}`,
  );
};

const cleanupThrottleRows = async () => {
  const hashes = trackedIdentities.map((identity) =>
    hashIdentity(normalizeIdentity(identity)),
  );
  if (hashes.length === 0) return;
  const placeholders = hashes.map(() => "?").join(",");
  await pool.query(
    `DELETE FROM ${TABLE} WHERE identityHash IN (${placeholders})`,
    hashes,
  );
};

const runCase = async (label, fn) => {
  try {
    await fn();
    report.pass(label);
  } catch (error) {
    report.fail(label, error);
  }
};

const makeFakeResponse = () => {
  const headers = {};
  return {
    headers,
    statusCode: undefined,
    body: undefined,
    setHeader(name, value) {
      headers[name] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
};

const runOtpIssuanceThrottleTests = async () => {
  console.log("\n── OTP Issuance Throttle (CWE-799) ──");
  Object.assign(Config.AUTH, STRICT_LIMITS);

  await cleanupThrottleRows();

  try {
    await runCase("OTP-THROTTLE-01 first request allowed, immediate retry is cooldown-blocked", async () => {
      const first = await consumeOtpIssuanceSlot(phoneCooldown, T0);
      ensure(first.allowed, "first request should be allowed");
      ensure(first.remaining === 2, `remaining should be 2, got ${first.remaining}`);

      const second = await consumeOtpIssuanceSlot(phoneCooldown, at(10));
      ensure(!second.allowed, "second request inside the cooldown must be blocked");
      ensure(second.reason === "cooldown", `expected cooldown, got ${second.reason}`);
      expectBetween(second.retryAfterSeconds, 49, 51, "cooldown Retry-After");
    });

    await runCase("OTP-THROTTLE-02 one per cooldown, then temporary block at the rolling cap", async () => {
      const second = await consumeOtpIssuanceSlot(phoneCooldown, at(61));
      ensure(second.allowed, "request after the 60s cooldown should be allowed");
      ensure(second.remaining === 1, `remaining should be 1, got ${second.remaining}`);

      const third = await consumeOtpIssuanceSlot(phoneCooldown, at(123));
      ensure(third.allowed, "third request after the next cooldown should be allowed");
      ensure(third.remaining === 0, `remaining should be 0, got ${third.remaining}`);

      const cap = await consumeOtpIssuanceSlot(phoneCooldown, at(184));
      ensure(!cap.allowed, "request over the 3/10min cap must be blocked");
      ensure(cap.reason === "window-cap", `expected window-cap, got ${cap.reason}`);
      expectBetween(cap.retryAfterSeconds, 899, 901, "temporary block Retry-After");
    });

    await runCase("OTP-THROTTLE-03 temporary block persists, then the window resets", async () => {
      const duringBlock = await consumeOtpIssuanceSlot(phoneCooldown, at(604));
      ensure(!duringBlock.allowed, "request during the temporary block must be blocked");
      ensure(
        duringBlock.reason === "temporary-block",
        `expected temporary-block, got ${duringBlock.reason}`,
      );
      expectBetween(
        duringBlock.retryAfterSeconds,
        479,
        481,
        "remaining block Retry-After",
      );

      const afterBlock = await consumeOtpIssuanceSlot(phoneCooldown, at(1085));
      ensure(afterBlock.allowed, "request after the block expired should be allowed");
      ensure(afterBlock.remaining === 2, `remaining should reset to 2, got ${afterBlock.remaining}`);
    });

    await runCase("OTP-THROTTLE-04 phone format variants share one bucket", async () => {
      const first = await consumeOtpIssuanceSlot(phoneVariants, T0);
      ensure(first.allowed, "canonical phone should be allowed");

      const national = phoneVariants.replace(/\D/g, "").slice(-9);
      const localVariant = `0${national}`;
      trackedIdentities.push(localVariant);

      const variant = await consumeOtpIssuanceSlot(localVariant, at(1));
      ensure(!variant.allowed, "the 0-prefixed variant must share the same cooldown");
      ensure(variant.reason === "cooldown", `expected cooldown, got ${variant.reason}`);
    });

    await runCase("OTP-THROTTLE-05 email identities are normalized and share one bucket", async () => {
      const first = await consumeOtpIssuanceSlot(emailNormalized.toUpperCase(), T0);
      ensure(first.allowed, "first email request should be allowed");

      const second = await consumeOtpIssuanceSlot(emailNormalized, at(1));
      ensure(!second.allowed, "case-insensitive email must share the same bucket");
      ensure(second.reason === "cooldown", `expected cooldown, got ${second.reason}`);
    });

    await runCase("OTP-THROTTLE-06 different identities have independent buckets", async () => {
      const phone = await consumeOtpIssuanceSlot(phoneIndependent, T0);
      const email = await consumeOtpIssuanceSlot(emailIndependent, T0);
      ensure(phone.allowed, "phone bucket should be independent");
      ensure(email.allowed, "email bucket should be independent");
    });

    await runCase("OTP-THROTTLE-07 only the SHA-256 identity hash is stored", async () => {
      const normalized = normalizeIdentity(phoneCooldown);
      const hash = hashIdentity(normalized);
      ensure(/^[a-f0-9]{64}$/.test(hash), "identity hash must be 64 hex chars");
      ensure(!hash.includes(normalized.replace(/\D/g, "")), "hash must not embed the phone");

      const [rows] = await pool.query(
        `SELECT identityHash FROM ${TABLE} WHERE identityHash = ?`,
        [hash],
      );
      ensure(rows.length === 1, "the throttle row should be keyed by the hash");
      ensure(rows[0].identityHash === hash, "stored key must equal the computed hash");
    });

    await runCase("OTP-THROTTLE-08 middleware returns HTTP 429 and does not call next", async () => {
      await consumeOtpIssuanceSlot(phoneMiddlewareBlocked, new Date());

      const res = makeFakeResponse();
      let nextCalled = false;
      await otpIssuanceLimiter(
        {
          body: { phoneNumber: phoneMiddlewareBlocked },
          originalUrl: "/api/user/loginUser",
          method: "POST",
          ip: "127.0.0.1",
        },
        res,
        () => {
          nextCalled = true;
        },
      );

      ensure(!nextCalled, "blocked middleware must not call next()");
      ensure(res.statusCode === 429, `expected HTTP 429, got ${res.statusCode}`);
      ensure(Boolean(res.headers["Retry-After"]), "Retry-After header is required");
      ensure(
        /Too many verification code requests/.test(res.body?.error || ""),
        "response must use the generic anti-enumeration message",
      );
    });

    await runCase("OTP-THROTTLE-09 middleware allows a fresh identity and sets rate headers", async () => {
      const res = makeFakeResponse();
      let nextCalled = false;
      await otpIssuanceLimiter(
        {
          body: { phoneNumber: phoneMiddlewareAllowed },
          originalUrl: "/api/user/loginUser",
          method: "POST",
          ip: "127.0.0.1",
        },
        res,
        () => {
          nextCalled = true;
        },
      );

      ensure(nextCalled, "allowed middleware must call next()");
      ensure(res.statusCode === undefined, "allowed middleware must not send a response");
      ensure(res.headers["RateLimit-Limit"] === "3", "RateLimit-Limit should be 3");
      ensure(res.headers["RateLimit-Remaining"] === "2", "first request should leave 2");
    });
  } finally {
    await cleanupThrottleRows();
    Object.assign(Config.AUTH, originalAuthConfig);
  }
};

module.exports = { runOtpIssuanceThrottleTests };
