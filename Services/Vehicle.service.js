const { v4: uuidv4 } = require("uuid");
const { currentDate } = require("../Utils/CurrentDate");
const { getData } = require("../CRUD/Read/ReadData");
const { insertData } = require("../CRUD/Create/CreateData");
const { updateData } = require("../CRUD/Update/Data.update");
const { createVehicleOwnership } = require("./VehicleOwnership.service");
const { recalculateVehicleStatus } = require("./VehicleStatus.service");
const { removeWhiteSpace } = require("../Validator/Validation");
const { createVehicleDriver } = require("./VehicleDriver.service");
const { usersRoles, USER_STATUS } = require("../Utils/ListOfSeedData");
const { pool } = require("../Middleware/Database.config");
const AppError = require("../Utils/AppError");
const { transactionStorage } = require("../Utils/TransactionContext");
const { sendSocketIONotificationToAdmin } = require("../Utils/Notifications");
const messageTypes = require("../Utils/MessageTypes");
const { performJoinSelect } = require("../CRUD/Read/ReadData");
const { pickSortColumn, pickSortOrder } = require("../Utils/SafeSort");
const { insertHistoryRecord } = require("./History/History.service");
const { assertCompanyManageAccess } = require("./CompanyHelper.service");
const {
  normalizePhoneNumber,
  phoneNumberVariants,
  assertValidPhoneNumber,
} = require("../Utils/PhoneNumber");

