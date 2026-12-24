const { getData, performJoinSelect } = require("../CRUD/Read/ReadData");
const { pool } = require("./Database.config");
const AppError = require("../Utils/AppError");
const { usersRolesList, USER_STATUS } = require("../Utils/ListOfSeedData");
const logger = require("../Utils/logger");

// Verify if the user is an Admin and is in an active status
const verifyAdminsIdentity = async (req, res, next) => {
  try {
    const userUniqueId = req?.user?.userUniqueId;

    const sql = `SELECT * FROM UserRole WHERE userUniqueId = ? AND (roleId = ? OR roleId = ?)`;
    const [userRole] = await pool.query(sql, [
      userUniqueId,
      usersRolesList.admin.roleId,
      usersRolesList.supperAdmin.roleId,
    ]);
    if (!userRole?.length) {
      throw new AppError("User admin role not found", AppError.UNAUTHORIZED);
    }
    req.userRole = userRole;

    // Step 3: Check if the Admin is in an active status
    const adminRole = userRole[0];
    const userRoleStatus = await performJoinSelect({
      baseTable: "UserRoleStatusCurrent",
      joins: [
        {
          table: "Statuses",
          on: "Statuses.statusId = UserRoleStatusCurrent.statusId",
        },
      ],
      conditions: {
        "UserRoleStatusCurrent.userRoleId": adminRole.userRoleId,
      },
      orderBy: "userRoleStatusCreatedAt",
      orderDirection: "DESC",
      limit: 1,
    });

    if (userRoleStatus.length === 0) {
      throw new AppError("Admin's user role status not found", AppError.UNAUTHORIZED);
    }
    req.userRoleStatus = userRoleStatus;

    // Step 4: Check if the Admin is in Active status
    const statusId = userRoleStatus[0]?.statusId;
    if (statusId !== USER_STATUS.ACTIVE) {
      throw new AppError("Admin in inactive status", AppError.FORBIDDEN);
    }

    next();
  } catch (error) {
    next(error);
  }
};

// Verify if the user is a Driver and is in an active status
const verifyDriversIdentity = async (req, res, next) => {
  try {
    const userUniqueId = req?.user?.userUniqueId;
    // Step 2: Verify if the user has a Driver role
    const userRoles = await getData({
      tableName: "UserRole",
      conditions: { userUniqueId, roleId: usersRolesList.driver.roleId }, // 2 indicates the Driver role
    });

    if (!userRoles?.length) {
      throw new AppError("Sorry, you are not a valid driver.", AppError.UNAUTHORIZED);
    }
    req.userRole = userRoles[0];

    // Step 3: Check if the Driver is in an active status
    const driverRole = userRoles[0];
    const userRoleStatus = await performJoinSelect({
      baseTable: "UserRoleStatusCurrent",
      joins: [
        {
          table: "Statuses",
          on: "Statuses.statusId = UserRoleStatusCurrent.statusId",
        },
      ],
      conditions: {
        "UserRoleStatusCurrent.userRoleId": driverRole.userRoleId,
      },
    });
    if (userRoleStatus.length === 0) {
      throw new AppError("User role status of driver not found", AppError.UNAUTHORIZED);
    }
    req.userRoleStatus = userRoleStatus[0];
    const statusId = userRoleStatus[0]?.statusId;
    if (process.env.DEBUG_TEST) {
      logger.debug(
        "@verifyDriversIdentity statusId:",
        statusId,
        "data:",
        userRoleStatus[0],
      );
    }
    if (statusId !== USER_STATUS.ACTIVE) {
      throw new AppError("Driver in inactive status", AppError.FORBIDDEN);
    }

    next();
  } catch (error) {
    next(error);
  }
};

const UPDATE_USER_PROFILE_FIELDS = [
  "fullName",
  "email",
  "phoneNumber",
  "profilePhotoTypeId",
  "ProfilePhotoDescription",
  "ProfilePhotoExpirationDate",
  "attachedDocumentUniqueId",
];

