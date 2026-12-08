"use strict";

const generateOTP = require("../../../Utils/GenerateOTP");

const { currentDate, addHours, addMinutes } = require("../../../Utils/CurrentDate");
const { DOMAIN } = require("../../../Utils/Constants");
const bcrypt = require("bcryptjs");

const AppError = require("../../../Utils/AppError");

const { getData, performJoinSelect } = require("../../../CRUD/Read/ReadData");
const { updateData } = require("../../../CRUD/Update/Data.update");
const { insertData } = require("../../../CRUD/Create/CreateData");
const { v4: uuidv4 } = require("uuid");
const { phoneNumberVariants } = require("../../../Utils/PhoneNumber");
const { getUserRoleAccessBlock } = require("../../../Utils/UserAccessState");

let registryService;

// CWE-204: the login response must be identical whether or not the supplied
// identity exists, is deleted, or holds the requested role. The only success
// signal is this generic message; account data is passed internally to the
// controller for OTP delivery and is never serialized to the client.
const GENERIC_LOGIN_MESSAGE =
  "If an account exists for the supplied identity, a verification code has been sent.";
// Constant toast/detail text consumed by existing web clients. It carries no
// account state, so it is safe to return for every identity.
const GENERIC_LOGIN_MESSAGE_DETAIL = "Verification code request received.";

// Equalize the CPU cost of the "no usable account" path with the bcrypt work
// performed for a real login so response timing does not reveal account state.
const performNonDisclosingLoginWork = () =>
  bcrypt.hash(String(generateOTP()), DOMAIN.BCRYPT_SALT_ROUNDS);