// create vehicle and create ownership based on status of vehicle.
// `options.vehicleOnly` registers the vehicle without a driver link. Company
// vehicle registration still creates the company ownership row.
const createVehicle = async (data, user, driverUserUniqueId, options = {}) => {
  const vehicleOnly = options?.vehicleOnly === true;
  const companyUniqueId =
    options?.companyUniqueId || data?.companyUniqueId || null;
  const isDriverOwnerOfVehicle =
    options?.isDriverOwnerOfVehicle !== undefined
      ? options.isDriverOwnerOfVehicle === true
      : data?.isDriverOwnerOfVehicle !== false;
  const companyOwnsVehicle =
    Boolean(companyUniqueId) && !isDriverOwnerOfVehicle;
  const ownerUserUniqueId =
    options?.ownerUserUniqueId || data?.ownerUserUniqueId || null;

  let vehicleTypeUniqueId = data?.vehicleTypeUniqueId,
    licensePlate = data?.licensePlate,
    color = data?.color;

  licensePlate = removeWhiteSpace(licensePlate);
  if (!vehicleTypeUniqueId || !licensePlate || !color) {
    throw new AppError("All fields are required", AppError.BAD_REQUEST);
  }

  // Verify if VehicleType exists
  const vehicleTypeExists = await getData({
    tableName: "VehicleTypes",
    conditions: { vehicleTypeUniqueId },
  });

  if (!vehicleTypeExists.length) {
    throw new AppError("Vehicle type does not exist", AppError.BAD_REQUEST);
  }

  // Check if vehicle with the same license plate exists
  const existingVehicle = await getData({
    tableName: "Vehicle",
    conditions: { licensePlate },
  });
  let vehicleUniqueId = existingVehicle?.[0]?.vehicleUniqueId;

  // One driver may actively drive only one vehicle. Check BEFORE inserting a
  // new Vehicle row so we never create an unlinked vehicle when the driver
  // already has another active vehicle.
  if (!vehicleOnly && driverUserUniqueId) {
    const activeAssignments = await getData({
      tableName: "VehicleDriver",
      conditions: {
        driverUserUniqueId,
        driverLinkStatus: "active",
        vehicleDriverDeletedAt: null,
        assignmentEndDate: null,
      },
    });
    const activeLink = activeAssignments?.[0];
    if (activeLink) {
      if (vehicleUniqueId && activeLink.vehicleUniqueId === vehicleUniqueId) {
        return {
          message: "Vehicle created successfully",
          data: {
            message: "Driver already has an active vehicle",
            vehicleUniqueId,
          },
        };
      }
      throw new AppError(
        "Driver already has an active vehicle",
        AppError.CONFLICT,
      );
    }
  }

  if (!vehicleUniqueId) {
    // Vehicle doesn't exist, create it
    vehicleUniqueId = uuidv4();
    await insertData({
      tableName: "Vehicle",
      colAndVal: {
        vehicleUniqueId,
        vehicleTypeUniqueId,
        licensePlate,
        color,
        vehicleCreatedBy: user?.userUniqueId,
        vehicleCreatedAt: currentDate(),
      },
    });

    // Derive the initial status from mandatory vehicle documents. With no
    // documents attached this is INACTIVE, not ACTIVE or PENDING_DOCS.
    await recalculateVehicleStatus(vehicleUniqueId, {
      actorUserUniqueId: user?.userUniqueId,
    });
  }

  if (vehicleOnly) {
    // A company-registered vehicle with no driver still has a legal owner:
    // the selected owner person, or the company by default.
    if (ownerUserUniqueId) {
      await ensureVehicleOwnership({
        vehicleUniqueId,
        ownerUniqueId: ownerUserUniqueId,
        createdByUserUniqueId: user?.userUniqueId,
      });
    } else if (companyUniqueId) {
      await ensureVehicleOwnership({
        vehicleUniqueId,
        ownerUniqueId: companyUniqueId,
        roleId: usersRoles.companyRoleId,
        createdByUserUniqueId: user?.userUniqueId,
      });
    }
    return {
      message: "Vehicle created successfully",
      data: { vehicleUniqueId, vehicleOnly: true },
    };
  }

  // Create vehicle ownership record. Omitting roleId lets the service derive
  // driver (2), other individual (4) or company (8) from the owner UUID.
  if (ownerUserUniqueId) {
    await ensureVehicleOwnership({
      vehicleUniqueId,
      ownerUniqueId: ownerUserUniqueId,
      createdByUserUniqueId: user?.userUniqueId,
    });
  } else if (companyOwnsVehicle) {
    await ensureVehicleOwnership({
      vehicleUniqueId,
      ownerUniqueId: companyUniqueId,
      roleId: usersRoles.companyRoleId,
      createdByUserUniqueId: user?.userUniqueId,
    });
  } else {
    await ensureVehicleOwnership({
      vehicleUniqueId,
      ownerUniqueId: driverUserUniqueId,
      createdByUserUniqueId: user?.userUniqueId,
    });
  }

  // Assign driver to vehicle (the controller's assignVehicle step creates the
  // CompanyVehicle fleet link right after createVehicle in the same txn).
  await createVehicleDriver(
    {
      vehicleUniqueId,
      driverUserUniqueId: driverUserUniqueId,
      companyUniqueId,
      assignmentStartDate: currentDate(),
      driverLinkStatus: "active",
      vehicleDriverCreatedBy: user?.userUniqueId,
    },
    { skipCompanyFleetCheck: true },
  );

  // Fetch full driver and vehicle info for admin notification
  const driverData = await performJoinSelect({
    baseTable: "Users",
    joins: [
      {
        table: "UserRole",
        on: "Users.userUniqueId = UserRole.userUniqueId",
      },
      {
        table: "UserRoleStatusCurrent",
        on: "UserRole.userRoleId = UserRoleStatusCurrent.userRoleId",
      },
      {
        table: "Statuses",
        on: "UserRoleStatusCurrent.statusId = Statuses.statusId",
      },
    ],
    conditions: {
      "Users.userUniqueId": driverUserUniqueId,
      "UserRole.roleId": usersRoles.driverRoleId,
    },
    limit: 1,
  });

  if (driverData?.length > 0) {
    sendSocketIONotificationToAdmin({
      message: {
        message: "New vehicle registered",
        request: "New vehicle registered",
        messageType: messageTypes.create_vehicle,
        driver: driverData[0],
      },
      phoneNumber: driverData[0]?.phoneNumber,
    });
  }

  return { message: "Vehicle created successfully", data: { vehicleUniqueId } };
};

