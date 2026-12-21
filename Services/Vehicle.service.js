const { v4: uuidv4 } = require("uuid");
const { currentDate } = require("../Utils/CurrentDate");
const { getData } = require("../CRUD/Read/ReadData");
const { insertData } = require("../CRUD/Create/CreateData");
const { updateData } = require("../CRUD/Update/Data.update");
const { createVehicleOwnership } = require("./VehicleOwnership.service");
const { recalculateVehicleStatus } = require("./VehicleStatus.service");
const { removeWhiteSpace } = require("../Validator/Validation");
const { createVehicleDriver } = require("./VehicleDriver.service");
const { usersRoles } = require("../Utils/ListOfSeedData");
const { pool } = require("../Middleware/Database.config");
const AppError = require("../Utils/AppError");
const { transactionStorage } = require("../Utils/TransactionContext");
const { sendSocketIONotificationToAdmin } = require("../Utils/Notifications");
const messageTypes = require("../Utils/MessageTypes");
const { performJoinSelect } = require("../CRUD/Read/ReadData");
const { pickSortColumn, pickSortOrder } = require("../Utils/SafeSort");
const { insertHistoryRecord } = require("./History/History.service");
const { assertCompanyManageAccess } = require("./CompanyHelper.service");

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

  // Idempotency is per plate, not per driver. Re-posting the SAME plate for a
  // driver who is already assigned to it is a no-op. A driver who registered a
  // different plate earlier must still be able to register this new plate —
  // otherwise the old vehicle is returned, fleet assignment targets that old
  // vehicle, and the new plate is reported as "already registered".
  if (!vehicleOnly && driverUserUniqueId && vehicleUniqueId) {
    const activeAssignmentForPlate = await getData({
      tableName: "VehicleDriver",
      conditions: {
        vehicleUniqueId,
        driverUserUniqueId,
        driverLinkStatus: "active",
      },
    });
    if (activeAssignmentForPlate?.length > 0) {
      return {
        message: "Vehicle created successfully",
        data: {
          message: "Driver already has an active vehicle",
          vehicleUniqueId,
        },
      };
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
    // the company. Without this row the company would only have a fleet link.
    if (companyUniqueId) {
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

  // One driver may actively drive only one vehicle. If this driver already
  // has an active vehicle on a different plate, register the new plate as a
  // Vehicle row only: do NOT create a VehicleOwnership or VehicleDriver row
  // and do NOT move the existing relation onto the new vehicle.
  let driverHasOtherVehicle = false;
  if (driverUserUniqueId) {
    const activeAssignments = await getData({
      tableName: "VehicleDriver",
      conditions: { driverUserUniqueId, driverLinkStatus: "active" },
    });
    driverHasOtherVehicle = (activeAssignments || []).some(
      (assignment) => assignment.vehicleUniqueId !== vehicleUniqueId,
    );
  }

  if (driverHasOtherVehicle) {
    // The driver cannot take a second active VehicleDriver link, but a company
    // that registered this vehicle still legally owns it.
    if (companyOwnsVehicle) {
      await ensureVehicleOwnership({
        vehicleUniqueId,
        ownerUniqueId: companyUniqueId,
        roleId: usersRoles.companyRoleId,
        createdByUserUniqueId: user?.userUniqueId,
      });
    }
    return {
      message: "Vehicle created successfully",
      data: {
        vehicleUniqueId,
        message: `${licensePlate} is registered, but the driver has another active vehicle`,
      },
    };
  }

  // Create vehicle ownership record. Omitting roleId lets the service derive
  // driver (2), other individual (4) or company (8) from the owner UUID.
  if (companyOwnsVehicle) {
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

  // Assign driver to vehicle
  await createVehicleDriver({
    vehicleUniqueId,
    driverUserUniqueId: driverUserUniqueId,
    companyUniqueId,
    assignmentStartDate: currentDate(),
    driverLinkStatus: "active",
    vehicleDriverCreatedBy: user?.userUniqueId,
  });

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
    whereConditions.push("(v.licensePlate LIKE ? OR v.color LIKE ?)");
    const searchParam = `%${search}%`;
    params.push(searchParam, searchParam);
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
      MAX(vs.VehicleStatusTypeId) as VehicleStatusTypeId,
      MAX(vs.statusDescription) as statusDescription,
      MAX(vst.VehicleStatusTypeUniqueId) as VehicleStatusTypeUniqueId,
      MAX(vst.VehicleStatusTypeName) as VehicleStatusTypeName,
      MAX(vst.VehicleStatusTypeDescription) as VehicleStatusTypeDescription
    FROM Vehicle v
    LEFT JOIN VehicleTypes vt ON v.vehicleTypeUniqueId = vt.vehicleTypeUniqueId
    LEFT JOIN VehicleOwnership vo ON v.vehicleUniqueId = vo.vehicleUniqueId AND vo.ownershipEndDate IS NULL AND vo.vehicleOwnershipDeletedAt IS NULL
    LEFT JOIN VehicleDriver vd ON v.vehicleUniqueId = vd.vehicleUniqueId AND vd.driverLinkStatus = 'active' AND vd.assignmentEndDate IS NULL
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
    LEFT JOIN VehicleOwnership vo ON v.vehicleUniqueId = vo.vehicleUniqueId AND vo.ownershipEndDate IS NULL AND vo.vehicleOwnershipDeletedAt IS NULL
    LEFT JOIN VehicleDriver vd ON v.vehicleUniqueId = vd.vehicleUniqueId AND vd.driverLinkStatus = 'active' AND vd.assignmentEndDate IS NULL
    ${whereClause}
  `;
  const executor = transactionStorage.getStore() || pool;
  const [[totalRows]] = await executor.query(countSql, params);

  params.push(limitNum, offset);
  const [rows] = await executor.query(sql, params);

  const totalItems = totalRows?.total || 0;
  const totalPages = Math.ceil(totalItems / limitNum) || 1;

  return {
    message: "Vehicles list fetched",
    data: rows,
    pagination: {
      totalItems,
      totalPages,
      currentPage: pageNum,
      limit: limitNum,
    },
  };
};

module.exports = {
  createVehicle,
  updateVehicle,
  deleteVehicle,
  getVehicles,
};
