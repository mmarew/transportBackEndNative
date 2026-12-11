const { v4: uuidv4 } = require("uuid");
const { pool } = require("../Middleware/Database.config");
const {
  getStatusOfVehicleByVehicleUniqueId,
  isManualHoldStatus,
  recalculateVehicleStatus,
} = require("./VehicleStatus.service");
const { insertData } = require("../CRUD/Create/CreateData");
const { updateData } = require("../CRUD/Update/Data.update");
const { usersRoles, VEHICLE_STATUS_TYPES } = require("../Utils/ListOfSeedData");
const AppError = require("../Utils/AppError");
const { currentDate } = require("../Utils/CurrentDate");
const { transactionStorage } = require("../Utils/TransactionContext");
const { insertHistoryRecord } = require("./History/History.service");
const { assertCompanyManageAccess } = require("./CompanyHelper.service");

// VehicleOwnership.roleId is the owner-type discriminator:
//   2 = driver
//   4 = vehicle owner (a non-driver individual who brought the vehicle)
//   8 = company
const OWNER_ROLE_IDS = {
  DRIVER: usersRoles.driverRoleId,
  VEHICLE_OWNER: usersRoles.vehicleOwnerRoleId,
  COMPANY: usersRoles.companyRoleId,
};

const OWNER_TYPE_BY_ROLE_ID = {
  [OWNER_ROLE_IDS.DRIVER]: "driver",
  [OWNER_ROLE_IDS.VEHICLE_OWNER]: "otherindividual",
  [OWNER_ROLE_IDS.COMPANY]: "company",
};

const getExecutor = (connection = null, executor = null) =>
  transactionStorage.getStore() || executor || connection || pool;

const isCompanyOwner = async (ownerUniqueId, executor) => {
  const [rows] = await executor.query(
    `SELECT 1 FROM TransportCompany
     WHERE companyUniqueId = ? AND isDeleted = 0
     LIMIT 1`,
    [ownerUniqueId],
  );
  return rows.length > 0;
};

const isDriverOwner = async (ownerUniqueId, executor) => {
  const [rows] = await executor.query(
    `SELECT 1 FROM Users u
     JOIN UserRole ur ON ur.userUniqueId = u.userUniqueId
     WHERE u.userUniqueId = ? AND u.isDeleted = 0
       AND ur.roleId = ? AND ur.userRoleDeletedAt IS NULL
     LIMIT 1`,
    [ownerUniqueId, OWNER_ROLE_IDS.DRIVER],
  );
  return rows.length > 0;
};

const isIndividualOwner = async (ownerUniqueId, executor) => {
  const [rows] = await executor.query(
    `SELECT 1 FROM Users
     WHERE userUniqueId = ? AND isDeleted = 0
     LIMIT 1`,
    [ownerUniqueId],
  );
  return rows.length > 0;
};

// Resolve the stored owner type. When roleId is omitted it is derived from the
// owner UUID. A driver accidentally tagged as generic "vehicle owner" (4) is
// normalized to driver (2) so the owner list stays truthful.
const resolveOwnerRoleId = async ({
  ownerUniqueId,
  roleId,
  executor,
  connection,
}) => {
  const exec = getExecutor(connection, executor);

  if (roleId !== undefined && roleId !== null && roleId !== "") {
    const parsed = Number(roleId);
    if (!Object.values(OWNER_ROLE_IDS).includes(parsed)) {
      throw new AppError(
        "roleId must be 2 (driver), 4 (vehicle owner) or 8 (company)",
        AppError.BAD_REQUEST,
      );
    }
    if (parsed === OWNER_ROLE_IDS.VEHICLE_OWNER) {
      if (await isDriverOwner(ownerUniqueId, exec)) {
        return OWNER_ROLE_IDS.DRIVER;
      }
    }
    return parsed;
  }

  if (await isCompanyOwner(ownerUniqueId, exec)) {
    return OWNER_ROLE_IDS.COMPANY;
  }
  if (await isDriverOwner(ownerUniqueId, exec)) {
    return OWNER_ROLE_IDS.DRIVER;
  }
  if (await isIndividualOwner(ownerUniqueId, exec)) {
    return OWNER_ROLE_IDS.VEHICLE_OWNER;
  }

  throw new AppError("Vehicle owner not found", AppError.BAD_REQUEST);
};