const getActiveVehicleOwnership = async (vehicleUniqueId, executor) => {
  const [rows] = await executor.query(
    `SELECT ownershipUniqueId, ownerUniqueId, roleId
     FROM VehicleOwnership
     WHERE vehicleUniqueId = ?
       AND vehicleOwnershipDeletedAt IS NULL
       AND (ownershipEndDate IS NULL OR ownershipEndDate > NOW())
     ORDER BY ownershipStartDate DESC
     LIMIT 1`,
    [vehicleUniqueId],
  );
  return rows[0] || null;
};

// Create the legal ownership row unless the vehicle is already owned. A repeat
// registration by the same owner is a no-op (keeps re-posting a plate
// idempotent); a different owner is a conflict so an existing driver,
// individual or other-company ownership is never silently overwritten.
const ensureVehicleOwnership = async ({
  vehicleUniqueId,
  ownerUniqueId,
  roleId,
  createdByUserUniqueId,
}) => {
  const executor = transactionStorage.getStore() || pool;
  const activeOwnership = await getActiveVehicleOwnership(
    vehicleUniqueId,
    executor,
  );
  if (activeOwnership) {
    if (activeOwnership.ownerUniqueId === ownerUniqueId) {
      return activeOwnership;
    }
    throw new AppError(
      "Vehicle is already owned by another user or company",
      AppError.CONFLICT,
    );
  }
  return createVehicleOwnership({
    vehicleUniqueId,
    ownerUniqueId,
    roleId,
    ownershipStartDate: currentDate(),
    vehicleOwnershipCreatedBy: createdByUserUniqueId,
  });
};

// Authorize a mutation on a vehicle. Platform admins may touch anything.
// Everyone else must either own it individually or manage the company that
// owns it. An unowned vehicle may still be touched by its active driver.
const assertVehicleMutationAccess = async (vehicleUniqueId, user, executor) => {
  const roleId = user?.roleId;
  const userUniqueId = user?.userUniqueId;
  const isPlatformAdmin =
    roleId === usersRoles.adminRoleId ||
    roleId === usersRoles.supperAdminRoleId;
  if (isPlatformAdmin) return null;

  const activeOwnership = await getActiveVehicleOwnership(
    vehicleUniqueId,
    executor,
  );

  if (activeOwnership) {
    const ownerRoleId = Number(activeOwnership.roleId);
    const isSelfOwner =
      (ownerRoleId === usersRoles.driverRoleId ||
        ownerRoleId === usersRoles.vehicleOwnerRoleId) &&
      activeOwnership.ownerUniqueId === userUniqueId;
    if (isSelfOwner) return activeOwnership;

    if (ownerRoleId === usersRoles.companyRoleId) {
      try {
        await assertCompanyManageAccess(user, activeOwnership.ownerUniqueId);
        return activeOwnership;
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
      }
    }
  } else {
    // Backward compatibility: an unowned vehicle can still be removed by the
    // driver currently assigned to it.
    const [driverRows] = await executor.query(
      `SELECT 1 FROM VehicleDriver
       WHERE vehicleUniqueId = ? AND driverUserUniqueId = ?
         AND driverLinkStatus = 'active' AND assignmentEndDate IS NULL
       LIMIT 1`,
      [vehicleUniqueId, userUniqueId],
    );
    if (driverRows.length) return null;
  }

  throw new AppError(
    "Unauthorized: You do not own this vehicle or manage the company that owns it",
    AppError.FORBIDDEN,
  );
};

