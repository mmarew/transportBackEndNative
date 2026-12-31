require("dotenv").config();

/**
 * Centralized Configuration for Environment Variables.
 *
 * JUNIOR NOTE: Instead of calling process.env throughout the app, we use this
 * single object. This makes it easier to track which variables are required,
 * set consistent defaults, and update them in one place.
 */

// Rate-limit knobs must accept an explicit 0 in non-production (E2E), so a
// plain `Number(env) || fallback` would be wrong for the cooldown.
const positiveNumber = (value, fallback, allowZero = false) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  if (allowZero ? parsed < 0 : parsed <= 0) return fallback;
  return parsed;
};

// CWE-799: OTP issuance is a security control, so its defaults must not depend
// on NODE_ENV. A production deployment that accidentally runs with
// NODE_ENV=development (or an empty NODE_ENV) used to receive the relaxed dev
// limits, which is exactly how a per-phone flood could slip through. Only an
// explicitly-marked dev sandbox or the test runner may opt into loose limits;
// every other environment gets the production-safe defaults below. The limits
// can still be tuned with OTP_ISSUE_* env vars, but the fallback is strict.
const relaxOtpIssuanceThrottle =
  process.env.ENABLE_LOCAL_DEV_ORIGINS === "true" ||
  process.env.USE_TEST_OTP === "true" ||
  process.env.NODE_ENV === "test";