const assertOwnerExists = async ({
  ownerUniqueId,
  roleId,
  executor,
  connection,
}) => {
  const exec = getExecutor(connection, executor);

  if (roleId === OWNER_ROLE_IDS.COMPANY) {
    if (!(await isCompanyOwner(ownerUniqueId, exec))) {
      throw new AppError("Company owner not found", AppError.BAD_REQUEST);
    }
    return;
  }
  if (roleId === OWNER_ROLE_IDS.DRIVER) {
    if (!(await isDriverOwner(ownerUniqueId, exec))) {
      throw new AppError("Driver owner not found", AppError.BAD_REQUEST);
    }
    return;
  }
  if (roleId === OWNER_ROLE_IDS.VEHICLE_OWNER) {
    if (!(await isIndividualOwner(ownerUniqueId, exec))) {
      throw new AppError("Vehicle owner not found", AppError.BAD_REQUEST);
    }
    return;
  }
  throw new AppError("Invalid owner role", AppError.BAD_REQUEST);
};

// One active ownership per vehicle. An ownership that ended exactly when the
// next one starts is not an overlap.
const assertNoOverlap = async ({
  vehicleUniqueId,
  ownershipStartDate,
  excludeOwnershipUniqueId = null,
  executor,
  connection,
}) => {
  const exec = getExecutor(connection, executor);
  const params = [vehicleUniqueId, ownershipStartDate];
  let excludeSql = "";
  if (excludeOwnershipUniqueId) {
    excludeSql = " AND ownershipUniqueId <> ?";
    params.push(excludeOwnershipUniqueId);
  }

  const [overlaps] = await exec.query(
    `SELECT ownershipUniqueId FROM VehicleOwnership
     WHERE vehicleUniqueId = ?
       AND vehicleOwnershipDeletedAt IS NULL
       AND (ownershipEndDate IS NULL OR ownershipEndDate > ?)
       ${excludeSql}
     LIMIT 1`,
    params,
  );
  if (overlaps.length) {
    throw new AppError(
      "Vehicle is already reserved by other user",
      AppError.BAD_REQUEST,
    );
  }
};

const createVehicleOwnership = async (body) => {
  const {
    vehicleUniqueId,
    ownerUniqueId,
    ownerUserUniqueId, // legacy alias
    userUniqueId, // legacy alias
    roleId: requestedRoleId,
    ownershipStartDate,
    ownershipEndDate = null,
    vehicleOwnershipCreatedBy,
    connection = null,
  } = body;

  const resolvedOwnerUniqueId =
    ownerUniqueId || ownerUserUniqueId || userUniqueId;

  if (!vehicleUniqueId || !resolvedOwnerUniqueId || !ownershipStartDate) {
    throw new AppError(
      "All fields are required for vehicle ownership",
      AppError.BAD_REQUEST,
    );
  }

  const queryExecutor = getExecutor(connection);

  // Verify vehicle status
  const statusResult =
    await getStatusOfVehicleByVehicleUniqueId(vehicleUniqueId);

  const statusData = statusResult.data;
  // A vehicle can be linked to an owner/driver while it is still waiting for
  // documents, including the derived INACTIVE state used when no mandatory
  // vehicle document is attached yet. Only hard blocks (admin-held inactive,
  // suspended, rejected, deleted, reserved) prevent the link.
  if (!statusData) {
    // The owner may be a company (not a Users row), so the status actor must
    // be the user performing the write, never the polymorphic owner UUID.
    await recalculateVehicleStatus(vehicleUniqueId, {
      actorUserUniqueId: vehicleOwnershipCreatedBy || null,
      connection,
    });
  } else {
    const statusTypeId = Number(statusData.VehicleStatusTypeId);
    const derivedInactive =
      statusTypeId === VEHICLE_STATUS_TYPES.INACTIVE &&
      !isManualHoldStatus(statusTypeId, statusData.statusDescription);
    if (
      statusTypeId !== VEHICLE_STATUS_TYPES.ACTIVE &&
      statusTypeId !== VEHICLE_STATUS_TYPES.PENDING_DOCS &&
      !derivedInactive
    ) {
      throw new AppError("Vehicle is not active", AppError.BAD_REQUEST);
    }
  }

  const roleId = await resolveOwnerRoleId({
    ownerUniqueId: resolvedOwnerUniqueId,
    roleId: requestedRoleId,
    executor: queryExecutor,
    connection,
  });
  await assertOwnerExists({
    ownerUniqueId: resolvedOwnerUniqueId,
    roleId,
    executor: queryExecutor,
    connection,
  });

  await assertNoOverlap({
    vehicleUniqueId,
    ownershipStartDate,
    executor: queryExecutor,
    connection,
  });

  // Create new ownership
  const ownershipUniqueId = uuidv4();
  const result = await insertData({
    tableName: "VehicleOwnership",
    colAndVal: {
      ownershipUniqueId,
      vehicleUniqueId,
      ownerUniqueId: resolvedOwnerUniqueId,
      roleId,
      ownershipStartDate,
      ownershipEndDate,
      vehicleOwnershipCreatedBy, // Added missing field
      vehicleOwnershipCreatedAt: currentDate(),
    },
    connection,
  });

  return {
    message: "Vehicle ownership operation completed",
    data: {
      ownershipUniqueId,
      roleId,
      result,
    },
  };
};