const handleExistingUser = async ({
  requestedFrom,
  user,
  roleId,
  statusId,
  userRoleStatusDescription = "no description",
}) => {
  if (!registryService) {
    registryService = require("../User.registry.service");
  }
  const userUniqueId = user.userUniqueId;
  if (!userUniqueId) {
    throw new AppError("wrong user data", AppError.BAD_REQUEST);
  }

  // 3. Separate Identity Verification (OTP or Link Generation)
  const isPhoneVerified = !!user.isPhoneVerified;
  const isEmailVerified = !!user.isEmailVerified;

  // OPTIMIZATION: Skip redundant status updates if this is a standard login
  const pendingOperations = [
    getData({
      tableName: "usersCredential",
      conditions: {
        userUniqueId,
      },
    }),
  ];

  // Manage User Role and Status initialization/updates
  // JUNIOR NOTE: We delegate this to a single point to ensure consistency.
  // handleUserRoleStatus performs its own existence checks to avoid redundant DB writes.
  pendingOperations.push(
    registryService.handleUserRoleStatus(
      userUniqueId,
      roleId,
      statusId,
      userRoleStatusDescription,
    ),
  );
  const [savedCredentialRows] = await Promise.all(pendingOperations);
  const savedCredential = savedCredentialRows?.[0] || {};

  /**
   * HYBRID CHANNEL LOGIC:
   * To prevent "channel leakage", we ensure OTPs are dedicated to
   * their specific communication channels.
   *
   * 1. Phone Logic:
   *    - Unverified: Gets phoneVerificationOTP (SMS).
   *    - Verified: Gets shared login OTP (SMS).
   *
   * 2. Email Logic:
   *    - Unverified: Gets a Verification Link (UUID).
   *    - Verified: Gets shared login OTP (Email).
   *
   * 3. Admin Assignment:
   *    - Gets a specialized Welcome Message (SMS + Email).
   */
  // Rule 3: Use Legacy OTP if both verified, otherwise generate primary session OTP
  const OTP = generateOTP();

  /**
   * 1. Phone Logic: If phoneNumber is unverified, it gets a unique phoneVerificationOTP (SMS).
   *    If already verified, it uses the shared login OTP.
   */
  let phoneVerificationOTP = isPhoneVerified ? OTP : generateOTP();

  /**
   * 2. Email Logic: If email is unverified, it focuses on the Verification Link.
   *    If verified, it uses the shared login OTP.
   */
  let emailVerificationToken = savedCredential.emailVerificationToken;
  let emailVerificationExpiresAt = savedCredential.emailVerificationExpiresAt;
  if (!isEmailVerified) {
    // If link is missing or expired, generate a new one
    const parseDate = (d) => {
      if (d instanceof Date) {
        return d;
      }
      return new Date(String(d).replace(" ", "T") + "Z");
    };
    const isExpired =
      emailVerificationExpiresAt &&
      parseDate(emailVerificationExpiresAt) < parseDate(currentDate());
    if (!emailVerificationToken || isExpired) {
      emailVerificationToken = uuidv4();
      emailVerificationExpiresAt = addHours(currentDate(), DOMAIN.EMAIL_VERIFICATION_EXPIRY_HOURS);
    }
  }

  // OPTIMIZATION: Parallelize CPU-intensive bcrypt hashing to unblock the event loop
  const hashingPromises = [bcrypt.hash(String(OTP), DOMAIN.BCRYPT_SALT_ROUNDS)];
  if (!isPhoneVerified) {
    hashingPromises.push(bcrypt.hash(String(phoneVerificationOTP), DOMAIN.BCRYPT_SALT_ROUNDS));
  }
  const hashedResults = await Promise.all(hashingPromises);
  const hashedOTP = hashedResults[0];
  const hashedPhoneVerificationOTP = isPhoneVerified
    ? hashedOTP
    : hashedResults[1];
  const hashedEmailVerificationOTP = isEmailVerified ? hashedOTP : null;
  const credentialValues = {
    phoneVerificationOTP: hashedPhoneVerificationOTP,
    emailVerificationOTP: hashedEmailVerificationOTP,
    sharedOTP: hashedOTP,
    // OTP hardening: the 6-digit code carries a short TTL and a fresh
    // failed-attempt counter (enforced in otp.service.js verifyUserByOTP).
    loginOtpExpiresAt: addMinutes(currentDate(), DOMAIN.LOGIN_OTP_TTL_MINUTES),
    loginOtpAttempts: 0,
    // Legacy
    emailVerificationToken,
    emailVerificationExpiresAt,
  };
  if (!savedCredential.credentialUniqueId) {
    await insertData({
      tableName: "usersCredential",
      colAndVal: {
        credentialUniqueId: uuidv4(),
        userUniqueId,
        ...credentialValues,
        hashedPassword: hashedPhoneVerificationOTP,
        usersCredentialCreatedAt: currentDate(),
      },
    });
  } else {
    await updateData({
      tableName: "usersCredential",
      updateValues: credentialValues,
      conditions: {
        userUniqueId,
      },
    });
  }
  const publicUserProfile = {
    userId: user.userId,
    userUniqueId: user.userUniqueId,
    fullName: user.fullName,
    phoneNumber: user.phoneNumber,
    email: user.email,
    isPhoneVerified,
    isEmailVerified,
    userCreatedAt: user.userCreatedAt,
  };
  if (requestedFrom === "street") {
    // SECURITY: Still use explicit extraction even for street entry
    return {
      message: "Login successful",
      data: publicUserProfile,
    };
  }
  return {
    message: "OTP sent successfully",
    data: publicUserProfile,
    messageDetail: "Verification data generated (Deferred)",
    // Deferred delivery payload for the controller: the plaintext OTPs are
    // consumed by sendSms/sendEmail AFTER the transaction commits and are
    // deleted before the response reaches the client (never leaked).
    deferredOTP: {
      phoneVerificationOTP,
      ...(isEmailVerified ? { emailVerificationOTP: OTP } : {}),
      emailVerificationToken,
    },
  };
};