const hasProfileFieldsOtherThanName = (body = {}) =>
  UPDATE_USER_PROFILE_FIELDS.some(
    (field) =>
      field !== "fullName" &&
      body[field] !== undefined &&
      body[field] !== null &&
      body[field] !== "",
  );

// Verify if the user is NOT a Driver
const verifyIfOperationIsAllowedByUserDriver = async (req, res, next) => {
  try {
    const user = req?.user;
    const userUniqueId = user?.userUniqueId;
    const roleId = user?.roleId;
    const fullUrl = req.originalUrl;

    const userRoles = await getData({
      tableName: "UserRole",
      conditions: { userUniqueId, roleId },
    });

    // If user has driver role (roleId 2), restrict self-service profile edits.
    // The single exception is first-time name insertion for an account created
    // without a name by /api/user/loginUser: the driver app checks whether the
    // name exists and, if not, submits only `fullName` to
    // PUT /api/user/updateUser/:userUniqueId (or /self).
    if (userRoles?.some((r) => r.roleId === usersRolesList.driver.roleId)) {
      const targetParam = req?.params?.ownerUserUniqueId;
      const isSelfProfileUpdate =
        fullUrl === "/api/user/updateUser/self" ||
        targetParam === "self" ||
        targetParam === userUniqueId;

      if (isSelfProfileUpdate) {
        const [currentUser] = await getData({
          tableName: "Users",
          conditions: { userUniqueId },
          limit: 1,
        });
        const nameIsMissing =
          !currentUser?.fullName || !String(currentUser.fullName).trim();
        const onlyInsertingName =
          typeof req.body?.fullName === "string" &&
          !!req.body.fullName.trim() &&
          !hasProfileFieldsOtherThanName(req.body);

        if (nameIsMissing && onlyInsertingName) {
          return next();
        }
        throw new AppError("This action is not allowed for drivers.", AppError.FORBIDDEN);
      }
    }

    next();
  } catch (error) {
    next(error);
  }
};

// Verify if the user is a Shipper and is in an active status
const verifyShippersIdentity = async (req, res, next) => {
  try {
    const userUniqueId = req?.user.userUniqueId;

    // Step 2: Verify if the user has a Shipper role
    const userRole = await getData({
      tableName: "UserRole",
      conditions: { userUniqueId, roleId: usersRolesList.shipper.roleId }, // 1 indicates the Shipper role
    });

    if (!userRole?.length) {
      throw new AppError("User shipper role not found", AppError.UNAUTHORIZED);
    }
    req.userRole = userRole;

    // Step 3: Check if the Shipper is in an active status (join UserRole so we always use shipper role's status)
    const shipperRole = userRole[0];
    const userRoleStatus = await performJoinSelect({
      baseTable: "UserRoleStatusCurrent",
      joins: [
        {
          table: "Statuses",
          on: "Statuses.statusId = UserRoleStatusCurrent.statusId",
        },
        {
          table: "UserRole",
          on: "UserRole.userRoleId = UserRoleStatusCurrent.userRoleId",
        },
      ],
      conditions: {
        "UserRoleStatusCurrent.userRoleId": shipperRole.userRoleId,
        "UserRole.roleId": usersRolesList.shipper.roleId, // ensure we use shipper role's status, not driver's
      },
      orderBy: "userRoleStatusCreatedAt",
      orderDirection: "DESC",
      limit: 12,
    });
    logger.debug("@userRoleStatus", userRoleStatus);

    if (userRoleStatus.length === 0) {
      throw new AppError("User shipper role status not found", AppError.UNAUTHORIZED);
    }
    req.userRoleStatus = userRoleStatus;
    const statusId = userRoleStatus[0]?.statusId;
    if (statusId !== USER_STATUS.ACTIVE) {
      throw new AppError(
        `Shipper in inactive status (statusId: ${statusId}). Shippers should have statusId 1 (active).`,
        AppError.FORBIDDEN,
      );
    }

    next();
  } catch (error) {
    next(error);
  }
};