const updateVehicleOwnership = async (body) => {
  // Accept the pre-rename owner field names as aliases.
  if (body && body.ownerUniqueId === undefined) {
    body.ownerUniqueId = body.ownerUserUniqueId ?? body.userUniqueId;
  }

  const allowedFields = [
    "vehicleUniqueId",
    "ownerUniqueId",
    "roleId",
    "ownershipStartDate",
    "ownershipEndDate",
  ];
  const ownershipUniqueId = body?.ownershipUniqueId;
  if (!ownershipUniqueId) {
    throw new AppError(
      "ownershipUniqueId is required for update",
      AppError.BAD_REQUEST,
    );
  }

  const executor = getExecutor();
  const [existingRows] = await executor.query(
    `SELECT * FROM VehicleOwnership
     WHERE ownershipUniqueId = ? AND vehicleOwnershipDeletedAt IS NULL
     LIMIT 1`,
    [ownershipUniqueId],
  );
  const existing = existingRows[0];
  if (!existing) {
    throw new AppError(
      "Vehicle ownership not found or update failed",
      AppError.NOT_FOUND,
    );
  }

  const effectiveVehicleUniqueId =
    body.vehicleUniqueId !== undefined
      ? body.vehicleUniqueId
      : existing.vehicleUniqueId;
  const effectiveOwnerUniqueId =
    body.ownerUniqueId !== undefined
      ? body.ownerUniqueId
      : existing.ownerUniqueId;
  const effectiveStartDate =
    body.ownershipStartDate !== undefined
      ? body.ownershipStartDate
      : existing.ownershipStartDate;

  if (body.ownerUniqueId !== undefined || body.roleId !== undefined) {
    const roleId = await resolveOwnerRoleId({
      ownerUniqueId: effectiveOwnerUniqueId,
      roleId: body.roleId !== undefined ? body.roleId : existing.roleId,
      executor,
    });
    await assertOwnerExists({
      ownerUniqueId: effectiveOwnerUniqueId,
      roleId,
      executor,
    });
    body.roleId = roleId;
  }

  if (
    body.vehicleUniqueId !== undefined ||
    body.ownershipStartDate !== undefined ||
    body.ownerUniqueId !== undefined
  ) {
    await assertNoOverlap({
      vehicleUniqueId: effectiveVehicleUniqueId,
      ownershipStartDate: effectiveStartDate,
      excludeOwnershipUniqueId: ownershipUniqueId,
      executor,
    });
  }

  const updates = [];
  const values = [];

  for (const field of allowedFields) {
    if (body?.[field] !== undefined) {
      if (
        field === "ownershipEndDate" &&
        (body[field] === "" || body[field] === null)
      ) {
        updates.push(`${field} = NULL`);
      } else {
        updates.push(`${field} = ?`);
        values.push(body[field]);
      }
    }
  }

  if (updates.length === 0) {
    throw new AppError(
      "No valid fields provided for update",
      AppError.BAD_REQUEST,
    );
  }

  const changedBy = body.vehicleOwnershipUpdatedBy || null;
  updates.push("vehicleOwnershipUpdatedAt = ?");
  values.push(currentDate());
  if (changedBy) {
    updates.push("vehicleOwnershipUpdatedBy = ?");
    values.push(changedBy);
  }

  await insertHistoryRecord({
    sourceTable: "VehicleOwnership",
    conditions: { ownershipUniqueId },
    changeType: "UPDATE",
    changedByUserId: changedBy,
  });

  values.push(ownershipUniqueId);
  const sql = `UPDATE VehicleOwnership 
               SET ${updates.join(", ")} 
               WHERE ownershipUniqueId = ?`;

  const [result] = await executor.query(sql, values);

  if (result.affectedRows === 0) {
    throw new AppError(
      "Vehicle ownership not found or update failed",
      AppError.NOT_FOUND,
    );
  }

  return {
    message: "Vehicle ownership operation completed",
    data: null,
  };
};

