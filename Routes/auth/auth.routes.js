// Routes/auth/auth.routes.js
const express = require("express");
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
  loginIpLimiter,
  otpVerifyIdentityLimiter,
  otpVerifyIpLimiter,
  registrationIpLimiter,
  verificationIpLimiter,
} = require("../../Middleware/AuthRateLimiters");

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

const router = express.Router();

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

// Registration. It issues a phone OTP and an email verification token (SMS +
// email), so it carries its own per-IP throttle before validation.
router.post(
  AUTH_ENDPOINTS.CREATE_USER,
  registrationIpLimiter,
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
//  1. loginIpLimiter       – per-IP abuse control (circuit breaker).
//  2. validator            – shape only; never used as an account oracle.
//  3. otpIssuanceLimiter   – per-identity cooldown + rolling cap in a shared
//     DB table, independent of IP and process (CWE-799). It runs after
//     validation so malformed requests cannot consume an identity's quota.
router.post(
  AUTH_ENDPOINTS.LOGIN_USER,
  loginIpLimiter,
  validator(loginUser),
  otpIssuanceLimiter,
  controller.loginUser,
);

// Verifications. The limiters run BEFORE the validator: a malformed request is
// still an attempt, and validating first let an attacker send shapes that fail
// validation without ever decrementing the IP/identity buckets.
router.post(
  AUTH_ENDPOINTS.VERIFY_USER_BY_OTP,
  otpVerifyIpLimiter,
  otpVerifyIdentityLimiter,
  validator(verifyUserByOTP),
  controller.verifyUserByOTP,
);

// Link-based verification and the "wrong email" report are unauthenticated and
// can be scripted; bound them per IP as well.
router.get(
  AUTH_ENDPOINTS.VERIFY_EMAIL,
  verificationIpLimiter,
  controller.verifyEmail,
);
router.get(
  AUTH_ENDPOINTS.VERIFY_PHONE,
  verificationIpLimiter,
  controller.verifyPhone,
);
router.post(
  AUTH_ENDPOINTS.VERIFY_PHONE,
  verificationIpLimiter,
  controller.verifyPhone,
);
router.get(
  AUTH_ENDPOINTS.REPORT_WRONG_EMAIL,
  verificationIpLimiter,
  controller.reportWrongEmail,
);

// Logout — revokes the server-side session and clears the httpOnly cookie
// (works for web + mobile).
router.post(AUTH_ENDPOINTS.LOGOUT, controller.logoutUser);

// CWE-613: short-lived access tokens are renewed here. The refresh token is
// read from the HttpOnly cookie (web) or the request body (mobile), and it is
// rotated on every successful call.
router.post(AUTH_ENDPOINTS.REFRESH, controller.refreshSession);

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