const Config = {
  // Server & Environment
  PORT: process.env.PORT || 3000,
  NODE_ENV: process.env.NODE_ENV || "development",
  APP_API_URL: (
    process.env.APP_API_URL || "https://app.dynamicsroute.tech"
  ).replace(/\/+$/, ""),
  // Lifetime of signed /uploads links handed to clients. Short enough that a
  // leaked URL stops working, long enough that an open dashboard keeps loading
  // its images. Capped at 7 days in Utils/SignedUploadUrl.js.
  UPLOAD_URL_TTL_SECONDS: positiveNumber(
    process.env.UPLOAD_URL_TTL_SECONDS,
    24 * 60 * 60,
  ),
  // OSRM routing (used by the driver route-corridor job search). The same
  // instance the mobile apps already call for route drawing.
  OSRM_BASE_URL: (
    process.env.OSRM_BASE_URL || "https://osrm.dynamicsroute.tech"
  ).replace(/\/+$/, ""),
  OSRM_TIMEOUT_MS: Number(process.env.OSRM_TIMEOUT_MS) || 8000,
  // Distance between sampled corridor points, and how far from the corridor a
  // job's pickup/drop-off may sit and still count as "along the route".
  ROUTE_CORRIDOR_SAMPLE_KM: Number(process.env.ROUTE_CORRIDOR_SAMPLE_KM) || 25,
  ROUTE_CORRIDOR_RADIUS_KM: Number(process.env.ROUTE_CORRIDOR_RADIUS_KM) || 25,
  // How far BEHIND the driver a pickup may still be and count as reachable. A
  // loaded heavy truck needs road time to turn around, so 25 km of slack is about
  // the honest limit — beyond that the job is simply in the wrong direction.
  ROUTE_CORRIDOR_BEHIND_KM: Number(process.env.ROUTE_CORRIDOR_BEHIND_KM) || 25,
  SECRET_KEY: process.env.SECRET_KEY,
  API_KEY: process.env.API_KEY,
  // Access-token lifetime for admins and super admins (CWE-613). The access
  // JWT is short-lived and is renewed with a refresh token, so a stolen access
  // token is useless after this window. Clamped to 5-30 minutes in
  // Utils/SessionPolicy.js.
  SESSION_TTL_ACCESS: process.env.SESSION_TTL_ACCESS || "30m",
  // Access-token lifetime for driver and shipper apps. These apps do not
  // refresh, so they keep the previous long login window.
  SESSION_TTL_ACCESS_DRIVER_SHIPPER:
    process.env.SESSION_TTL_ACCESS_DRIVER_SHIPPER || "365d",
  // Access-token lifetime for every other role. These apps do not refresh, so
  // they keep the previous 24-hour login window.
  SESSION_TTL_ACCESS_OTHERS: process.env.SESSION_TTL_ACCESS_OTHERS || "24h",
  // Absolute session (refresh-token) lifetime: the refresh token and the
  // UserSessions row it renews. System admins (roles 3 & 6) keep a short TTL;
  // everyone else (drivers, shippers, company/queue admins, ...) gets the long
  // TTL. Values are jsonwebtoken-compatible (e.g. "24h", "365d").
  SESSION_TTL_ADMINS: process.env.SESSION_TTL_ADMINS || "24h",
  SESSION_TTL_OTHERS: process.env.SESSION_TTL_OTHERS || "365d",
  // TEST/DEV ONLY: When true, GET /api/user/verification-link returns the
  // real email/phone verification tokens to the caller. MUST stay off in production.
  EXPOSE_VERIFICATION_LINKS: process.env.EXPOSE_VERIFICATION_LINKS === "true",

  // Database Configuration
  DB: {
    HOST: process.env.DB_HOST,
    USER: process.env.DB_USER,
    PASSWORD: process.env.DB_PASSWORD,
    DATABASE: process.env.DB_DATABASE,
    PORT: Number(process.env.DB_PORT) || 3306,
    SOCKET_PATH: process.env.DB_SOCKET_PATH,
    CONNECTION_LIMIT:
      Number(process.env.DB_CONNECTION_LIMIT) ||
      (process.env.NODE_ENV === "production" ? 20 : 10),
    SLOW_QUERY_THRESHOLD: Number(process.env.SLOW_QUERY_THRESHOLD) || 100,
    ENABLE_QUERY_LOGGING: process.env.ENABLE_QUERY_LOGGING !== "false",
    SSL: process.env.DB_SSL === "true",
    SSL_REJECT_UNAUTHORIZED: process.env.DB_SSL_REJECT_UNAUTHORIZED !== "false",
    ALLOW_PUBLIC_KEY_RETRIEVAL:
      process.env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL !== "false",
  },

  // Serverless Environment Detection
  IS_SERVERLESS: !!(
    process.env.VERCEL ||
    process.env.AWS_LAMBDA_FUNCTION_NAME ||
    process.env.FUNCTION_NAME
  ),
  VERCEL: process.env.VERCEL,
  AWS_LAMBDA_FUNCTION_NAME: process.env.AWS_LAMBDA_FUNCTION_NAME,
  FUNCTION_NAME: process.env.FUNCTION_NAME,

  // Brand & Support
  BRAND_NAME: process.env.BRAND_NAME || "Dynamics Transport",
  SUPPORT_PHONE_NUMBER: process.env.SUPPORT_PHONE_NUMBER || "",

  // Driver Timeouts
  DRIVER_TIMEOUT_CHECK_INTERVAL:
    process.env.DRIVER_TIMEOUT_CHECK_INTERVAL || "120",
  DRIVER_RESPONSE_TIMEOUT_MINUTES:
    process.env.DRIVER_RESPONSE_TIMEOUT_MINUTES || "5",

  // ShipperRequest status reconciliation (advances/reset-styles stale live
  // requests). The read path only projects these corrections; this job persists
  // them so no GET mutates the database.
  SHIPPER_STATUS_RECONCILE_INTERVAL:
    process.env.SHIPPER_STATUS_RECONCILE_INTERVAL || "60",

  // SantimPay hosted-checkout reconciliation. If the notifyUrl webhook never
  // arrives (tunnel down, rejected signature, gateway hiccup), the status API
  // is polled for PENDING deposits so a cancelled/expired payment does not
  // stay PENDING forever.
  SANTIMPAY_RECONCILE_INTERVAL_SECONDS:
    process.env.SANTIMPAY_RECONCILE_INTERVAL_SECONDS || "120",
  SANTIMPAY_RECONCILE_MIN_AGE_MINUTES:
    process.env.SANTIMPAY_RECONCILE_MIN_AGE_MINUTES || "2",
  SANTIMPAY_RECONCILE_BATCH_SIZE:
    process.env.SANTIMPAY_RECONCILE_BATCH_SIZE || "25",

  // System Admin (Initialization)
  SUPER_ADMIN: {
    FULL_NAME: process.env.SUPER_ADMIN_FULL_NAME,
    // Backward-compatible single phone; kept for delete-protection + tooling.
    PHONE: process.env.SUPER_ADMIN_PHONE,
    EMAIL: process.env.SUPER_ADMIN_EMAIL,
    // Multiple super admins: comma-separated list. Falls back to the single
    // SUPER_ADMIN_PHONE when SUPER_ADMIN_PHONES is empty so existing setups
    // keep seeding exactly one admin.
    PHONES: (
      process.env.SUPER_ADMIN_PHONES ||
      process.env.SUPER_ADMIN_PHONE ||
      ""
    )
      .split(",")
      .map((phone) => phone.trim())
      .filter(Boolean),
    TEMP_PASSWORD: process.env.SUPER_ADMIN_TEMP_PASSWORD,
    SYSTEM_FULL_NAME: process.env.SYSTEM_FULL_NAME,
    SYSTEM_PHONE: process.env.SYSTEM_PHONE,
    SYSTEM_EMAIL: process.env.SYSTEM_EMAIL,
  },

  // SMS Service (AfroMessage or similar)
  SMS: {
    TOKEN: process.env.SMS_TOKEN,
    BASE_URL: process.env.AFRO_BASE_URL,
    SENDER: process.env.SMS_SENDER || "",
    FROM: process.env.SMS_FROM || "",
    CALLBACK: process.env.SMS_CALLBACK || "",
    OTP_TEMPLATE: process.env.OTP_TEMPLATE || "",
  },

  // Email Service (SMTP + optional HTTP API / fallback provider).
  // Primary SMTP works with Resend (smtp.resend.com:465, user "resend",
  // pass = re_... API key) or Brevo (smtp-relay.brevo.com:587).
  // Set EMAIL_API_PROVIDER=resend + EMAIL_API_KEY to send over HTTPS instead
  // (useful if a VPS blocks outbound SMTP ports). SMTP_FALLBACK_* is used
  // automatically when the primary provider fails.
  SMTP: {
    HOST: process.env.SMTP_HOST,
    PORT: process.env.SMTP_PORT || 587,
    USER: process.env.SMTP_USER,
    PASS: process.env.SMTP_PASS,
    FROM: process.env.SMTP_FROM,
    FALLBACK_HOST: process.env.SMTP_FALLBACK_HOST,
    FALLBACK_PORT: process.env.SMTP_FALLBACK_PORT || 587,
    FALLBACK_USER: process.env.SMTP_FALLBACK_USER,
    FALLBACK_PASS: process.env.SMTP_FALLBACK_PASS,
    API_PROVIDER: (process.env.EMAIL_API_PROVIDER || "").toLowerCase(),
    API_KEY: process.env.EMAIL_API_KEY || process.env.RESEND_API_KEY,
    API_BASE_URL: process.env.EMAIL_API_BASE_URL || "https://api.resend.com",
    TIMEOUT_MS: Number(process.env.EMAIL_TIMEOUT_MS) || 15000,
  },

  // TEST/DEV ONLY: When true and NODE_ENV !== "production", the configured
  // TEST_OTP is accepted instead of provider-issued random codes. MUST be false
  // (or unset) in production so a static code can never bypass OTP auth.
  USE_TEST_OTP: process.env.USE_TEST_OTP === "true",

  // A single source of truth for "is the static test OTP acceptable?":
  //  - NEVER enabled by default, even when NODE_ENV is unset/development.
  //  - requires BOTH an explicit USE_TEST_OTP=true opt-in AND a non-production
  //    NODE_ENV, so a misconfigured prod can never accept a hardcoded OTP.
  //  - dev/E2E .env files set USE_TEST_OTP=true + TEST_OTP=101010 explicitly.
  TEST_OTP_ENABLED:
    process.env.NODE_ENV !== "production" &&
    process.env.USE_TEST_OTP === "true",

  // Testing (CI/CD)
  TEST: {
    TOKEN: process.env.TEST_TOKEN,
    PHONE: process.env.TEST_PHONE || "",
    // No default: an explicit TEST_OTP must be supplied via env for test/debug
    // builds. Production never reads a hardcoded fallback.
    OTP: process.env.TEST_OTP || "",
    ROLE_ID: Number(process.env.TEST_ROLE_ID || 1),
    STATUS_ID: Number(process.env.TEST_STATUS_ID || 1),
    FULL_NAME: process.env.TEST_FULL_NAME || "",
    USER_ROLE_STATUS_DESC: process.env.TEST_USER_ROLE_STATUS_DESC || "",
  },

  // Payment Gateway (SantimPay)
  SANTIMPAY: {
    MERCHANT_ID: process.env.SANTIMPAY_MERCHANT_ID,
    PRIVATE_KEY: process.env.SANTIMPAY_PRIVATE_KEY,
    // Defaults to SantimPay production gateway when unset.
    BASE_URL: process.env.SANTIMPAY_BASE_URL,
    // SantimPay signs notifyUrl callbacks with this public key (see Santimpay/ SDK).
    // Leave unset to use the built-in production public key.
    WEBHOOK_PUBLIC_KEY: process.env.SANTIMPAY_WEBHOOK_PUBLIC_KEY,
    SUCCESS_REDIRECT_URL: process.env.SANTIMPAY_SUCCESS_REDIRECT_URL,
    FAILURE_REDIRECT_URL: process.env.SANTIMPAY_FAILURE_REDIRECT_URL,
    CANCEL_REDIRECT_URL: process.env.SANTIMPAY_CANCEL_REDIRECT_URL,
    WEBHOOK_URL: process.env.SANTIMPAY_WEBHOOK_URL,
  },

  // Payment Gateway (YagoutPay)
  YAGOUTPAY: {
    // Off by default: SantimPay is the only live deposit rail for now. Routes
    // close until YAGOUTPAY_ENABLED=true (see Middleware/RequireYagoutPayEnabled).
    ENABLED: String(process.env.YAGOUTPAY_ENABLED || "").toLowerCase() === "true",
    CLIENT_ID: process.env.YAGOUTPAY_CLIENT_ID,
    CLIENT_SECRET: process.env.YAGOUTPAY_CLIENT_SECRET,
    // Unset = live gateway. Use https://portal.yagoutpay.com/api/sandbox/v1
    // with the yp_pk_test_/yp_sk_test_ keys while testing.
    BASE_URL: process.env.YAGOUTPAY_BASE_URL,
    SUCCESS_REDIRECT_URL: process.env.YAGOUTPAY_SUCCESS_REDIRECT_URL,
    FAIL_REDIRECT_URL: process.env.YAGOUTPAY_FAIL_REDIRECT_URL,
    CANCEL_REDIRECT_URL: process.env.YAGOUTPAY_CANCEL_REDIRECT_URL,
    // whsec_… from Payment gateway → Webhooks. Signs every delivery.
    WEBHOOK_SECRET: process.env.YAGOUTPAY_WEBHOOK_SECRET,
    // Optional branded checkout page id (portal → Customize UI).
    CHECKOUT_PAGE_ID: process.env.YAGOUTPAY_CHECKOUT_PAGE_ID,
    TIMEOUT_MS: Number(process.env.YAGOUTPAY_TIMEOUT_MS) || 15000,
  },

  // Firebase Cloud Messaging
  FIREBASE: {
    SERVICE_ACCOUNT_JSON: process.env.FCM_SERVICE_ACCOUNT_JSON,
    SERVICE_ACCOUNT_B64: process.env.FCM_SERVICE_ACCOUNT_B64,
  },

  // Redis / Upstash
  REDIS: {
    URL: process.env.UPSTASH_REDIS_URL,
    PASSWORD: process.env.REDIS_PASSWORD,
  },

  // Per-IP throttle for the OTP-request endpoint. Generic responses alone
  // stop account enumeration via content, but enumeration still needs a cheap
  // abuse control. Load tests may override the cap explicitly.
  AUTH: {
    LOGIN_RATE_MAX_ATTEMPTS:
      Number(process.env.LOGIN_RATE_MAX_ATTEMPTS) ||
      (process.env.NODE_ENV === "production" ? 20 : 200),
    // Verification gets a tighter two-layer throttle: one bucket per
    // IP + identity, and one per IP across identities. Account-level lockout
    // in otp.service.js remains authoritative across processes/IP rotation.
    OTP_VERIFY_RATE_MAX_ATTEMPTS:
      Number(process.env.OTP_VERIFY_RATE_MAX_ATTEMPTS) ||
      (process.env.NODE_ENV === "production" ? 10 : 200),
    OTP_VERIFY_IP_RATE_MAX_ATTEMPTS:
      Number(process.env.OTP_VERIFY_IP_RATE_MAX_ATTEMPTS) ||
      (process.env.NODE_ENV === "production" ? 100 : 1000),
    // Registration creates an account and immediately issues a phone OTP and
    // an email verification token. Cap it per IP independently of the generic
    // /api/user bucket so one host cannot drive an SMS/email flood.
    REGISTRATION_RATE_MAX_ATTEMPTS:
      Number(process.env.REGISTRATION_RATE_MAX_ATTEMPTS) ||
      (process.env.NODE_ENV === "production" ? 10 : 500),
    // Unauthenticated verification-link/email endpoints (verify email, verify
    // phone, report wrong email). Generous enough for shared NATs, still
    // bounded per IP.
    VERIFICATION_RATE_MAX_ATTEMPTS:
      Number(process.env.VERIFICATION_RATE_MAX_ATTEMPTS) ||
      (process.env.NODE_ENV === "production" ? 100 : 2000),
    // CWE-799: per-identity OTP ISSUANCE throttle. This is independent of the
    // per-IP cap above and is stored in a shared DB table so every PM2 instance
    // counts the same bucket. These defaults stop the reported
    // 30-request/31-SMS flood after 3 requests. They are deliberately NOT tied
    // to NODE_ENV: a misconfigured production process must still be strict.
    // Only an explicit dev sandbox / test run relaxes them (see
    // relaxOtpIssuanceThrottle above).
    OTP_ISSUE_COOLDOWN_SECONDS: positiveNumber(
      process.env.OTP_ISSUE_COOLDOWN_SECONDS,
      relaxOtpIssuanceThrottle ? 0 : 60,
      true,
    ),
    OTP_ISSUE_WINDOW_MINUTES: positiveNumber(
      process.env.OTP_ISSUE_WINDOW_MINUTES,
      10,
    ),
    OTP_ISSUE_MAX_PER_IDENTITY: positiveNumber(
      process.env.OTP_ISSUE_MAX_PER_IDENTITY,
      relaxOtpIssuanceThrottle ? 1000 : 3,
    ),
    OTP_ISSUE_BLOCK_PENALTY_MINUTES: positiveNumber(
      process.env.OTP_ISSUE_BLOCK_PENALTY_MINUTES,
      15,
    ),
  },
};

module.exports = Config;
