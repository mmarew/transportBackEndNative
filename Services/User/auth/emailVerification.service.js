"use strict";




const createJWT = require("../../../Utils/CreateJWT");
const { createSession } = require("../../../Utils/SessionRegistry");
const {
  currentDate,
  
} = require("../../../Utils/CurrentDate");


const logger = require("../../../Utils/logger");
const {
  usersRoles
} = require("../../../Utils/ListOfSeedData");
const { SocketUserTypes } = require("../../../Utils/SocketUserTypes");
const AppError = require("../../../Utils/AppError");

const {
  getData,
  
} = require("../../../CRUD/Read/ReadData");
const {
  updateData
} = require("../../../CRUD/Update/Data.update");


const {
  getSocket
} = require("../../../Utils/WsConnectionStore");
const {
  emitMessage
} = require("../../../Utils/WsServerResponder");
const messageTypes = require("../../../Utils/MessageTypes");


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
const verifyEmailByToken = async (token, clientMeta = {}) => {
  if (!token) {
    throw new AppError("Invalid or missing token", AppError.BAD_REQUEST);
  }
  const [credential] = await getData({
    tableName: "usersCredential",
    conditions: {
      emailVerificationToken: token
    }
  });
  if (!credential) {
    throw new AppError("Verification link is invalid or has expired.", AppError.BAD_REQUEST);
  }
  // Use the EAT string from currentDate() and parse it as a local date (without "Z")
  // to ensure it is on the same scale as the database values.
  const now = new Date(currentDate().replace(" ", "T"));
  const expiry = typeof credential.emailVerificationExpiresAt === "string" ? new Date(credential.emailVerificationExpiresAt.replace(" ", "T")) : new Date(credential.emailVerificationExpiresAt);
  if (now > expiry) {
    throw new AppError("Verification link has expired. Please log in again to receive a new one.", AppError.BAD_REQUEST);
  }
  const userUniqueId = credential.userUniqueId;

  // Mark as verified in the main Users table
  await updateData({
    tableName: "Users",
    updateValues: {
      isEmailVerified: true
    },
    conditions: {
      userUniqueId
    }
  });

  // Fetch the user to get their email and phone verification status
  const [userRow] = await getData({
    tableName: "Users",
    conditions: {
      userUniqueId
    }
  });
  const isPhoneVerified = !!userRow?.isPhoneVerified;
  const credentialUpdateValues = {
    emailVerificationToken: null,
    emailVerificationExpiresAt: null
  };
  await updateData({
    tableName: "usersCredential",
    updateValues: credentialUpdateValues,
    conditions: {
      userUniqueId
    }
  });

  // BROADCAST: Send updated token via WebSocket to any active connections
  // JUNIOR NOTE: This is the "Magic" part. We find out if the user is currently
  // online (using their phone number). If they are, we calculate a new security
  // token (JWT) and send it over the websocket. The app receives this and
  // automatically unlocks verified features.
  try {
    const userRoles = await getData({
      tableName: "UserRole",
      conditions: {
        userUniqueId
      }
    });
    if (userRow.phoneNumber && userRoles.length > 0) {
      const cleanedPhone = userRow.phoneNumber.replace(/\//g, "").replace(/\+/g, "");
      for (const ur of userRoles) {
        const roleId = Number(ur.roleId);
        let userType = SocketUserTypes.SHIPPER;
        if (roleId === usersRoles.driverRoleId) {
          userType = SocketUserTypes.DRIVER;
        } else if (roleId === usersRoles.adminRoleId) {
          userType = SocketUserTypes.ADMIN;
        } else if (roleId === usersRoles.supperAdminRoleId) {
          userType = SocketUserTypes.ADMIN;
        }
        const socketId = await getSocket(userType, cleanedPhone);
        if (socketId) {
          // Each delivered token is a real login token, so it needs its own
          // session row; otherwise VerifyToken would reject it as sid-less.
          const { sessionUniqueId, refreshToken } = await createSession({
            userUniqueId,
            roleId,
            ...clientMeta,
          });
          const tokenData = createJWT({
            userUniqueId,
            fullName: userRow.fullName,
            phoneNumber: userRow.phoneNumber,
            email: userRow.email,
            roleId,
            isPhoneVerified: !!userRow.isPhoneVerified,
            isEmailVerified: true,
            sessionUniqueId
          });
          emitMessage({
            socketId,
            eventName: "messages",
            messageDetails: JSON.stringify({
              messageTypes: messageTypes.email_verified_token_update,
              token: tokenData.token,
              refreshToken,
              userType
            })
          });
        }
      }
    }
  } catch (wsError) {
    logger.warn("Failed to broadcast updated token after email verification", {
      userUniqueId,
      error: wsError.message
    });
  }

  //let users get the status immediately as they are verified
  return {
    message: "Email verified",
    data: {
      phoneVerified: isPhoneVerified,
      emailVerified: true
    }
  };
};

/**
 * Handles reporting of misdirected verification emails.
 *
 * JUNIOR NOTE: This is a "Disavowal" flow. If someone receives an email they didn't
 * request, we let them revoke the link. This prevents malicious sign-ups and
 * notifies the original requester (via WebSocket) that their email was rejected.
 *
 * @param {string} token - The token to revoke.
 */

/**
 * Handles reporting of misdirected verification emails.
 *
 * JUNIOR NOTE: This is a "Disavowal" flow. If someone receives an email they didn't
 * request, we let them revoke the link. This prevents malicious sign-ups and
 * notifies the original requester (via WebSocket) that their email was rejected.
 *
 * @param {string} token - The token to revoke.
 */
const reportMisdirectedEmail = async token => {
  if (!token) {
    throw new AppError("Token is required.", AppError.BAD_REQUEST);
  }

  // Find the credential by token
  const [credential] = await getData({
    tableName: "usersCredential",
    conditions: {
      emailVerificationToken: token
    }
  });
  if (!credential) {
    throw new AppError("This report link has already been processed or is invalid.", AppError.BAD_REQUEST);
  }
  const {
    userUniqueId
  } = credential;

  // 1. Immediately revoke the token to stop further attempts
  await updateData({
    tableName: "usersCredential",
    updateValues: {
      emailVerificationToken: null,
      emailVerificationExpiresAt: null
    },
    conditions: {
      userUniqueId
    }
  });

  // 2. Notify the originator via WebSocket if they are online
  const [user] = await getData({
    tableName: "Users",
    conditions: {
      userUniqueId
    }
  });
  if (user && user.phoneNumber) {
    const cleanedPhone = user.phoneNumber.replace(/\+/g, "");
    const roles = [
      SocketUserTypes.SHIPPER,
      SocketUserTypes.DRIVER,
      SocketUserTypes.ADMIN,
    ];
    for (const role of roles) {
      const socketId = await getSocket(role, cleanedPhone);
      if (socketId) {
        try {
          emitMessage({
            socketId,
            eventName: "messages",
            messageDetails: JSON.stringify({
              messageTypes: messageTypes.wrong_email_reported,
              phoneNumber: user.phoneNumber,
              message: "The email address you provided was reported as incorrect by the recipient. Please check for typos and try again."
            })
          });
        } catch (wsError) {
          logger.warn("Failed to send WebSocket notification for misdirected email", {
            userUniqueId,
            error: wsError.message
          });
        }
      }
    }
  }
  return {
    status: "success",
    message: "Report processed successfully. The link has been revoked."
  };
};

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

module.exports = {
  verifyEmailByToken,
  reportMisdirectedEmail
};
