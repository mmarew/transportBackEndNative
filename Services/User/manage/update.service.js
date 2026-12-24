"use strict";

const {
  pool
} = require("../../../Middleware/Database.config");
const {
  getData
} = require("../../../CRUD/Read/ReadData");
const {
  updateData
} = require("../../../CRUD/Update/Data.update");
const {
  currentDate,
  addHours,
  addMinutes
} = require("../../../Utils/CurrentDate");


const AppError = require("../../../Utils/AppError");
const { DOMAIN } = require("../../../Utils/Constants");

const {
  
  
  usersRolesList
} = require("../../../Utils/ListOfSeedData");
const createJWT = require("../../../Utils/CreateJWT");
const { createSession } = require("../../../Utils/SessionRegistry");
const {
  isPlaceholderEmail,
  getPlaceholderEmail
} = require("../../../Utils/GetPlaceholderEmail");
const generateOTP = require("../../../Utils/GenerateOTP");
const bcrypt = require("bcryptjs");
const {
  v4: uuidv4
} = require("uuid");
const {
  recordUserProfileChanges
} = require("../../../Utils/UserProfileHistory");

const updateUser = async (body, clientMeta = {}) => {
  // `roleId` is resolved by the controller from UserRole for the target account;
  // it is never taken from the request body, so the JWT minted below can only
  // carry the role the database says the account has. `statusId` is read from
  // the stored user for the same reason.
  const {
    userUniqueId,
    fullName,
    phoneNumber,
    email,
    roleId,
    roleIdFromToken
  } = body;

  // Validate required field
  if (!userUniqueId) {
    throw new AppError("userUniqueId is required", AppError.BAD_REQUEST);
  }

  // Defence in depth (CWE-639): the route middleware authorises the request
  // first, and the service re-checks so no other caller path can edit another
  // account. Owners update themselves; admins and super admins may update
  // anyone. Anything else is refused before any row is touched.
  const isSelfRequest = userUniqueId === body.userUniqueIdFromToken;
  const isAdminRequest =
    roleIdFromToken === usersRolesList?.admin?.roleId ||
    roleIdFromToken === usersRolesList?.supperAdmin?.roleId;
  if (isSelfRequest) {
    // Owner editing their own profile — allowed to continue.
  } else if (isAdminRequest) {
    // Admin editing another account — allowed to continue.
  } else {
    throw new AppError("You can only update your own profile", AppError.FORBIDDEN);
  }
  // Fetch current user details to compare contact info
  const [currentUser] = await getData({
    tableName: "Users",
    conditions: {
      userUniqueId
    }
  });
  if (!currentUser) {
    throw new AppError("User not found", AppError.NOT_FOUND);
  }

  // 1. Security Check: Block drivers from self-updating (INSA Compliance).
  // One narrow exception: a driver created by /api/user/loginUser has no name
  // yet; allow inserting only `fullName` once so the driver app can complete
  // the account with the name the driver enters after OTP verification.
  const userRoles = await getData({
    tableName: "UserRole",
    conditions: {
      userUniqueId
    }
  });
  const isDriver = userRoles?.some(role => role.roleId === usersRolesList?.driver?.roleId);
  const isRequesterAdmin = [usersRolesList?.admin?.roleId, usersRolesList?.supperAdmin?.roleId].includes(roleIdFromToken);
  // Controller forwards only whitelisted profile fields plus server-owned ids.
  const driverNameOnlyFields = new Set([
    "fullName",
    "userUniqueId",
    "userUniqueIdFromToken",
    "roleIdFromToken",
    "roleId",
  ]);
  const isFirstTimeNameInsertion =
    isSelfRequest &&
    (!currentUser.fullName || !String(currentUser.fullName).trim()) &&
    typeof fullName === "string" &&
    !!fullName.trim() &&
    Object.keys(body).every(key => driverNameOnlyFields.has(key));
  if (isDriver && !isRequesterAdmin && !isFirstTimeNameInsertion) {
    throw new AppError("Dear user, you are a driver and cannot update your own profile for security reasons. Please contact an admin for assistance.", AppError.FORBIDDEN);
  }
  const updateValues = {};
  const errors = [];

  // Check if email is reserved by another user
  if (email !== undefined && email !== null) {
    // Explicit empty string clears the user's email
    if (email === "") {
      const usersWithEmptyEmail = await getData({
        tableName: "Users",
        conditions: {
          email: ""
        }
      });
      if (usersWithEmptyEmail?.some(u => u.userUniqueId !== userUniqueId)) {
        errors.push("Email already exists");
      } else {
        updateValues.email = "";
      }
    } else if (!isPlaceholderEmail(email)) {
      const userDataByEmail = await getData({
        tableName: "Users",
        conditions: {
          email
        }
      });
      if (userDataByEmail?.length > 0) {
        const savedEmail = userDataByEmail?.[0].email;
        const isSavedEmailPlaceholder = isPlaceholderEmail(savedEmail);
        //if email is provided and previously savedEmail is placeholder but current email is not placeholder, then update the email
        if (isSavedEmailPlaceholder) {
          updateValues.email = email;
        }
        // Check if the found user is different from the current user
        if (userDataByEmail?.[0].userUniqueId !== userUniqueId) {
          errors.push("Email already exists");
        } else {
          // Same user, can update email
          updateValues.email = email;
        }
      } else {
        // Email doesn't exist in the system, can update
        updateValues.email = email;
      }
    }
  }

  // Check if phone number is reserved by another user
  if (phoneNumber) {
    const userDataByPhoneNumber = await getData({
      tableName: "Users",
      conditions: {
        phoneNumber
      }
    });
    if (userDataByPhoneNumber?.length > 0) {
      //check if email is placeHolder
      const savedEmail = userDataByPhoneNumber?.[0].email;
      const isSavedEmailPlaceholder = isPlaceholderEmail(savedEmail);
      //if email is provided and previously savedEmail is placeholder but current email is not placeholder, then update the email
      if (email && isSavedEmailPlaceholder && !isPlaceholderEmail(email)) {
        updateValues.email = email;
      } else if (isSavedEmailPlaceholder) {
        // if savedEmail is placeholder and email is not provided, create new placeholder email and update it
        const newPlaceholderEmail = getPlaceholderEmail(phoneNumber);
        updateValues.email = newPlaceholderEmail;
      }

      // Check if the found user is different from the current user
      if (userDataByPhoneNumber?.[0].userUniqueId !== userUniqueId) {
        errors.push("Phone number already exists");
      } else {
        // Same user, can update phone number
        updateValues.phoneNumber = phoneNumber;

        // SYNC PLACEHOLDER EMAIL: If current email is a placeholder, update it to match new phone
        if (isPlaceholderEmail(currentUser.email)) {
          updateValues.email = getPlaceholderEmail(phoneNumber);
        }
      }
    } else {
      // Phone number doesn't exist in the system, can update
      updateValues.phoneNumber = phoneNumber;

      // SYNC PLACEHOLDER EMAIL: If current email is a placeholder, update it to match new phone
      if (isPlaceholderEmail(currentUser.email)) {
        updateValues.email = getPlaceholderEmail(phoneNumber);
      }
    }
  }

  // Return errors if any
  if (errors.length > 0) {
    throw new AppError(errors.join(", "), AppError.CONFLICT);
  }

  // Optional fields for update
  if (fullName) {
    updateValues.fullName = fullName;
  }
  const deferredOTP = {};

  // Reset verification flags and generate new credentials if contact info has changed
  if (updateValues.email && updateValues.email !== currentUser.email) {
    updateValues.isEmailVerified = 0;
    const emailVerificationToken = uuidv4();
    const emailVerificationExpiresAt = addHours(currentDate(), DOMAIN.EMAIL_VERIFICATION_EXPIRY_HOURS); // 2 hours expiry
    deferredOTP.emailVerificationToken = emailVerificationToken;
    await updateData({
      tableName: "usersCredential",
      updateValues: {
        emailVerificationToken,
        emailVerificationExpiresAt
        // We don't reset emailVerificationOTP here because it's for verified status normally
      },
      conditions: {
        userUniqueId
      }
    });
  }
  if (updateValues.phoneNumber && updateValues.phoneNumber !== currentUser.phoneNumber) {
    updateValues.isPhoneVerified = 0;
    const phoneVerificationOTP = generateOTP();
    const hashedPhoneVerificationOTP = await bcrypt.hash(String(phoneVerificationOTP), DOMAIN.BCRYPT_SALT_ROUNDS);
    deferredOTP.phoneVerificationOTP = phoneVerificationOTP;
    await updateData({
      tableName: "usersCredential",
      updateValues: {
        phoneVerificationOTP: hashedPhoneVerificationOTP,
        // OTP hardening: refresh the TTL and attempt counter together with the
        // code (enforced in auth/otp.service.js verifyUserByOTP).
        loginOtpExpiresAt: addMinutes(currentDate(), DOMAIN.LOGIN_OTP_TTL_MINUTES),
        loginOtpAttempts: 0
      },
      conditions: {
        userUniqueId
      }
    });
    // For security, changing a phone number MUST force a logout of the current session
    deferredOTP.forceLogout = true;
  }

  // Update the user's information if there are any fields to update
  if (Object.keys(updateValues).length > 0) {
    const updateUserResult = await updateData({
      tableName: "Users",
      updateValues,
      conditions: {
        userUniqueId
      }
    });
    if (updateUserResult.affectedRows <= 0) {
      throw new AppError("Failed to update user details", AppError.INTERNAL_SERVER_ERROR);
    }

    // Write one history row per field that actually changed
    await recordUserProfileChanges({
      userUniqueId,
      oldData: currentUser,
      newData: updateValues,
      // The audit row records who acted: the caller for an admin edit, and the
      // account itself for a self-service update.
      changedBy: body.userUniqueIdFromToken || userUniqueId,
    });
  }

  // Fetch the latest user info to get verification flags and mandatory fields for JWT
  const [updatedUser] = await getData({
    tableName: "Users",
    conditions: {
      userUniqueId
    }
  });

  // Also catch the role from UserRole if not provided in body
  let effectiveRoleId = roleId;
  if (!effectiveRoleId) {
    const roles = await getData({
      tableName: "UserRole",
      conditions: {
        userUniqueId
      }
    });
    effectiveRoleId = roles?.[0]?.roleId;
  }

  // Create new token with updated information.
  //
  // A phone change leaves the NEW number unverified, and the controller throws
  // this token away in that case; creating a session for it would leave an
  // unusable row behind. Only mint a session when the returned token can
  // actually authenticate.
  let sessionUniqueId;
  let refreshToken;
  if (effectiveRoleId && updatedUser?.isPhoneVerified) {
    ({ sessionUniqueId, refreshToken } = await createSession({
      userUniqueId,
      roleId: effectiveRoleId,
      ...clientMeta,
    }));
  }

  const tokenData = createJWT({
    userUniqueId,
    fullName: fullName || updatedUser?.fullName,
    phoneNumber: phoneNumber || updatedUser?.phoneNumber,
    email: email || updatedUser?.email,
    roleId: effectiveRoleId,
    statusId: updatedUser?.statusId,
    isPhoneVerified: !!updatedUser?.isPhoneVerified,
    isEmailVerified: !!updatedUser?.isEmailVerified,
    sessionUniqueId
  });
  if (tokenData.message === "error") {
    throw new AppError(tokenData.error || "Token creation failed", AppError.INTERNAL_SERVER_ERROR);
  }
  return {
    token: tokenData.token,
    refreshToken,
    roleId: effectiveRoleId,
    message: "User updated",
    data: updatedUser,
    deferredOTP // Return OTP/Token for controller to send
  };
};

module.exports = {
  updateUser
};