const loginUser = async (phoneNumber, roleId, email = null) => {
  // roleId is OPTIONAL. When a client states it we only use it to select which
  // of the account's roles to prepare a code for; it is never used as a query
  // filter because "user exists but not in this role" would disclose account
  // existence (CWE-204). The JWT is still minted only for a role the user
  // actually holds — see otp.service.js verifyUserByOTP.

  // Check if at least one identity is provided. Shape validation is handled by
  // Joi at the route; this guard only protects direct service callers and is
  // independent of whether the identity is registered.
  if (!phoneNumber?.trim() && !email?.trim()) {
    throw new AppError("Phone number or email address is required.", AppError.BAD_REQUEST);
  }

  const requestedRoleId =
    roleId === undefined ||
    roleId === null ||
    roleId === "" ||
    Number.isNaN(Number(roleId))
      ? null
      : Number(roleId);

  // PERFORMANCE FIX: Use exact match on indexed columns instead of wildcard search
  const identityConditions = phoneNumber
    ? {
        // Same format-tolerance as registration: +251…, 251… and 0… all
        // resolve to the single canonical +251… identity stored in Users.
        "Users.phoneNumber": (() => {
          const variants = phoneNumberVariants(phoneNumber);
          return variants.length > 1 ? variants : phoneNumber;
        })(),
      }
    : {
        "Users.email": email,
      };

  const userDataResult = await performJoinSelect({
    baseTable: "Users",
    joins: [
      {
        table: "UserRole",
        on: "Users.userUniqueId = UserRole.userUniqueId AND UserRole.userRoleDeletedAt IS NULL",
      },
      {
        table: "UserRoleStatusCurrent",
        on: "UserRole.userRoleId = UserRoleStatusCurrent.userRoleId",
      },
    ],
    conditions: identityConditions,
  });

  const userRows = userDataResult || [];
  const userData = userRows[0];
  const roleEntry = requestedRoleId
    ? userRows.find((row) => Number(row.roleId) === requestedRoleId)
    : userRows.find((row) => row?.roleId !== null && row?.roleId !== undefined);

  // Deleted accounts, unknown identities and role mismatches all take the same
  // path: burn equivalent CPU, send nothing, and return the generic message.
  if (!userData || userData.isDeleted || userData.userDeletedAt || !roleEntry) {
    await performNonDisclosingLoginWork();
    return {
      message: GENERIC_LOGIN_MESSAGE,
      messageDetail: GENERIC_LOGIN_MESSAGE_DETAIL,
    };
  }

  // CWE-613: banned/suspended roles must not receive a fresh OTP (and, once
  // verifyUserByOTP runs, must not receive a session). Keep the response
  // identical to every other non-usable account so login remains a
  // non-disclosure oracle (CWE-204).
  const accessBlock = await getUserRoleAccessBlock(
    userData.userUniqueId,
    Number(roleEntry.roleId),
  );
  if (accessBlock) {
    await performNonDisclosingLoginWork();
    return {
      message: GENERIC_LOGIN_MESSAGE,
      messageDetail: GENERIC_LOGIN_MESSAGE_DETAIL,
    };
  }

  const result = await handleExistingUser({
    requestedFrom: "user",
    user: userData,
    email: email || userData.email,
    // Use provided email to potentially upgrade placeholder
    roleId: Number(roleEntry.roleId),
    statusId: roleEntry.statusId,
  });

  return {
    message: GENERIC_LOGIN_MESSAGE,
    messageDetail: GENERIC_LOGIN_MESSAGE_DETAIL,
    // Internal-only payload consumed by the controller to dispatch the OTP.
    // The controller removes it before the HTTP response is serialized.
    deliveryData: result.data,
    deferredOTP: result.deferredOTP,
  };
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
 * @param {number} req.body.roleId - The requested role to log into.
 * @returns {Promise<Object>} An object containing the JWT token, success message, and exact `verificationStatus` flags.
 * @throws {AppError} 401 Unauthorized if OTP doesn't match; 404 if user not found; 403 if deleted.
 */

module.exports = {
  handleExistingUser,
  loginUser,
};