const deleteVehicleOwnership = async (ownershipUniqueId, options = {}) => {
  const { actorUserUniqueId = null } = options;
  const executor = getExecutor();

  const [rows] = await executor.query(
    `SELECT ownershipUniqueId FROM VehicleOwnership
     WHERE ownershipUniqueId = ? AND vehicleOwnershipDeletedAt IS NULL
     LIMIT 1`,
    [ownershipUniqueId],
  );
  if (!rows.length) {
    throw new AppError("Vehicle ownership not found", AppError.NOT_FOUND);
  }

  await insertHistoryRecord({
    sourceTable: "VehicleOwnership",
    conditions: { ownershipUniqueId },
    changeType: "DELETE",
    changedByUserId: actorUserUniqueId,
  });

  const result = await updateData({
    tableName: "VehicleOwnership",
    conditions: { ownershipUniqueId },
    updateValues: {
      ownershipEndDate: currentDate(),
      vehicleOwnershipDeletedAt: currentDate(),
      vehicleOwnershipDeletedBy: actorUserUniqueId,
      vehicleOwnershipUpdatedAt: currentDate(),
      vehicleOwnershipUpdatedBy: actorUserUniqueId,
    },
  });

  if (result.affectedRows === 0) {
    throw new AppError("Vehicle ownership not found", AppError.NOT_FOUND);
  }

  return {
    message: "Vehicle ownership operation completed",
    data: null,
  };
};

// Company-facing ownership deletion. Only a company-owned row may be deleted
// this way, and only by an owner/manager of that company. The company's fleet
// link for the same vehicle is removed too so the console does not keep showing
// a vehicle the company no longer owns.
const deleteCompanyOwnedOwnership = async (ownershipUniqueId, user = {}) => {
  const executor = getExecutor();
  const [rows] = await executor.query(
    `SELECT ownershipUniqueId, vehicleUniqueId, ownerUniqueId, roleId
     FROM VehicleOwnership
     WHERE ownershipUniqueId = ? AND vehicleOwnershipDeletedAt IS NULL
     LIMIT 1`,
    [ownershipUniqueId],
  );
  const ownership = rows[0];
  if (!ownership) {
    throw new AppError("Vehicle ownership not found", AppError.NOT_FOUND);
  }
  if (Number(ownership.roleId) !== OWNER_ROLE_IDS.COMPANY) {
    throw new AppError(
      "Only company-owned vehicle ownership can be deleted by a company",
      AppError.FORBIDDEN,
    );
  }

  await assertCompanyManageAccess(user, ownership.ownerUniqueId);

  const [fleetRows] = await executor.query(
    `SELECT companyVehicleUniqueId FROM CompanyVehicle
     WHERE companyUniqueId = ? AND vehicleUniqueId = ?
       AND companyVehicleDeletedAt IS NULL`,
    [ownership.ownerUniqueId, ownership.vehicleUniqueId],
  );
  for (const fleetRow of fleetRows) {
    await insertHistoryRecord({
      sourceTable: "CompanyVehicle",
      conditions: { companyVehicleUniqueId: fleetRow.companyVehicleUniqueId },
      changeType: "DELETE",
      changedByUserId: user?.userUniqueId || null,
    });
    await executor.query(
      `UPDATE CompanyVehicle
       SET fleetAvailabilityStatus = 'inactive',
           assignmentEndDate = COALESCE(assignmentEndDate, ?),
           companyVehicleDeletedAt = ?, companyVehicleDeletedBy = ?,
           companyVehicleUpdatedAt = ?, companyVehicleUpdatedBy = ?
       WHERE companyVehicleUniqueId = ? AND companyVehicleDeletedAt IS NULL`,
      [
        currentDate(),
        currentDate(),
        user?.userUniqueId || null,
        currentDate(),
        user?.userUniqueId || null,
        fleetRow.companyVehicleUniqueId,
      ],
    );
  }

  return deleteVehicleOwnership(ownershipUniqueId, {
    actorUserUniqueId: user?.userUniqueId || null,
  });
};