const updateVehicle = async (vehicleUniqueId, updateValues, user) => {
  const executor = transactionStorage.getStore() || pool;
  await assertVehicleMutationAccess(vehicleUniqueId, user, executor);

  await insertHistoryRecord({
    sourceTable: "Vehicle",
    conditions: { vehicleUniqueId },
    changeType: "UPDATE",
    changedByUserId: user?.userUniqueId,
  });

  const result = await updateData({
    tableName: "Vehicle",
    conditions: { vehicleUniqueId },
    updateValues,
  });

  if (result.affectedRows === 0) {
    throw new AppError(
      "Failed to update vehicle or vehicle not found",
      AppError.NOT_FOUND,
    );
  }

  return { message: "Vehicle updated successfully", data: null };
};

const deleteVehicle = async (vehicleUniqueId, user) => {
  const userUniqueId = user?.userUniqueId;
  const executor = transactionStorage.getStore() || pool;

  const [vehicleRows] = await executor.query(
    `SELECT vehicleUniqueId FROM Vehicle
     WHERE vehicleUniqueId = ? AND vehicleDeletedAt IS NULL
     LIMIT 1`,
    [vehicleUniqueId],
  );
  if (!vehicleRows.length) {
    throw new AppError(
      "Failed to delete vehicle or vehicle not found",
      AppError.NOT_FOUND,
    );
  }

  await assertVehicleMutationAccess(vehicleUniqueId, user, executor);

  // Snapshot every dependent row before the cascade. Vehicle ownership is now
  // a legal/business record, so it must be auditable.
  const [ownershipRows] = await executor.query(
    `SELECT ownershipUniqueId FROM VehicleOwnership
     WHERE vehicleUniqueId = ? AND vehicleOwnershipDeletedAt IS NULL`,
    [vehicleUniqueId],
  );
  for (const row of ownershipRows) {
    await insertHistoryRecord({
      sourceTable: "VehicleOwnership",
      conditions: { ownershipUniqueId: row.ownershipUniqueId },
      changeType: "DELETE",
      changedByUserId: userUniqueId,
    });
  }

  const [driverRows] = await executor.query(
    `SELECT vehicleDriverUniqueId FROM VehicleDriver
     WHERE vehicleUniqueId = ? AND vehicleDriverDeletedAt IS NULL`,
    [vehicleUniqueId],
  );
  for (const row of driverRows) {
    await insertHistoryRecord({
      sourceTable: "VehicleDriver",
      conditions: { vehicleDriverUniqueId: row.vehicleDriverUniqueId },
      changeType: "DELETE",
      changedByUserId: userUniqueId,
    });
  }

  const [fleetRows] = await executor.query(
    `SELECT companyVehicleUniqueId FROM CompanyVehicle
     WHERE vehicleUniqueId = ? AND companyVehicleDeletedAt IS NULL`,
    [vehicleUniqueId],
  );
  for (const row of fleetRows) {
    await insertHistoryRecord({
      sourceTable: "CompanyVehicle",
      conditions: { companyVehicleUniqueId: row.companyVehicleUniqueId },
      changeType: "DELETE",
      changedByUserId: userUniqueId,
    });
  }

  await insertHistoryRecord({
    sourceTable: "Vehicle",
    conditions: { vehicleUniqueId },
    changeType: "DELETE",
    changedByUserId: userUniqueId,
  });

  const now = currentDate();

  // Deleting the vehicle ends the owner's legal ownership too. A company admin
  // deleting a company-owned vehicle therefore also deletes the ownership row.
  await executor.query(
    `UPDATE VehicleOwnership
     SET ownershipEndDate = COALESCE(ownershipEndDate, ?),
         vehicleOwnershipUpdatedAt = ?, vehicleOwnershipUpdatedBy = ?,
         vehicleOwnershipDeletedAt = ?, vehicleOwnershipDeletedBy = ?
     WHERE vehicleUniqueId = ? AND vehicleOwnershipDeletedAt IS NULL`,
    [now, now, userUniqueId, now, userUniqueId, vehicleUniqueId],
  );

  await executor.query(
    `UPDATE VehicleDriver
     SET driverLinkStatus = 'inactive',
         assignmentEndDate = COALESCE(assignmentEndDate, ?),
         vehicleDriverUpdatedAt = ?, vehicleDriverUpdatedBy = ?,
         vehicleDriverDeletedAt = ?, vehicleDriverDeletedBy = ?
     WHERE vehicleUniqueId = ? AND vehicleDriverDeletedAt IS NULL`,
    [now, now, userUniqueId, now, userUniqueId, vehicleUniqueId],
  );

  await executor.query(
    `UPDATE CompanyVehicle
     SET fleetAvailabilityStatus = 'inactive',
         assignmentEndDate = COALESCE(assignmentEndDate, ?),
         companyVehicleUpdatedAt = ?, companyVehicleUpdatedBy = ?,
         companyVehicleDeletedAt = ?, companyVehicleDeletedBy = ?
     WHERE vehicleUniqueId = ? AND companyVehicleDeletedAt IS NULL`,
    [now, now, userUniqueId, now, userUniqueId, vehicleUniqueId],
  );

  const result = await updateData({
    tableName: "Vehicle",
    conditions: { vehicleUniqueId },
    updateValues: {
      vehicleDeletedAt: now,
      vehicleDeletedBy: userUniqueId,
    },
  });

  if (result.affectedRows === 0) {
    throw new AppError(
      "Failed to delete vehicle or vehicle not found",
      AppError.NOT_FOUND,
    );
  }

  return { message: "Vehicle deleted successfully", data: null };
};

