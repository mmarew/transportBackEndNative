"use strict";

const Config = require("../../../Utils/Config");
const jwt = require("jsonwebtoken");

const createJWT = require("../../../Utils/CreateJWT");
const { createSession } = require("../../../Utils/SessionRegistry");





const AppError = require("../../../Utils/AppError");

const {
  
  performJoinSelect
} = require("../../../CRUD/Read/ReadData");
const {
  updateData
} = require("../../../CRUD/Update/Data.update");







/**
 * Generates a short-lived JWT for phone verification.
 *
 * JUNIOR NOTE: Using a JWT for verification links is safe because it's
 * cryptographically signed and self-contained (no extra DB columns needed).
 *
 * @param {string} userUniqueId
 * @param {string} phoneNumber
 * @returns {string} Signed JWT.
 */
const generatePhoneVerificationToken = (userUniqueId, phoneNumber) => {
  return jwt.sign({
    userUniqueId,
    phoneNumber,
    purpose: "phone_verification"
  }, Config.SECRET_KEY, {
    expiresIn: "15m"
  });
};

/**
 * Verifies a user's phone number using a JWT token.
 *
 * JUNIOR NOTE: This function decodes the token, checks the user identity,
 * and marks them as verified. Unlike email verification, we don't send
 * a new login token here because the user was forced to logout for security.
 *
 * @param {string} token - The signed JWT from the SMS link.
 */

/**
 * Verifies a user's phone number using a JWT token.
 *
 * JUNIOR NOTE: This function decodes the token, checks the user identity,
 * and marks them as verified. Unlike email verification, we don't send
 * a new login token here because the user was forced to logout for security.
 *
 * @param {string} token - The signed JWT from the SMS link.
 */
const verifyPhoneByToken = async (token, clientMeta = {}) => {
  if (!token) {
    throw new AppError("Verification token is required", AppError.BAD_REQUEST);
  }
  try {
    const decoded = jwt.verify(token, Config.SECRET_KEY);
    if (decoded.purpose !== "phone_verification") {
      throw new AppError("Invalid token purpose", AppError.BAD_REQUEST);
    }
    const {
      userUniqueId,
      phoneNumber
    } = decoded;

    // 1. Mark as verified in the main Users table
    await updateData({
      tableName: "Users",
      updateValues: {
        isPhoneVerified: true
      },
      conditions: {
        userUniqueId
      }
    });

    // 2. Clear out any old OTPs for this user
    await updateData({
      tableName: "usersCredential",
      updateValues: {
        phoneVerificationOTP: null
      },
      conditions: {
        userUniqueId
      }
    });

    // 3. Get Full User Data for JWT (Industry UX - Auto Login)
    // JUNIOR NOTE: To log the user in automatically after verification, we need
    // to fetch their role and identity to generate a fresh security token (JWT).
    const userDataRows = await performJoinSelect({
      baseTable: "Users",
      joins: [
        {
          table: "UserRole",
          on: "Users.userUniqueId = UserRole.userUniqueId",
        },
      ],
      conditions: {
        "Users.userUniqueId": userUniqueId,
      },
    });
    if (!userDataRows || userDataRows.length === 0) {
      throw new AppError("User not found after verification", AppError.NOT_FOUND);
    }
    const userData = userDataRows[0];
    const { sessionUniqueId, refreshToken } = await createSession({
      userUniqueId: userData.userUniqueId,
      roleId: userData.roleId,
      ...clientMeta,
    });
    const {
      token: loginToken
    } = createJWT({ ...userData, sessionUniqueId });
    return {
      message: "Phone verified",
      data: {
        phoneNumber,
        isPhoneVerified: true,
        user: userData
      },
      token: loginToken,
      refreshToken,
      roleId: Number(userData.roleId)
    };
  } catch (err) {
    if (err.name === "TokenExpiredError") {
      throw new AppError("Verification link has expired. Please try again.", AppError.BAD_REQUEST);
    }
    throw new AppError("Invalid verification link.", AppError.BAD_REQUEST);
  }
};

module.exports = {
  generatePhoneVerificationToken,
  verifyPhoneByToken
};