const getActiveOwnership = async (vehicleUniqueId) => {
  const executor = getExecutor();
  const [rows] = await executor.query(
    `SELECT * FROM VehicleOwnership
     WHERE vehicleUniqueId = ?
       AND vehicleOwnershipDeletedAt IS NULL
       AND (ownershipEndDate IS NULL OR ownershipEndDate > NOW())
     ORDER BY ownershipStartDate DESC
     LIMIT 1`,
    [vehicleUniqueId],
  );
  return rows[0] || null;
};

// End the active ownership for a specific owner. Transfers/sales keep the row
// (softDelete defaults false) so ownership history survives. Fleet removal
// passes softDelete to both end and soft-delete the row.
const endActiveOwnership = async ({
  vehicleUniqueId,
  roleId,
  ownerUniqueId,
  endDate,
  changedBy = null,
  softDelete = false,
}) => {
  const executor = getExecutor();
  const [rows] = await executor.query(
    `SELECT ownershipUniqueId FROM VehicleOwnership
     WHERE vehicleUniqueId = ?
       AND ownerUniqueId = ?
       AND roleId = ?
       AND vehicleOwnershipDeletedAt IS NULL
       AND (ownershipEndDate IS NULL OR ownershipEndDate > NOW())
     LIMIT 1`,
    [vehicleUniqueId, ownerUniqueId, roleId],
  );
  if (!rows.length) return 0;

  const ownershipUniqueId = rows[0].ownershipUniqueId;
  await insertHistoryRecord({
    sourceTable: "VehicleOwnership",
    conditions: { ownershipUniqueId },
    changeType: softDelete ? "DELETE" : "UPDATE",
    changedByUserId: changedBy,
  });

  const now = currentDate();
  const resolvedEndDate = endDate || now;
  const [result] = softDelete
    ? await executor.query(
        `UPDATE VehicleOwnership
         SET ownershipEndDate = COALESCE(ownershipEndDate, ?),
             vehicleOwnershipUpdatedAt = ?, vehicleOwnershipUpdatedBy = ?,
             vehicleOwnershipDeletedAt = ?, vehicleOwnershipDeletedBy = ?
         WHERE ownershipUniqueId = ?`,
        [resolvedEndDate, now, changedBy, now, changedBy, ownershipUniqueId],
      )
    : await executor.query(
        `UPDATE VehicleOwnership
         SET ownershipEndDate = ?, vehicleOwnershipUpdatedAt = ?, vehicleOwnershipUpdatedBy = ?
         WHERE ownershipUniqueId = ?`,
        [resolvedEndDate, now, changedBy, ownershipUniqueId],
      );
  return result.affectedRows;
};

// Company -> company transfer: close the source ownership and open a new one
// for the target. Individual ownership is never touched by this helper.
const transferCompanyOwnership = async ({
  vehicleUniqueId,
  fromCompanyUniqueId,
  toCompanyUniqueId,
  transferDate,
  changedBy = null,
}) => {
  const ended = await endActiveOwnership({
    vehicleUniqueId,
    roleId: OWNER_ROLE_IDS.COMPANY,
    ownerUniqueId: fromCompanyUniqueId,
    endDate: transferDate,
    changedBy,
  });

  const created = await createVehicleOwnership({
    vehicleUniqueId,
    ownerUniqueId: toCompanyUniqueId,
    roleId: OWNER_ROLE_IDS.COMPANY,
    ownershipStartDate: transferDate,
    vehicleOwnershipCreatedBy: changedBy,
  });

  return { ended, created };
};