const getVehicles = async (query) => {
  const {
    page = 1,
    limit = 10,
    sortBy = "vehicleCreatedAt",
    sortOrder = "DESC",
    vehicleUniqueId,
    ownerUserUniqueId,
    driverUserUniqueId,
    licensePlate,
    color,
    vehicleTypeUniqueId,
    search,
    status,
    companyUniqueId,
  } = query;

  const pageNum = parseInt(page);
  const limitNum = parseInt(limit);
  const offset = (pageNum - 1) * limitNum;

  const safeSortBy = pickSortColumn(
    sortBy,
    [
      "vehicleId",
      "vehicleUniqueId",
      "vehicleCreatedAt",
      "vehicleUpdatedAt",
      "licensePlate",
      "color",
      "vehicleTypeUniqueId",
      "createdAt",
      "updatedAt",
    ],
    "vehicleCreatedAt",
  );
  const safeSortOrder = pickSortOrder(sortOrder, "DESC");

  const whereConditions = ["v.vehicleDeletedAt IS NULL"];
  const params = [];

  if (vehicleUniqueId) {
    whereConditions.push("v.vehicleUniqueId = ?");
    params.push(vehicleUniqueId);
  }

  // Include vehicles user owns (VehicleOwnership) OR is assigned to as driver (VehicleDriver)
  if (ownerUserUniqueId) {
    whereConditions.push("(vo.ownerUniqueId = ? OR vd.driverUserUniqueId = ?)");
    params.push(ownerUserUniqueId, ownerUserUniqueId);
  }

  if (driverUserUniqueId) {
    whereConditions.push("vd.driverUserUniqueId = ?");
    params.push(driverUserUniqueId);
  }

  if (licensePlate) {
    whereConditions.push("v.licensePlate LIKE ?");
    params.push(`%${licensePlate}%`);
  }

  if (color) {
    whereConditions.push("v.color = ?");
    params.push(color);
  }

  if (vehicleTypeUniqueId) {
    whereConditions.push("v.vehicleTypeUniqueId = ?");
    params.push(vehicleTypeUniqueId);
  }

  if (search) {
    whereConditions.push(
      `(v.licensePlate LIKE ? OR v.color LIKE ? OR vt.vehicleTypeName LIKE ?
        OR ownerUser.fullName LIKE ? OR ownerUser.phoneNumber LIKE ?
        OR ownerCompany.companyName LIKE ? OR ownerCompany.companyPhone LIKE ?
        OR driver.fullName LIKE ? OR driver.phoneNumber LIKE ?)`,
    );
    const searchParam = `%${search}%`;
    params.push(...Array(9).fill(searchParam));
  }

  if (status) {
    whereConditions.push("LOWER(vst.VehicleStatusTypeName) = LOWER(?)");
    params.push(status);
  }

  if (companyUniqueId) {
    whereConditions.push(
      "EXISTS (SELECT 1 FROM CompanyVehicle cv WHERE cv.vehicleUniqueId = v.vehicleUniqueId AND cv.companyUniqueId = ? AND cv.companyVehicleDeletedAt IS NULL AND cv.assignmentEndDate IS NULL)",
    );
    params.push(companyUniqueId);
  }

  const whereClause = whereConditions.length
    ? `WHERE ${whereConditions.join(" AND ")}`
    : "";

  const sql = `
    SELECT 
      v.*,
      vt.vehicleTypeName,
      vt.vehicleTypeDescription,
      MAX(vo.ownerUniqueId) as ownerUniqueId,
      MAX(vo.ownerUniqueId) as vehicleOwnerUniqueId,
      MAX(vo.roleId) as vehicleOwnerRoleId,
      MAX(ownerUser.fullName) as ownerUserFullName,
      MAX(ownerUser.phoneNumber) as ownerUserPhoneNumber,
      MAX(ownerCompany.companyName) as ownerCompanyName,
      MAX(ownerCompany.companyPhone) as ownerCompanyPhone,
      MAX(ownerCompany.companyEmail) as ownerCompanyEmail,
      (SELECT tc.companyName FROM CompanyVehicle cv JOIN TransportCompany tc ON tc.companyUniqueId = cv.companyUniqueId WHERE cv.vehicleUniqueId = v.vehicleUniqueId AND cv.companyVehicleDeletedAt IS NULL AND cv.assignmentEndDate IS NULL ORDER BY cv.assignmentStartDate DESC LIMIT 1) AS companyName,
      (SELECT tc.companyPhone FROM CompanyVehicle cv JOIN TransportCompany tc ON tc.companyUniqueId = cv.companyUniqueId WHERE cv.vehicleUniqueId = v.vehicleUniqueId AND cv.companyVehicleDeletedAt IS NULL AND cv.assignmentEndDate IS NULL ORDER BY cv.assignmentStartDate DESC LIMIT 1) AS companyPhone,
      MAX(driver.fullName) as driverFullName,
      MAX(driver.phoneNumber) as driverPhoneNumber,
      MAX(vs.VehicleStatusTypeId) as VehicleStatusTypeId,
      MAX(vs.statusDescription) as statusDescription,
      MAX(vst.VehicleStatusTypeUniqueId) as VehicleStatusTypeUniqueId,
      MAX(vst.VehicleStatusTypeName) as VehicleStatusTypeName,
      MAX(vst.VehicleStatusTypeDescription) as VehicleStatusTypeDescription
    FROM Vehicle v
    LEFT JOIN VehicleTypes vt ON v.vehicleTypeUniqueId = vt.vehicleTypeUniqueId
    LEFT JOIN VehicleOwnership vo ON v.vehicleUniqueId = vo.vehicleUniqueId AND vo.ownershipEndDate IS NULL AND vo.vehicleOwnershipDeletedAt IS NULL
    LEFT JOIN Users ownerUser
      ON ownerUser.userUniqueId = vo.ownerUniqueId
      AND vo.roleId IN (${usersRoles.driverRoleId}, ${usersRoles.vehicleOwnerRoleId})
    LEFT JOIN TransportCompany ownerCompany
      ON ownerCompany.companyUniqueId = vo.ownerUniqueId
      AND vo.roleId = ${usersRoles.companyRoleId}
      AND ownerCompany.isDeleted = 0
    LEFT JOIN VehicleDriver vd ON v.vehicleUniqueId = vd.vehicleUniqueId AND vd.driverLinkStatus = 'active' AND vd.assignmentEndDate IS NULL
    LEFT JOIN Users driver ON driver.userUniqueId = vd.driverUserUniqueId
    LEFT JOIN (
      SELECT vs.*
      FROM VehicleStatus vs
      INNER JOIN (
        SELECT vehicleUniqueId, MAX(vehicleStatusId) AS latestVehicleStatusId
        FROM VehicleStatus
        WHERE statusEndDate IS NULL AND vehicleStatusDeletedAt IS NULL
        GROUP BY vehicleUniqueId
      ) latest ON latest.latestVehicleStatusId = vs.vehicleStatusId
    ) vs ON v.vehicleUniqueId = vs.vehicleUniqueId
    LEFT JOIN VehicleStatusTypes vst
      ON vs.VehicleStatusTypeId = vst.VehicleStatusTypeId
      AND vst.VehicleStatusTypeDeletedAt IS NULL
    ${whereClause}
    GROUP BY v.vehicleId
    ORDER BY v.${safeSortBy === "createdAt" ? "vehicleCreatedAt" : safeSortBy === "updatedAt" ? "vehicleUpdatedAt" : safeSortBy} ${safeSortOrder}
    LIMIT ? OFFSET ?
  `;

  const countSql = `
    SELECT COUNT(DISTINCT v.vehicleUniqueId) as total
    FROM Vehicle v
    LEFT JOIN VehicleTypes vt ON v.vehicleTypeUniqueId = vt.vehicleTypeUniqueId
    LEFT JOIN VehicleOwnership vo ON v.vehicleUniqueId = vo.vehicleUniqueId AND vo.ownershipEndDate IS NULL AND vo.vehicleOwnershipDeletedAt IS NULL
    LEFT JOIN Users ownerUser
      ON ownerUser.userUniqueId = vo.ownerUniqueId
      AND vo.roleId IN (${usersRoles.driverRoleId}, ${usersRoles.vehicleOwnerRoleId})
    LEFT JOIN TransportCompany ownerCompany
      ON ownerCompany.companyUniqueId = vo.ownerUniqueId
      AND vo.roleId = ${usersRoles.companyRoleId}
      AND ownerCompany.isDeleted = 0
    LEFT JOIN VehicleDriver vd ON v.vehicleUniqueId = vd.vehicleUniqueId AND vd.driverLinkStatus = 'active' AND vd.assignmentEndDate IS NULL
    LEFT JOIN Users driver ON driver.userUniqueId = vd.driverUserUniqueId
    LEFT JOIN (
      SELECT vs.*
      FROM VehicleStatus vs
      INNER JOIN (
        SELECT vehicleUniqueId, MAX(vehicleStatusId) AS latestVehicleStatusId
        FROM VehicleStatus
        WHERE statusEndDate IS NULL AND vehicleStatusDeletedAt IS NULL
        GROUP BY vehicleUniqueId
      ) latest ON latest.latestVehicleStatusId = vs.vehicleStatusId
    ) vs ON v.vehicleUniqueId = vs.vehicleUniqueId
    LEFT JOIN VehicleStatusTypes vst
      ON vs.VehicleStatusTypeId = vst.VehicleStatusTypeId
      AND vst.VehicleStatusTypeDeletedAt IS NULL
    ${whereClause}
  `;
  const executor = transactionStorage.getStore() || pool;
  const [[totalRows]] = await executor.query(countSql, params);

  params.push(limitNum, offset);
  const [rows] = await executor.query(sql, params);

  const totalItems = totalRows?.total || 0;
  const totalPages = Math.ceil(totalItems / limitNum) || 1;

  // VehicleOwnership.ownerUniqueId points to TransportCompany for company-owned
  // vehicles and to Users (driver or other individual) otherwise. Resolve the
  // owner profile from the roleId discriminator, and fall back to the owner's
  // identity for the driver columns when a driver owns the vehicle but has no
  // separate active VehicleDriver assignment.
  const formattedRows = rows.map((row) => {
    const ownerRoleId = Number(row.vehicleOwnerRoleId);
    const isCompany = ownerRoleId === usersRoles.companyRoleId;
    const isDriverOwner = ownerRoleId === usersRoles.driverRoleId;
    const ownerType = isCompany
      ? "company"
      : isDriverOwner
        ? "driver"
        : ownerRoleId === usersRoles.vehicleOwnerRoleId
          ? "otherindividual"
          : "unknown";

    const ownerFullName = isCompany
      ? row.ownerCompanyName
      : row.ownerUserFullName;
    const ownerPhoneNumber = isCompany
      ? row.ownerCompanyPhone
      : row.ownerUserPhoneNumber;

    return {
      ...row,
      ownerType,
      ownerFullName,
      ownerPhoneNumber,
      ownerCompanyName: isCompany ? row.ownerCompanyName : null,
      ownerCompanyPhone: isCompany ? row.ownerCompanyPhone : null,
      ownerCompanyEmail: isCompany ? row.ownerCompanyEmail : null,
      companyName: row.companyName || (isCompany ? row.ownerCompanyName : null),
      companyPhone: row.companyPhone || (isCompany ? row.ownerCompanyPhone : null),
      driverFullName:
        row.driverFullName || (isDriverOwner ? row.ownerUserFullName : null),
      driverPhoneNumber:
        row.driverPhoneNumber ||
        (isDriverOwner ? row.ownerUserPhoneNumber : null),
    };
  });

  return {
    message: "Vehicles list fetched",
    data: formattedRows,
    pagination: {
      totalItems,
      totalPages,
      currentPage: pageNum,
      limit: limitNum,
    },
  };
};