// Verify if user is cancelling their own request OR is admin/super admin
const verifyCancelShipperRequestAuthorization = async (req, res, next) => {
  try {
    const { userUniqueId: requestingUserUniqueId, roleId } = req?.user ?? {};
    let targetUserUniqueId = req?.params?.userUniqueId;

    if (!requestingUserUniqueId) {
      throw new AppError("User not authenticated", AppError.UNAUTHORIZED);
    }

    if (!targetUserUniqueId) {
      throw new AppError("userUniqueId parameter is required", AppError.BAD_REQUEST);
    }

    // Handle "self" - replace with actual userUniqueId from token
    if (targetUserUniqueId === "self") {
      targetUserUniqueId = requestingUserUniqueId;
    }

    // Check if user is cancelling their own request
    if (requestingUserUniqueId === targetUserUniqueId) {
      return next();
    }

    // Check if user is admin (role 3), super admin (role 6), or queue org
    // admin (role 11) from token. Queue org admins cancel queue-dispatch
    // orders through the same whole-job cancel path (→ cancelledByAdmin).
    const isAdmin =
      roleId === usersRolesList.admin.roleId ||
      roleId === usersRolesList.supperAdmin.roleId ||
      roleId === usersRolesList.queueOrgAdmin.roleId;
    if (isAdmin) {
      return next();
    }

    // If we reach here, user is not owner and not admin - deny access
    throw new AppError(
      "Unauthorized: You can only cancel your own requests or must be an admin/super admin",
      AppError.FORBIDDEN,
    );
  } catch (error) {
    next(error);
  }
};

// CWE-639: authorise PUT /api/user/updateUser/:ownerUserUniqueId before the
// request reaches the controller. A caller may edit its own profile; editing
// another account is an admin / super-admin operation. The target's role is
// read from UserRole here (never from the request body), so no client-supplied
// value can influence the role carried by the token the endpoint returns.
const verifyUpdateUserAuthorization = async (req, res, next) => {
  try {
    const callerUserUniqueId = req?.user?.userUniqueId;
    const callerRoleId = Number(req?.user?.roleId);
    if (!callerUserUniqueId) {
      throw new AppError("Unauthorized", AppError.UNAUTHORIZED);
    }

    // "self" targets the caller's own account.
    let targetUserUniqueId = req?.params?.ownerUserUniqueId;
    if (targetUserUniqueId === "self") {
      targetUserUniqueId = callerUserUniqueId;
    }
    if (!targetUserUniqueId) {
      throw new AppError("userUniqueId parameter is required", AppError.BAD_REQUEST);
    }

    const isSelf = targetUserUniqueId === callerUserUniqueId;
    const isAdmin =
      callerRoleId === usersRolesList?.admin?.roleId ||
      callerRoleId === usersRolesList?.supperAdmin?.roleId;

    if (!isSelf && !isAdmin) {
      logger.warn("Blocked cross-user profile update", {
        callerUserUniqueId,
        callerRoleId,
        targetUserUniqueId,
        path: req?.originalUrl,
      });
      throw new AppError("You can only update your own profile", AppError.FORBIDDEN);
    }

    const targetRoles = await getData({
      tableName: "UserRole",
      conditions: { userUniqueId: targetUserUniqueId },
      limit: 1,
    });
    const targetRoleId = targetRoles?.[0]?.roleId;
    if (!targetRoleId) {
      throw new AppError("User not found", AppError.NOT_FOUND);
    }

    req.userUpdateTarget = {
      userUniqueId: targetUserUniqueId,
      roleId: targetRoleId,
      isSelf,
      isAdmin,
    };

    next();
  } catch (error) {
    next(error);
  }
};

module.exports = {
  verifyIfOperationIsAllowedByUserDriver,
  verifyUpdateUserAuthorization,
  verifyAdminsIdentity,
  verifyDriversIdentity,
  verifyShippersIdentity,
  verifyCancelShipperRequestAuthorization,
};