const getVehicleOwnershipsByFilter = async ({
  filters = {},
  page,
  limit,
  includePagination = false,
}) => {
  const parameterMapping = {
    ownershipUniqueId: "ownershipUniqueId",
    ownershipStartDate: "ownershipStartDate",
    ownershipEndDate: "ownershipEndDate",
    vehicleUniqueId: "vehicleUniqueId",
    licensePlate: "licensePlate",
    color: "color",
    vehicleTypeUniqueId: "vehicleTypeUniqueId",
    ownerUniqueId: "ownerUniqueId",
    userUniqueId: "ownerUniqueId", // legacy alias
    ownerUserUniqueId: "ownerUniqueId", // legacy alias
    roleId: "roleId",
    phoneNumber: "phoneNumber",
    email: "email",
    fullName: "fullName",
    companyName: "companyName",
    companyPhone: "companyPhone",
    companyEmail: "companyEmail",
    roleUniqueId: "roleUniqueId",
    hasOwner: "hasOwner",
    search: "search",
  };

  const where = ["VehicleOwnership.vehicleOwnershipDeletedAt IS NULL"];
  const values = [];

  for (const [paramKey, paramValue] of Object.entries(filters)) {
    if (paramValue !== undefined && paramValue !== "" && paramValue !== null) {
      if (paramKey === "hasOwner") {
        if (
          paramValue === true ||
          paramValue === "true" ||
          paramValue === "1"
        ) {
          where.push("VehicleOwnership.ownerUniqueId IS NOT NULL");
        } else if (
          paramValue === false ||
          paramValue === "false" ||
          paramValue === "0"
        ) {
          where.push("VehicleOwnership.ownerUniqueId IS NULL");
        }
      } else if (paramKey === "search") {
        const searchValue = `%${paramValue}%`;
        where.push(`(
          Vehicle.licensePlate LIKE ? OR 
          Vehicle.color LIKE ? OR 
          Users.fullName LIKE ? OR 
          Users.phoneNumber LIKE ? OR
          Users.email LIKE ? OR
          TransportCompany.companyName LIKE ? OR
          TransportCompany.companyPhone LIKE ? OR
          TransportCompany.companyEmail LIKE ?
        )`);
        values.push(
          searchValue,
          searchValue,
          searchValue,
          searchValue,
          searchValue,
          searchValue,
          searchValue,
          searchValue,
        );
      } else if (parameterMapping[paramKey]) {
        const dbColumn = parameterMapping[paramKey];
        let tablePrefix = "VehicleOwnership.";

        if (["licensePlate", "color", "vehicleId"].includes(paramKey)) {
          tablePrefix = "Vehicle.";
        } else if (
          ["phoneNumber", "email", "fullName", "userId"].includes(paramKey)
        ) {
          tablePrefix = "Users.";
        } else if (
          ["companyName", "companyPhone", "companyEmail"].includes(paramKey)
        ) {
          tablePrefix = "TransportCompany.";
        } else if (["roleName", "roleUniqueId"].includes(paramKey)) {
          tablePrefix = "Roles.";
        } else if (
          ["vehicleTypeName", "vehicleTypeId", "vehicleTypeUniqueId"].includes(
            paramKey,
          )
        ) {
          tablePrefix = "VehicleTypes.";
        }

        where.push(`${tablePrefix}${dbColumn} = ?`);
        values.push(paramValue);
      }
    }
  }

  let joinClause = `
    LEFT JOIN Users
      ON Users.userUniqueId = VehicleOwnership.ownerUniqueId
     AND VehicleOwnership.roleId IN (${OWNER_ROLE_IDS.DRIVER}, ${OWNER_ROLE_IDS.VEHICLE_OWNER})
    LEFT JOIN TransportCompany
      ON TransportCompany.companyUniqueId = VehicleOwnership.ownerUniqueId
     AND VehicleOwnership.roleId = ${OWNER_ROLE_IDS.COMPANY}
    LEFT JOIN Vehicle ON Vehicle.vehicleUniqueId = VehicleOwnership.vehicleUniqueId
    LEFT JOIN VehicleTypes ON VehicleTypes.vehicleTypeUniqueId = Vehicle.vehicleTypeUniqueId
    LEFT JOIN Roles ON Roles.roleId = VehicleOwnership.roleId
  `;

  let paginationClause = "";
  let pagination = undefined;
  if (limit) {
    const pageNum = Math.max(parseInt(page || 1), 1);
    const pageSize = Math.max(parseInt(limit), 1);
    const offset = (pageNum - 1) * pageSize;
    paginationClause = " LIMIT ? OFFSET ?";

    if (includePagination) {
      const countSql = `
        SELECT COUNT(*) AS total 
        FROM VehicleOwnership
        ${joinClause}
        ${where.length ? " WHERE " + where.join(" AND ") : ""}
      `;
      const executor = transactionStorage.getStore() || pool;
      const [countRows] = await executor.query(countSql, values);
      const total = countRows?.[0]?.total || 0;
      const totalPages = Math.ceil(total / pageSize);
      pagination = {
        currentPage: pageNum,
        totalPages,
        totalItems: total,
        itemsPerPage: pageSize,
        hasNext: pageNum < totalPages,
        hasPrev: pageNum > 1,
      };
    }

    values.push(pageSize, offset);
  }

  const sql = `
    SELECT 
      VehicleOwnership.*,
      Users.userId,
      Users.userUniqueId,
      Users.fullName,
      Users.phoneNumber,
      Users.email,
      Users.userCreatedAt,
      TransportCompany.companyId,
      TransportCompany.companyUniqueId,
      TransportCompany.companyName,
      TransportCompany.companyPhone,
      TransportCompany.companyEmail,
      Vehicle.vehicleId,
      Vehicle.vehicleUniqueId,
      Vehicle.licensePlate,
      Vehicle.color,
      Vehicle.vehicleCreatedAt,
      Vehicle.vehicleUpdatedAt,
      VehicleTypes.vehicleTypeId,
      VehicleTypes.vehicleTypeUniqueId,
      VehicleTypes.vehicleTypeName,
      VehicleTypes.vehicleTypeDescription,
      VehicleTypes.carryingCapacity,
      Roles.roleId,
      Roles.roleUniqueId,
      Roles.roleName
    FROM VehicleOwnership 
    ${joinClause}
    ${where.length ? " WHERE " + where.join(" AND ") : ""}
    ORDER BY VehicleOwnership.ownershipStartDate DESC
    ${paginationClause}
  `;

  const executor = transactionStorage.getStore() || pool;
  const [rows] = await executor.query(sql, values);

  const formattedData = rows.map((row) => {
    const roleId = Number(row.roleId);
    const ownerType = OWNER_TYPE_BY_ROLE_ID[roleId] || "unknown";
    const isCompany = roleId === OWNER_ROLE_IDS.COMPANY;

    return {
      ownership: {
        ownershipId: row.ownershipId,
        ownershipUniqueId: row.ownershipUniqueId,
        vehicleUniqueId: row.vehicleUniqueId,
        ownerUniqueId: row.ownerUniqueId,
        roleId,
        ownerType,
        startDate: row.ownershipStartDate,
        endDate: row.ownershipEndDate,
      },
      owner: row.ownerUniqueId
        ? isCompany
          ? {
              type: "company",
              companyId: row.companyId,
              companyUniqueId: row.ownerUniqueId,
              companyName: row.companyName,
              companyPhone: row.companyPhone,
              companyEmail: row.companyEmail,
              roleName: row.roleName,
            }
          : {
              type: ownerType,
              userId: row.userId,
              userUniqueId: row.ownerUniqueId,
              fullName: row.fullName,
              phoneNumber: row.phoneNumber,
              email: row.email,
              roleName: row.roleName,
              userCreatedAt: row.userCreatedAt,
            }
        : null,
      vehicle: {
        id: row.vehicleId,
        uniqueId: row.vehicleUniqueId,
        licensePlate: row.licensePlate,
        color: row.color,
        vehicleTypeId: row.vehicleTypeId,
        vehicleTypeUniqueId: row.vehicleTypeUniqueId,
        vehicleTypeName: row.vehicleTypeName,
        vehicleTypeDescription: row.vehicleTypeDescription,
        carryingCapacity: row.carryingCapacity,
        createdAt: row.vehicleCreatedAt,
        updatedAt: row.vehicleUpdatedAt,
      },
      role: {
        id: roleId,
        uniqueId: row.roleUniqueId,
        name: row.roleName,
      },
    };
  });

  if (includePagination && limit) {
    return {
      message: "Vehicle ownership operation completed",
      data: formattedData,
      pagination,
    };
  }
  return {
    message: "Vehicle ownership operation completed",
    data: formattedData,
  };
};

module.exports = {
  OWNER_ROLE_IDS,
  createVehicleOwnership,
  updateVehicleOwnership,
  deleteVehicleOwnership,
  deleteCompanyOwnedOwnership,
  getActiveOwnership,
  endActiveOwnership,
  transferCompanyOwnership,
  getVehicleOwnershipsByFilter,
};
