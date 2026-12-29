"use strict";

const crypto = require("crypto");
const bcrypt = require("bcryptjs");

const createJWT = require("../../../Utils/CreateJWT");
const {
  createSession,
  clientMetaFromRequest,
} = require("../../../Utils/SessionRegistry");

const verifyPassword = require("../../../Utils/VerifyPassword");
const logger = require("../../../Utils/logger");
const Config = require("../../../Utils/Config");
const { DOMAIN, TIME } = require("../../../Utils/Constants");
const {
  addMinutes,
  currentDate,
  formatDateTime,
} = require("../../../Utils/CurrentDate");
const { EAT_OFFSET_MS } = require("../../../Utils/Timezone");
const { usersRoles } = require("../../../Utils/ListOfSeedData");
const AppError = require("../../../Utils/AppError");
const {
  sendSocketIONotificationToAdmin,
} = require("../../../Utils/Notifications");
const { getData, performJoinSelect } = require("../../../CRUD/Read/ReadData");
const { updateData } = require("../../../CRUD/Update/Data.update");
const { pool } = require("../../../Middleware/Database.config");
const { transactionStorage } = require("../../../Utils/TransactionContext");
const {
  phoneNumberVariants,
  areSamePhone,
} = require("../../../Utils/PhoneNumber");
const { getUserRoleAccessBlock } = require("../../../Utils/UserAccessState");

const {
  driversDocumentVehicleRequirement,
} = require("../../RoleDocumentRequirements");

const MYSQL_DATETIME_LENGTH = 19; // 'YYYY-MM-DD HH:mm:ss'
const IDENTITY_HASH_LENGTH = 16;
const LOCKOUT_ESCALATION_FACTOR = 2;

// CWE-204: every pre-verification rejection (unknown identity, deleted account,
// identity mismatch, missing credential) must be indistinguishable from a wrong
// OTP. One message for all of them, plus a bcrypt burn so response timing does
// not reveal whether the account exists.
const GENERIC_OTP_FAILURE_MESSAGE =
  "Invalid OTP. Please check the OTP and try again.";
const burnNonDisclosingOtpWork = () =>
  bcrypt.hash(String(crypto.randomUUID()), DOMAIN.BCRYPT_SALT_ROUNDS);

/**
 * Normalizes a usersCredential DATETIME into the EAT wall-clock string domain
 * that currentDate() returns ('YYYY-MM-DD HH:mm:ss'), so the two compare
 * directly. mysql2 returns DATETIME columns as JS Date objects (the pool
 * timezone is '+03:00'); a raw string is returned only when dateStrings is on.
 */
const toEatDatetimeString = (value) => {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    return formatDateTime(new Date(value.getTime() + EAT_OFFSET_MS));
  }
  return String(value).slice(0, MYSQL_DATETIME_LENGTH);
};

/** Hash PII before putting it in security logs or limiter keys. */
const hashIdentity = (value) =>
  crypto
    .createHash("sha256")
    .update(
      String(value || "")
        .trim()
        .toLowerCase(),
    )
    .digest("hex")
    .slice(0, IDENTITY_HASH_LENGTH);

const getExecutor = () => transactionStorage.getStore() || pool;

const securityContext = (req) => {
  const meta = clientMetaFromRequest(req);
  const body = req?.body || {};
  return {
    ipAddress: meta.ipAddress,
    userAgentHash: hashIdentity(meta.userAgent || ""),
    identityHash: hashIdentity(
      body.phoneNumber
        ? phoneNumberVariants(body.phoneNumber)[0] || body.phoneNumber
        : body.email || "",
    ),
  };
};

/**
 * Lock the credential row for the whole verification attempt. Concurrent
 * guesses must serialize here; otherwise stale read-modify-write increments
 * lose counts and the attempt cap becomes trivially bypassable.
 */
const lockCredentialForUpdate = async (executor, userUniqueId) => {
  const [rows] = await executor.query(
    `SELECT sharedOTP, phoneVerificationOTP, emailVerificationOTP,
            loginOtpExpiresAt, loginOtpAttempts, loginOtpLockedUntil,
            loginOtpLockoutLevel
     FROM usersCredential
     WHERE userUniqueId = ?
     FOR UPDATE`,
    [userUniqueId],
  );
  return rows[0];
};

