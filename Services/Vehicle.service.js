const { v4: uuidv4 } = require("uuid");
const { currentDate } = require("../Utils/CurrentDate");
const { getData } = require("../CRUD/Read/ReadData");
const { insertData } = require("../CRUD/Create/CreateData");
const { updateData } = require("../CRUD/Update/Data.update");
const { createVehicleOwnership } = require("./VehicleOwnership.service");
const {
  recalculateVehicleStatus,
} = require("./VehicleStatus.service");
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

// create vehicle and create ownership based on status of vehicle.
// `options.vehicleOnly` registers the vehicle without any driver link, ownership
// row or notification. Used by the "no-driver-is-assigned-yet" target.
const createVehicle = async (data, user, driverUserUniqueId, options = {}) => {
  const vehicleOnly = options?.vehicleOnly === true;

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
    return {
      message: "Vehicle created successfully",
      data: {
        vehicleUniqueId,
        message: `${licensePlate} is registered, but the driver has another active vehicle`,
      },
    };
  }

  // Create vehicle ownership record
  await createVehicleOwnership({
    vehicleUniqueId,
    userUniqueId: driverUserUniqueId,
    roleId: usersRoles.vehicleOwnerRoleId,
    ownershipStartDate: currentDate(),
    vehicleOwnershipCreatedBy: user?.userUniqueId,
  });

  // Assign driver to vehicle
  await createVehicleDriver({
    vehicleUniqueId,
    driverUserUniqueId: driverUserUniqueId,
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

const updateVehicle = async (vehicleUniqueId, updateValues, user) => {
  const roleId = user?.roleId;
  const userUniqueId = user?.userUniqueId;

  if (
    roleId !== usersRoles.adminRoleId &&
    roleId !== usersRoles.supperAdminRoleId
  ) {
    // Verify ownership or assignment
    const verification = await pool.query(
      `SELECT 1 FROM Vehicle v
       LEFT JOIN VehicleOwnership vo ON v.vehicleUniqueId = vo.vehicleUniqueId AND vo.ownershipEndDate IS NULL
       LEFT JOIN VehicleDriver vd ON v.vehicleUniqueId = vd.vehicleUniqueId AND vd.driverLinkStatus = 'active' AND vd.assignmentEndDate IS NULL
       WHERE v.vehicleUniqueId = ? 
         AND (vo.userUniqueId = ? OR vd.driverUserUniqueId = ?)
         AND v.vehicleDeletedAt IS NULL`,
      [vehicleUniqueId, userUniqueId, userUniqueId],
    );

    if (!verification[0].length) {
      throw new AppError(
        "Unauthorized: You do not own or drive this vehicle",
        AppError.FORBIDDEN,
      );
    }
  }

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
  const roleId = user?.roleId;
  const userUniqueId = user?.userUniqueId;

  if (
    roleId !== usersRoles.adminRoleId &&
    roleId !== usersRoles.supperAdminRoleId
  ) {
    // Verify ownership or assignment
    const verification = await pool.query(
      `SELECT 1 FROM Vehicle v
       LEFT JOIN VehicleOwnership vo ON v.vehicleUniqueId = vo.vehicleUniqueId AND vo.ownershipEndDate IS NULL
       LEFT JOIN VehicleDriver vd ON v.vehicleUniqueId = vd.vehicleUniqueId AND vd.driverLinkStatus = 'active' AND vd.assignmentEndDate IS NULL
       WHERE v.vehicleUniqueId = ? 
         AND (vo.userUniqueId = ? OR vd.driverUserUniqueId = ?)
         AND v.vehicleDeletedAt IS NULL`,
      [vehicleUniqueId, userUniqueId, userUniqueId],
    );

    if (!verification[0].length) {
      throw new AppError(
        "Unauthorized: You do not own or drive this vehicle",
        AppError.FORBIDDEN,
      );
    }
  }

  await insertHistoryRecord({
    sourceTable: "Vehicle",
    conditions: { vehicleUniqueId },
    changeType: "DELETE",
    changedByUserId: user?.userUniqueId,
  });

  const result = await updateData({
    tableName: "Vehicle",
    conditions: { vehicleUniqueId },
    updateValues: {
      vehicleDeletedAt: currentDate(),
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
    whereConditions.push("(vo.userUniqueId = ? OR vd.driverUserUniqueId = ?)");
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
      MAX(vo.userUniqueId) as ownerUniqueId,
      MAX(vs.VehicleStatusTypeId) as VehicleStatusTypeId,
      MAX(vs.statusDescription) as statusDescription,
      MAX(vst.VehicleStatusTypeUniqueId) as VehicleStatusTypeUniqueId,
      MAX(vst.VehicleStatusTypeName) as VehicleStatusTypeName,
      MAX(vst.VehicleStatusTypeDescription) as VehicleStatusTypeDescription
    FROM Vehicle v
    LEFT JOIN VehicleTypes vt ON v.vehicleTypeUniqueId = vt.vehicleTypeUniqueId
    LEFT JOIN VehicleOwnership vo ON v.vehicleUniqueId = vo.vehicleUniqueId AND vo.ownershipEndDate IS NULL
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
    LEFT JOIN VehicleOwnership vo ON v.vehicleUniqueId = vo.vehicleUniqueId AND vo.ownershipEndDate IS NULL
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
