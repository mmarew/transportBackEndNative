// Routes/auth/auth.routes.js
const crypto = require("crypto");
const express = require("express");
const rateLimit = require("express-rate-limit");
const { ipKeyGenerator } = rateLimit;
const controller = require("../../Controllers/Auth");
const { verifyTokenOfAxios } = require("../../Middleware/VerifyToken");
const {
  verifyAdminsIdentity,
} = require("../../Middleware/VerifyUsersIdentity");
const {
  verifyIfUserIsQueueOrgAdmin,
} = require("../../Middleware/VerifyToken");

const { validator } = require("../../Middleware/Validator");
const { otpIssuanceLimiter } = require("../../Middleware/OtpIssuanceLimiter");

const {
  createUser,
  createUserByAdmin,
  createUserByQueueAdmin,
  loginUser,
  verifyUserByOTP,
} = require("../../Validations/User.schema");
const {
  sessionUniqueIdParams,
  revokeAllSessionsQuery,
} = require("../../Validations/Session.schema");
const { AUTH_ENDPOINTS } = require("../EndPoints/auth.endpoints");
const Config = require("../../Utils/Config");
const { TIME } = require("../../Utils/Constants");
const { phoneNumberVariants } = require("../../Utils/PhoneNumber");

const router = express.Router();

// CWE-204 defence-in-depth: cap repeated OTP requests from one IP so an
// attacker cannot cheaply probe identities even though every response is now
// generic. This rides on top of the shared /api/user auth limiter.
const loginAttemptLimiter = rateLimit({
  windowMs: TIME.FIFTEEN_MINUTES_MS,
  max: Config.AUTH.LOGIN_RATE_MAX_ATTEMPTS,
  message: {
    status: "error",
    error: "Too many login attempts, please try again later",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// CWE-307 defence-in-depth: cap OTP verification by IP + normalized identity
// and separately by IP across identities. The hashed identity keeps phone
// numbers and email addresses out of limiter keys/logs. The authoritative
// protection is the atomic per-account lockout in otp.service.js.
const IDENTITY_HASH_LENGTH = 32;
const hashIdentity = (value) =>
  crypto
    .createHash("sha256")
    .update(String(value || "").trim().toLowerCase())
    .digest("hex")
    .slice(0, IDENTITY_HASH_LENGTH);

const verificationIdentityKey = (req) => {
  const body = req.body || {};
  const identity = body.phoneNumber
    ? phoneNumberVariants(body.phoneNumber)[0] || body.phoneNumber
    : body.email || "unknown";
  return hashIdentity(identity);
};

const verifyOtpAttemptLimiter = rateLimit({
  windowMs: TIME.FIFTEEN_MINUTES_MS,
  max: Config.AUTH.OTP_VERIFY_RATE_MAX_ATTEMPTS,
  keyGenerator: (req) =>
    `${ipKeyGenerator(req.ip || "unknown")}:${verificationIdentityKey(req)}`,
  message: {
    status: "error",
    error: "Too many OTP verification attempts, please try again later",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

const verifyOtpIpLimiter = rateLimit({
  windowMs: TIME.FIFTEEN_MINUTES_MS,
  max: Config.AUTH.OTP_VERIFY_IP_RATE_MAX_ATTEMPTS,
  message: {
    status: "error",
    error: "Too many OTP verification attempts from this IP, please try again later",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * @file Identity Verification & Authentication Rules:
 *
 * 1. MANDATORY FIELDS:
 *    - Both 'phoneNumber' and 'email' are mandatory for user creation.
 *    - If 'email' is missing, the system generates a standard placeholder.
 *    - 'phoneNumber' must be provided by the user.
 *
 * 2. CHANNEL INTEGRITY (Hybrid Verification):
 *    - Phone and Email MUST be verified through their respective channels separately.
 *    - Phone: Verified ONLY via SMS ('phoneOTP').
 *    - Email: Verified ONLY via Email Link ('emailVerificationToken').
 *
 * 3. TOKEN GENERATION & ROTATION:
 *    - If 'phoneOTP' is missing/null, a 6-digit code is generated and stored.
 *    - If 'emailVerificationToken' is missing/null, a secure UUID link is generated and stored.
 */

// Registration
router.post(
  AUTH_ENDPOINTS.CREATE_USER,
  validator(createUser),
  controller.createUser,
);

router.post(
  AUTH_ENDPOINTS.CREATE_USER_BY_ADMIN,
  verifyTokenOfAxios,
  verifyAdminsIdentity,
  validator(createUserByAdmin),
  controller.createUserByAdminOrSuperAdmin,
);

// A Queue Organization Admin (11) creates his staff (Queue Dispatcher, 12).
router.post(
  AUTH_ENDPOINTS.CREATE_USER_BY_QUEUE_ADMIN,
  verifyTokenOfAxios,
  verifyIfUserIsQueueOrgAdmin,
  validator(createUserByQueueAdmin),
  controller.createUserByQueueAdmin,
);

// Login. Three independent layers:
//  1. loginAttemptLimiter – per-IP abuse control (circuit breaker).
//  2. validator          – shape only; never used as an account oracle.
//  3. otpIssuanceLimiter – per-identity cooldown + rolling cap in a shared
//     DB table, independent of IP and process (CWE-799). It runs after
//     validation so malformed requests cannot consume an identity's quota.
router.post(
  AUTH_ENDPOINTS.LOGIN_USER,
  loginAttemptLimiter,
  validator(loginUser),
  otpIssuanceLimiter,
  controller.loginUser,
);

// Verifications
router.post(
  AUTH_ENDPOINTS.VERIFY_USER_BY_OTP,
  validator(verifyUserByOTP),
  verifyOtpIpLimiter,
  verifyOtpAttemptLimiter,
  controller.verifyUserByOTP,
);

router.get(AUTH_ENDPOINTS.VERIFY_EMAIL, controller.verifyEmail);
router.get(AUTH_ENDPOINTS.VERIFY_PHONE, controller.verifyPhone);
router.post(AUTH_ENDPOINTS.VERIFY_PHONE, controller.verifyPhone);
router.get(AUTH_ENDPOINTS.REPORT_WRONG_EMAIL, controller.reportWrongEmail);

// Logout — revokes the server-side session and clears the httpOnly cookie
// (works for web + mobile).
router.post(AUTH_ENDPOINTS.LOGOUT, controller.logoutUser);

// Active devices — list and revoke server-side sessions.
router.get(
  AUTH_ENDPOINTS.LIST_SESSIONS,
  verifyTokenOfAxios,
  controller.listSessions,
);
router.delete(
  AUTH_ENDPOINTS.REVOKE_SESSION,
  verifyTokenOfAxios,
  validator(sessionUniqueIdParams, "params"),
  controller.revokeSession,
);
router.delete(
  AUTH_ENDPOINTS.REVOKE_ALL_SESSIONS,
  verifyTokenOfAxios,
  validator(revokeAllSessionsQuery, "query"),
  controller.revokeAllUserSessions,
);

// TEST/DEV ONLY — guarded by Config.EXPOSE_VERIFICATION_LINKS (off by default)
router.get(
  AUTH_ENDPOINTS.VERIFICATION_LINK,
  verifyTokenOfAxios,
  controller.getVerificationLinks,
);

module.exports = router;