const lockoutDurationMinutes = (level) =>
  Math.min(
    DOMAIN.LOGIN_OTP_LOCKOUT_BASE_MINUTES *
      LOCKOUT_ESCALATION_FACTOR ** Math.max(0, Number(level) - 1),
    DOMAIN.LOGIN_OTP_LOCKOUT_MAX_MINUTES,
  );

const secondsUntil = (datetimeString) => {
  // Stored values are EAT wall-clock strings. Parsing them as UTC therefore
  // overshoots by the EAT offset unless it is removed before comparing to
  // Date.now().
  const targetAsUtc = new Date(
    String(datetimeString).replace(" ", "T") + "Z",
  ).getTime();
  return Math.max(
    1,
    Math.ceil(
      (targetAsUtc - EAT_OFFSET_MS - Date.now()) / TIME.MILLISECONDS_PER_SECOND,
    ),
  );
};

const lockedError = (lockedUntil) => {
  const retryAfterSeconds = secondsUntil(lockedUntil);
  const error = new AppError(
    `Too many invalid OTP attempts. Please try again in ${retryAfterSeconds} seconds.`,
    AppError.TOO_MANY_REQUESTS,
  );
  error.retryAfterSeconds = retryAfterSeconds;
  return error;
};

/**
 * The controller wraps this service in a transaction. Throwing after writing
 * the failure counter would roll it back, so OTP failures are returned as a
 * descriptor and converted to an error only after the transaction commits.
 */
const otpFailure = (error) => ({
  __otpFailure: true,
  statusCode: error.statusCode,
  message: error.message,
  retryAfterSeconds: error.retryAfterSeconds,
});

const activateLockout = async ({
  executor,
  userUniqueId,
  attempts,
  level,
  now,
  req,
  reason,
}) => {
  const nextLevel = Math.min(
    Number(level || 0) + 1,
    DOMAIN.LOGIN_OTP_LOCKOUT_MAX_LEVEL,
  );
  const lockedUntil = addMinutes(now, lockoutDurationMinutes(nextLevel));
  await executor.query(
    `UPDATE usersCredential
     SET loginOtpAttempts = ?, loginOtpLockedUntil = ?, loginOtpLockoutLevel = ?
     WHERE userUniqueId = ?`,
    [attempts, lockedUntil, nextLevel, userUniqueId],
  );
  logger.application.securityEvent("otp_verification_lockout", {
    ...securityContext(req),
    reason,
    attempts,
    lockoutLevel: nextLevel,
    lockedUntil,
  });
  return otpFailure(lockedError(lockedUntil));
};

const recordFailedAttempt = async ({
  executor,
  userUniqueId,
  attempts,
  level,
  now,
  req,
}) => {
  const nextAttempts = Number(attempts || 0) + 1;
  if (nextAttempts >= DOMAIN.LOGIN_OTP_MAX_ATTEMPTS) {
    return activateLockout({
      executor,
      userUniqueId,
      attempts: nextAttempts,
      level,
      now,
      req,
      reason: "attempt-cap-reached",
    });
  }
  await executor.query(
    `UPDATE usersCredential SET loginOtpAttempts = ? WHERE userUniqueId = ?`,
    [nextAttempts, userUniqueId],
  );
  logger.application.securityEvent("otp_verification_failed", {
    ...securityContext(req),
    attempts: nextAttempts,
    maxAttempts: DOMAIN.LOGIN_OTP_MAX_ATTEMPTS,
  });
  return otpFailure(
    new AppError(GENERIC_OTP_FAILURE_MESSAGE, AppError.UNAUTHORIZED),
  );
};