// Find the person by phone, or register them with the vehicleOwner role. An
// existing account keeps its roles and gets the vehicleOwner role added.
const ensureVehicleOwnerUser = async ({
  fullName,
  phoneNumber,
  actorUserUniqueId,
}) => {
  const trimmedName = String(fullName || "").trim();
  if (!trimmedName) {
    throw new AppError("Vehicle owner full name is required", AppError.BAD_REQUEST);
  }
  const validPhone = assertValidPhoneNumber(phoneNumber, "ownerPhoneNumber");
  if (!/^\+2519\d{8}$/.test(validPhone)) {
    throw new AppError(
      "ownerPhoneNumber must be +251 followed by 9 digits starting with 9",
      AppError.BAD_REQUEST,
    );
  }
  const canonicalPhone = normalizePhoneNumber(validPhone);

  const { createUserByAdminOrSuperAdmin } = require("./User/User.registry.service");
  await createUserByAdminOrSuperAdmin({
    body: {
      fullName: trimmedName,
      phoneNumber: canonicalPhone,
      roleId: usersRoles.vehicleOwnerRoleId,
      statusId: USER_STATUS.ACTIVE,
    },
    userUniqueId: actorUserUniqueId,
    userRoleStatusDescription: "Vehicle owner registered with a vehicle",
  });

  const users = await getData({
    tableName: "Users",
    conditions: { phoneNumber: phoneNumberVariants(canonicalPhone) },
  });
  const owner = users?.[0];
  if (!owner?.userUniqueId) {
    throw new AppError(
      "Vehicle owner user could not be registered",
      AppError.INTERNAL_SERVER_ERROR,
    );
  }
  return owner.userUniqueId;
};

module.exports = {
  createVehicle,
  updateVehicle,
  deleteVehicle,
  getVehicles,
  ensureVehicleOwnerUser,
};