/** Burn the issued code on success so a replay can never match again. */
const consumeOtp = async (executor, userUniqueId, now) => {
  const burnedHash = await bcrypt.hash(
    crypto.randomUUID(),
    DOMAIN.BCRYPT_SALT_ROUNDS,
  );
  await executor.query(
    `UPDATE usersCredential
     SET sharedOTP = ?,
         phoneVerificationOTP = NULL,
         emailVerificationOTP = NULL,
         loginOtpExpiresAt = ?,
         loginOtpAttempts = 0,
         loginOtpLockedUntil = NULL,
         loginOtpLockoutLevel = 0
     WHERE userUniqueId = ?`,
    [burnedHash, now, userUniqueId],
  );
};

/**
 * Core business logic for verifying a user's OTP and issuing an authentication token.
 *
 * ### Hybrid Verification Logic:
 * - **Channel Specific:** Checks the specific OTP tied to the channel the user initiated.
 *   If the channel is fully verified (`isPhoneVerified=1` or `isEmailVerified=1`), it compares
 *   against the unified `savedOTP`. If unverified, it compares against the channel-specific
 *   `phoneOTP` or `emailOTP`.
 * - **Multi-channel Request:** If the user payload contains BOTH phone and email, it sequentially
 *   checks the phone block first. If phone matches, it skips the email check to securely only mark
 *   the explicitly proven channel as verified.
 * - **Legacy Fallback:** If specific channel OTPs are missing but the legacy `OTP` column exists,
 *   it gracefully falls back, assigning the match to the submitted identity (preferring SMS).
 *
 * @param {Object} req - The Express request object.
 * @param {Object} req.body - The request payload containing authentication parameters.
 * @param {string} [req.body.phoneNumber] - The user's phone number.
 * @param {string} [req.body.email] - The user's email address.
 * @param {string} req.body.OTP - The user-provided 6-digit code.
 * @param {number} [req.body.roleId] - The requested role to log into; when omitted, the user's single assigned role is used.
 * @returns {Promise<Object>} An object containing the JWT token, success message, and exact `verificationStatus` flags.
 * @throws {AppError} 401 Unauthorized for every rejection before the OTP is
 *   proven (unknown/deleted/mismatched identity, missing credential, wrong OTP),
 *   so the response never reveals whether the account exists (CWE-204).
 */
const verifyUserByOTP = async (req) => {
  const { phoneNumber, email, OTP } = req.body;
  // `let`: the role is optional at the wire and resolved from the user's own
  // roles below when the client does not assert one (a queue dispatcher must
  // never be made to pretend it is the role-11 queue administrator).
  let roleId = req.body.roleId;
  if (!OTP || (!phoneNumber && !email)) {
    throw new AppError(
      "OTP and identity (phone/email) are required",
      AppError.BAD_REQUEST,
    );
  }
  const conditions = {};
  if (phoneNumber) {
    // Same format-tolerance as registration: +251…, 251… and 0… must all
    // resolve to the single canonical +251… identity stored in Users.
    const variants = phoneNumberVariants(phoneNumber);
    conditions.phoneNumber = variants.length > 1 ? variants : phoneNumber;
  }
  if (email) {
    conditions.email = email;
  }
  const verifyUserExistence = await performJoinSelect({
    baseTable: "Users",
    joins: [
      {
        table: "usersCredential",
        on: "Users.userUniqueId = usersCredential.userUniqueId",
      },
    ],
    conditions,
    limit: 1,
  });
  if (!verifyUserExistence || verifyUserExistence.length === 0) {
    // Unknown identity: burn equivalent hashing work, then return the same
    // generic 401 a wrong OTP produces so the endpoint is not an oracle.
    await burnNonDisclosingOtpWork();
    throw new AppError(GENERIC_OTP_FAILURE_MESSAGE, AppError.UNAUTHORIZED);
  }
  const userRow = verifyUserExistence?.[0];
  if (userRow?.isDeleted || userRow?.userDeletedAt) {
    await burnNonDisclosingOtpWork();
    throw new AppError(GENERIC_OTP_FAILURE_MESSAGE, AppError.UNAUTHORIZED);
  }

  //check if phone from user and phone from database is same (format-agnostic)
  if (phoneNumber && !areSamePhone(userRow?.phoneNumber, phoneNumber)) {
    await burnNonDisclosingOtpWork();
    throw new AppError(GENERIC_OTP_FAILURE_MESSAGE, AppError.UNAUTHORIZED);
  }

  //check if email from user and email from database is same
  if (email && userRow?.email !== email) {
    await burnNonDisclosingOtpWork();
    throw new AppError(GENERIC_OTP_FAILURE_MESSAGE, AppError.UNAUTHORIZED);
  }

  // LOGIN OTP POLICY (CWE-307): lock the credential row for the entire check,
  // then enforce expiry, an escalating lockout, and a hard failed-attempt cap.
  // The dev/test OTP is gated by Config.TEST_OTP_ENABLED (never on in prod)
  // and consumes no attempts.
  const executor = getExecutor();
  const now = currentDate();
  const credential = await lockCredentialForUpdate(
    executor,
    userRow.userUniqueId,
  );
  if (!credential) {
    await burnNonDisclosingOtpWork();
    throw new AppError(GENERIC_OTP_FAILURE_MESSAGE, AppError.UNAUTHORIZED);
  }

  const isTestOtp =
    Config.TEST_OTP_ENABLED &&
    Boolean(Config.TEST.OTP) &&
    String(OTP) === String(Config.TEST.OTP);
  if (!isTestOtp) {
    const lockedUntil = toEatDatetimeString(credential.loginOtpLockedUntil);
    if (lockedUntil && lockedUntil > now) {
      logger.application.securityEvent("otp_verification_blocked_locked", {
        ...securityContext(req),
        lockedUntil,
      });
      throw lockedError(lockedUntil);
    }
    if (lockedUntil && lockedUntil <= now) {
      // Give the account a fresh attempt window once the lockout has elapsed,
      // but keep the escalation level so repeat abuse is punished harder.
      await executor.query(
        `UPDATE usersCredential
         SET loginOtpAttempts = 0, loginOtpLockedUntil = NULL
         WHERE userUniqueId = ?`,
        [userRow.userUniqueId],
      );
      credential.loginOtpAttempts = 0;
    }

    const otpExpiresAt = toEatDatetimeString(credential.loginOtpExpiresAt);
    if (otpExpiresAt && otpExpiresAt <= now) {
      // CWE-204: an unknown identity gets the generic 401 below. Returning a
      // distinct 410/"expired" response here would reveal that the account
      // exists. Burn equivalent hashing work so timing matches too.
      await burnNonDisclosingOtpWork();
      throw new AppError(GENERIC_OTP_FAILURE_MESSAGE, AppError.UNAUTHORIZED);
    }
    const attempts = Number(credential.loginOtpAttempts || 0);
    if (attempts >= DOMAIN.LOGIN_OTP_MAX_ATTEMPTS) {
      return activateLockout({
        executor,
        userUniqueId: userRow.userUniqueId,
        attempts,
        level: credential.loginOtpLockoutLevel,
        now,
        req,
        reason: "stale-attempt-cap",
      });
    }
  }

  const isPhoneVerified = userRow?.isPhoneVerified;
  const isEmailVerified = userRow?.isEmailVerified;
  const savedOTP = credential.sharedOTP;
  const phoneVerificationOTP = credential.phoneVerificationOTP;
  const emailVerificationOTP = credential.emailVerificationOTP;

  /**
   * CHANNEL VALIDATION LOGIC:
   * 1. If an identity (Phone/Email) is ALREADY verified, it matches against the unified 'sharedOTP' (savedOTP).
   * 2. If it is UNVERIFIED, it MUST match its specific verification OTP column.
   * 3. This prevents a user from using an Email OTP to verify an unverified Phone (security integrity).
   */

  // 1. Check which identity the OTP matches
  let phoneMatched = false;
  let emailMatched = false;

  // Verify Phone OTP (if phone is provided)
  if (phoneNumber) {
    const hashToCheck = isPhoneVerified ? savedOTP : phoneVerificationOTP;
    if (hashToCheck) {
      try {
        await verifyPassword({
          hashedPassword: hashToCheck,
          notHashedPassword: String(OTP),
        });
        phoneMatched = true;
      } catch {
        // Log mismatch but don't stop the flow if email might still match
        logger.debug("Phone OTP mismatch");
      }
    }
  }

  // Verify Email OTP (if email is provided AND phone didn't match)
  if (email && !phoneMatched) {
    const hashToCheck = isEmailVerified ? savedOTP : emailVerificationOTP;
    if (hashToCheck) {
      try {
        await verifyPassword({
          hashedPassword: hashToCheck,
          notHashedPassword: String(OTP),
        });
        emailMatched = true;
      } catch {
        logger.debug("Email OTP mismatch");
      }
    }
  }

  // Final check: Throws 401 if neither channel matched
  if (!phoneMatched && !emailMatched) {
    // Fallback: accept the configured test OTP (e.g. 101010).
    // Security: ONLY permitted when the build explicitly enables it
    // (TEST_OTP_ENABLED). In production this stays off so a static code can
    // never authenticate a real account. It is static by design, so it never
    // consumes an attempt (mirrors the delivery OTP flow).
    if (isTestOtp) {
      if (phoneNumber) phoneMatched = true;
      if (email) emailMatched = true;
      logger.info("Test OTP accepted as fallback");
    } else {
      // Atomic, row-locked failure accounting with an escalating lockout.
      // Returned (not thrown) so the counter commits before the error is sent.
      return recordFailedAttempt({
        executor,
        userUniqueId: userRow.userUniqueId,
        attempts: credential.loginOtpAttempts,
        level: credential.loginOtpLockoutLevel,
        now,
        req,
      });
    }
  }

  // 2. Update verification status in the database
  const updateValues = {};
  if (phoneMatched) {
    updateValues.isPhoneVerified = true;
  }
  if (emailMatched) {
    updateValues.isEmailVerified = true;
  }
  if (Object.keys(updateValues).length > 0) {
    await updateData({
      tableName: "Users",
      updateValues,
      conditions: {
        userUniqueId: userRow.userUniqueId,
      },
    });
  }
  // Resolve the role the token is minted for.
  //
  // The requested role is never trusted: it is only ever accepted if a
  // UserRole row proves the user actually holds it. When the client omits
  // roleId (a console that should not assert a role — a queue dispatcher is
  // role 12, not 11) we resolve the user's own single role instead.
  const userRoles = await getData({
    tableName: "UserRole",
    conditions: {
      userUniqueId: userRow.userUniqueId,
    },
  });
  if (!userRoles || userRoles.length === 0) {
    // CWE-204: never disclose role/account state. Every rejection from here on
    // uses the same status and message as a wrong OTP so "user not found in
    // this role" can no longer be used to enumerate accounts or role links.
    logger.application.securityEvent("otp_verification_role_rejected", {
      ...securityContext(req),
      roleId: roleId ? Number(roleId) : null,
      reason: "no-role",
    });
    throw new AppError(GENERIC_OTP_FAILURE_MESSAGE, AppError.UNAUTHORIZED);
  }
  if (!roleId) {
    const roleIds = [...new Set(userRoles.map((row) => row.roleId))];
    if (roleIds.length > 1) {
      logger.application.securityEvent("otp_verification_role_rejected", {
        ...securityContext(req),
        roleId: null,
        reason: "multiple-roles",
      });
      throw new AppError(GENERIC_OTP_FAILURE_MESSAGE, AppError.UNAUTHORIZED);
    }
    roleId = roleIds[0];
  } else if (!userRoles.some((row) => row.roleId === roleId)) {
    logger.application.securityEvent("otp_verification_role_rejected", {
      ...securityContext(req),
      roleId: Number(roleId),
      reason: "role-not-held",
    });
    throw new AppError(GENERIC_OTP_FAILURE_MESSAGE, AppError.UNAUTHORIZED);
  }

  // CWE-613: a correct OTP must not mint a session for a banned role. Checked
  // after the role is proven (so this 403 is not an account-existence oracle)
  // and before createSession(), so no token is ever issued.
  const accessBlock = await getUserRoleAccessBlock(
    userRow.userUniqueId,
    Number(roleId),
  );
  if (accessBlock) {
    if (!isTestOtp) {
      await consumeOtp(executor, userRow.userUniqueId, now);
    }
    logger.application.securityEvent("otp_verification_blocked_banned", {
      ...securityContext(req),
      roleId: Number(roleId),
      banUniqueId: accessBlock.banUniqueId,
      statusId: accessBlock.statusId,
    });
    throw new AppError(
      "This account is suspended or banned. Please contact support.",
      AppError.FORBIDDEN,
    );
  }

  const { sessionUniqueId, refreshToken } = await createSession({
    userUniqueId: userRow.userUniqueId,
    roleId,
    ...clientMetaFromRequest(req),
  });

  const tokenData = createJWT({
    userUniqueId: userRow.userUniqueId,
    fullName: userRow.fullName,
    phoneNumber: userRow.phoneNumber,
    email: userRow.email,
    roleId,
    isPhoneVerified: phoneMatched || !!userRow.isPhoneVerified,
    isEmailVerified: emailMatched || !!userRow.isEmailVerified,
    sessionUniqueId,
  });
  const resData = {
    message: "OTP verified successfully",
    token: tokenData.token,
    // CWE-613: the access token above is short-lived. Mobile apps store this
    // refresh token in the OS secure store and POST it to /api/user/refresh;
    // web apps get it as an HttpOnly cookie instead.
    refreshToken,
    roleId: Number(roleId),
    // verificationStatus: {
    //   phoneVerified: phoneMatched || !!userRow.isPhoneVerified,
    //   emailVerified: emailMatched || !!userRow.isEmailVerified,
    // },
    userData: {
      userId: userRow.userId,
      userUniqueId: userRow.userUniqueId,
      fullName: userRow.fullName,
      phoneNumber: userRow.phoneNumber,
      email: userRow.email,
      isPhoneVerified: phoneMatched || !!userRow.isPhoneVerified,
      isEmailVerified: emailMatched || !!userRow.isEmailVerified,
      userCreatedAt: userRow.userCreatedAt,
      roleId: Number(roleId),
      // SECURITY: Ensure credentials are NEVER leaked
    },
  };
  //if user is driver send PENDING, REJECTED or NOT_SUBMITTED document and vehicle requirement to admin in web socket to communicate driver.
  if (Number(roleId) === usersRoles.driverRoleId) {
    const docReq = await driversDocumentVehicleRequirement({
      ownerUserUniqueId: userRow.userUniqueId,
      user: userRow,
    });
    if (docReq?.message === "error") {
      throw new AppError(
        docReq.error || "Failed to check requirements",
        AppError.INTERNAL_SERVER_ERROR,
      );
    }
    const { unAttachedDocumentTypes, attachedDocumentsByStatus } = docReq;
    if (
      attachedDocumentsByStatus?.PENDING?.length > 0 ||
      attachedDocumentsByStatus?.REJECTED?.length > 0 ||
      unAttachedDocumentTypes?.length > 0
    ) {
      sendSocketIONotificationToAdmin({
        message: {
          ...docReq,
        },
      });
    }
    resData.documentAndVehicleOfDriver = docReq;
  }
  // A successful verification burns the issued code: the hashes are replaced
  // with an unusable hash, the expiry is set to now, and all abuse counters are
  // cleared. The static test OTP is intentionally left alone.
  if (!isTestOtp) {
    await consumeOtp(executor, userRow.userUniqueId, now);
    logger.application.securityEvent("otp_verification_succeeded", {
      ...securityContext(req),
      roleId: Number(roleId),
    });
  }
  return resData;
};

/**
 * Verifies a user's email using a unique UUID token.
 *
 * JUNIOR NOTE: This function does 3 main things:
 * 1. Security Check: Validates the token exists and hasn't expired.
 * 2. Database Update: Marks `isEmailVerified = true` in the `Users` table.
 * 3. Real-time UX: Generates a new JWT with the "Verified" status and pushes it
 *    to the user's phone/web app via Socket.io so they don't have to log in again.
 *
 * @param {string} token - The unique verification token from the email link.
 */

module.exports = {
  verifyUserByOTP,
};
