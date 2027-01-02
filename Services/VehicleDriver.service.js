const { pool } = require("../Middleware/Database.config");
const { v4: uuidv4 } = require("uuid");
const { currentDate } = require("../Utils/CurrentDate");
const AppError = require("../Utils/AppError");

const { transactionStorage } = require("../Utils/TransactionContext");
const { PAGINATION } = require("../Utils/Constants");
const { usersRoles, USER_STATUS } = require("../Utils/ListOfSeedData");
const { insertHistoryRecord } = require("./History/History.service");
const {
  assertDriverHasNoOtherActiveCompanyAssociation,
} = require("./DriverCompanyAssociation.service");

const DRIVER_LINK_STATUSES = ["active", "inactive"];

/**
 * A driver can be linked to their first vehicle while still inactive for the
 * normal onboarding reasons (no vehicle yet, missing/pending/rejected docs, or
 * no subscription). Only terminal/administrative blocks prevent a link.
 */
const BLOCKED_DRIVER_STATUSES = new Set([
  USER_STATUS.INACTIVE_USER_IS_BANNED_BY_ADMIN,
  USER_STATUS.ACCOUNT_DELETED,
  USER_STATUS.GRACE_PERIOD_EXPIRED,
]);

/** Use the active transaction when present, otherwise an explicit connection or the pool. */
const getExecutor = (connection = null) =>
  transactionStorage.getStore() || connection || pool;

/**
 * `assignmentStatus` was the old name on VehicleDriver. Accept it as a legacy
 * input alias, but make `driverLinkStatus` the canonical name everywhere.
 */
const resolveDriverLinkStatus = (data = {}, { required = false } = {}) => {
  const hasCanonical = data.driverLinkStatus !== undefined;
  const hasLegacy = data.assignmentStatus !== undefined;
  if (!hasCanonical && !hasLegacy) {
    if (required) {
      throw new AppError("Missing driverLinkStatus", AppError.BAD_REQUEST);
    }
    return { provided: false, value: "active" };
  }
  if (
    hasCanonical &&
    hasLegacy &&
    data.driverLinkStatus !== data.assignmentStatus
  ) {
    throw new AppError(
      "driverLinkStatus conflicts with legacy assignmentStatus",
      AppError.BAD_REQUEST,
    );
  }
  const value = hasCanonical ? data.driverLinkStatus : data.assignmentStatus;
  if (!DRIVER_LINK_STATUSES.includes(value)) {
    throw new AppError("Invalid driverLinkStatus", AppError.BAD_REQUEST);
  }
  return { provided: true, value };
};

/** Ensure the vehicle exists and has not been soft-deleted. */
const assertVehicleIsActive = async (vehicleUniqueId, executor) => {
  if (!vehicleUniqueId) {
    throw new AppError("Missing vehicleUniqueId", AppError.BAD_REQUEST);
  }
  const [rows] = await executor.query(
    `SELECT vehicleUniqueId, vehicleDeletedAt
       FROM Vehicle
      WHERE vehicleUniqueId = ?
      LIMIT 1`,
    [vehicleUniqueId],
  );
  const vehicle = rows[0];
  if (!vehicle || vehicle.vehicleDeletedAt) {
    throw new AppError("Vehicle not found", AppError.NOT_FOUND);
  }
};

/** Ensure the target user is a driver who is allowed to hold a vehicle link. */
const assertDriverIsAssignable = async (driverUserUniqueId, executor) => {
  if (!driverUserUniqueId) {
    throw new AppError("Missing driverUserUniqueId", AppError.BAD_REQUEST);
  }
  const [rows] = await executor.query(
    `SELECT u.userUniqueId, ursc.statusId
       FROM Users u
       INNER JOIN UserRole ur
         ON ur.userUniqueId = u.userUniqueId
        AND ur.userRoleDeletedAt IS NULL
       INNER JOIN UserRoleStatusCurrent ursc
         ON ursc.userRoleId = ur.userRoleId
      WHERE u.userUniqueId = ?
        AND u.userDeletedAt IS NULL
        AND COALESCE(u.isDeleted, 0) = 0
        AND ur.roleId = ?
      LIMIT 1`,
    [driverUserUniqueId, usersRoles.driverRoleId],
  );

  const driver = rows[0];
  if (!driver || BLOCKED_DRIVER_STATUSES.has(Number(driver.statusId))) {
    throw new AppError(
      "Driver not found or not assignable",
      AppError.BAD_REQUEST,
    );
  }
};

/**
 * When a company admin supplies companyUniqueId, verify the vehicle is really
 * in that company's active fleet. This keeps the generic VehicleDriver route
 * usable by driver clients while protecting company-scoped requests.
 */
const assertCompanyOwnsVehicle = async (
  companyUniqueId,
  vehicleUniqueId,
  executor,
) => {
  if (!companyUniqueId) return;
  const [rows] = await executor.query(
    `SELECT companyVehicleUniqueId
       FROM CompanyVehicle
      WHERE companyUniqueId = ?
        AND vehicleUniqueId = ?
        AND approvalStatus = 'approved'
        AND fleetAvailabilityStatus = 'active'
        AND companyVehicleDeletedAt IS NULL
      LIMIT 1`,
    [companyUniqueId, vehicleUniqueId],
  );
  if (!rows.length) {
    throw new AppError(
      "Vehicle does not belong to this company",
      AppError.FORBIDDEN,
    );
  }
};

/** Reject a second active driver link for the same vehicle. */
const assertNoOtherActiveLink = async (
  vehicleUniqueId,
  driverUserUniqueId,
  executor,
  excludeVehicleDriverUniqueId = null,
) => {
  const [rows] = await executor.query(
    `SELECT vehicleDriverUniqueId, driverUserUniqueId
       FROM VehicleDriver
      WHERE vehicleUniqueId = ?
        AND driverLinkStatus = 'active'
        AND vehicleDriverDeletedAt IS NULL
        ${excludeVehicleDriverUniqueId ? "AND vehicleDriverUniqueId <> ?" : ""}
      LIMIT 1`,
    excludeVehicleDriverUniqueId
      ? [vehicleUniqueId, excludeVehicleDriverUniqueId]
      : [vehicleUniqueId],
  );
  const existing = rows[0];
  if (!existing) return;
  if (existing.driverUserUniqueId === driverUserUniqueId) {
    throw new AppError("Vehicle is already reserved by you", AppError.BAD_REQUEST);
  }
  throw new AppError(
    "Vehicle is already reserved by another user",
    AppError.BAD_REQUEST,
  );
};

/**
 * Reject a second active company-fleet association for the same driver.
 * A driver may be linked to vehicles, but only one active link may point to a
 * vehicle that is currently in an active company fleet; otherwise driver/account
 * shows multiple active fleet companies and dispatch ownership becomes ambiguous.
 */
const assertNoOtherActiveFleetAssociation = async (
  driverUserUniqueId,
  executor,
  excludeVehicleDriverUniqueId = null,
) => {
  const [rows] = await executor.query(
    `SELECT vd.vehicleDriverUniqueId, vd.vehicleUniqueId, cv.companyUniqueId
       FROM VehicleDriver vd
       JOIN CompanyVehicle cv
         ON cv.vehicleUniqueId = vd.vehicleUniqueId
        AND cv.approvalStatus = 'approved'
        AND cv.fleetAvailabilityStatus = 'active'
        AND cv.companyVehicleDeletedAt IS NULL
      WHERE vd.driverUserUniqueId = ?
        AND vd.driverLinkStatus = 'active'
        AND vd.vehicleDriverDeletedAt IS NULL
        AND vd.assignmentEndDate IS NULL
        ${excludeVehicleDriverUniqueId ? "AND vd.vehicleDriverUniqueId <> ?" : ""}
      LIMIT 1`,
    excludeVehicleDriverUniqueId
      ? [driverUserUniqueId, excludeVehicleDriverUniqueId]
      : [driverUserUniqueId],
  );
  if (rows.length > 0) {
    throw new AppError(
      "Driver already has an active fleet association. Deactivate the current fleet/driver link before adding another.",
      AppError.CONFLICT,
    );
  }
};

// Create a new VehicleDriver assignment
const createVehicleDriver = async (data, options = {}) => {
  const {
    vehicleUniqueId,
    driverUserUniqueId,
    companyUniqueId,
    assignmentStartDate = currentDate(),
    assignmentEndDate = null,
    vehicleDriverCreatedBy,
    connection = null, // Optional connection for transaction
  } = data || {};
  const { value: driverLinkStatus } = resolveDriverLinkStatus(data);
  const executor = getExecutor(connection);

  // Basic validation
  if (!vehicleUniqueId || !driverUserUniqueId) {
    throw new AppError("Missing required fields", AppError.BAD_REQUEST);
  }
  if (
    assignmentEndDate &&
    new Date(assignmentEndDate).getTime() < new Date(assignmentStartDate).getTime()
  ) {
    throw new AppError(
      "assignmentEndDate cannot be before assignmentStartDate",
      AppError.BAD_REQUEST,
    );
  }

  await assertVehicleIsActive(vehicleUniqueId, executor);
  await assertDriverIsAssignable(driverUserUniqueId, executor);
  // Internal callers creating the vehicle and CompanyVehicle fleet link in the
  // same transaction pass skipCompanyFleetCheck=true via the options parameter
  // (never from req.body) because CompanyVehicle is inserted immediately after.
  if (!options?.skipCompanyFleetCheck) {
    await assertCompanyOwnsVehicle(companyUniqueId, vehicleUniqueId, executor);
  }
  await assertNoOtherActiveLink(vehicleUniqueId, driverUserUniqueId, executor);
  if (driverLinkStatus === "active") {
    await assertNoOtherActiveFleetAssociation(driverUserUniqueId, executor);
    await assertDriverHasNoOtherActiveCompanyAssociation(driverUserUniqueId, {
      allowedCompanyUniqueIds: companyUniqueId ? [companyUniqueId] : [],
      executor,
    });
  }

  const vehicleDriverUniqueId = uuidv4();
  const sql = `
    INSERT INTO VehicleDriver (
      vehicleDriverUniqueId,
      vehicleUniqueId,
      driverUserUniqueId,
      driverLinkStatus,
      assignmentStartDate,
      assignmentEndDate,
      vehicleDriverCreatedBy,
      vehicleDriverCreatedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `;

  const [result] = await executor.query(sql, [
    vehicleDriverUniqueId,
    vehicleUniqueId,
    driverUserUniqueId,
    driverLinkStatus,
    assignmentStartDate,
    assignmentEndDate,
    vehicleDriverCreatedBy,
    currentDate(),
  ]);

  if (!result.affectedRows) {
    throw new AppError("Insert failed", AppError.INTERNAL_SERVER_ERROR);
  }

  return {
    message: "Vehicle driver assigned",
    data: {
      vehicleDriverUniqueId,
      vehicleUniqueId,
      driverUserUniqueId,
      assignmentStartDate,
      assignmentEndDate,
      driverLinkStatus,
      // Legacy alias kept so existing clients do not break.
      assignmentStatus: driverLinkStatus,
    },
  };
};

// Consolidated, secure, paginated GET
const getVehicleDrivers = async (filters = {}) => {
  const {
    vehicleDriverUniqueId,
    vehicleUniqueId,
    driverUserUniqueId,
    phoneNumber,
    driverLinkStatus,
    assignmentStatus, // legacy query alias
    assignmentStartStart, // range for assignmentStartDate
    assignmentStartEnd,
    assignmentEndStart, // range for assignmentEndDate
    assignmentEndEnd,
    createdStart,
    createdEnd,
    updatedStart,
    updatedEnd,
    page = 1,
    limit = 10,
    sortBy = "vehicleDriverCreatedAt",
    sortOrder = "DESC",
  } = filters;
  const where = [];
  const params = [];

  if (vehicleDriverUniqueId) {
    where.push("vd.vehicleDriverUniqueId = ?");
    params.push(vehicleDriverUniqueId);
  }
  if (vehicleUniqueId) {
    where.push("vd.vehicleUniqueId = ?");
    params.push(vehicleUniqueId);
  }

  if (driverUserUniqueId) {
    where.push("vd.driverUserUniqueId = ?");
    params.push(driverUserUniqueId);
  }
  if (phoneNumber) {
    where.push(
      "EXISTS (SELECT 1 FROM Users dr WHERE dr.userUniqueId = vd.driverUserUniqueId AND dr.phoneNumber = ?)",
    );
    params.push(phoneNumber);
  }
  const statusFilter = resolveDriverLinkStatus(
    { driverLinkStatus, assignmentStatus },
    { required: false },
  );
  if (statusFilter.provided) {
    where.push("vd.driverLinkStatus = ?");
    params.push(statusFilter.value);
  }
  if (assignmentStartStart) {
    where.push("vd.assignmentStartDate >= ?");
    params.push(assignmentStartStart);
  }
  if (assignmentStartEnd) {
    where.push("vd.assignmentStartDate <= ?");
    params.push(assignmentStartEnd);
  }
  if (assignmentEndStart) {
    where.push("vd.assignmentEndDate >= ?");
    params.push(assignmentEndStart);
  }
  if (assignmentEndEnd) {
    where.push("vd.assignmentEndDate <= ?");
    params.push(assignmentEndEnd);
  }
  if (createdStart) {
    where.push("vd.vehicleDriverCreatedAt >= ?");
    params.push(createdStart);
  }
  if (createdEnd) {
    where.push("vd.vehicleDriverCreatedAt <= ?");
    params.push(createdEnd);
  }
  if (updatedStart) {
    where.push("vd.vehicleDriverUpdatedAt >= ?");
    params.push(updatedStart);
  }
  if (updatedEnd) {
    where.push("vd.vehicleDriverUpdatedAt <= ?");
    params.push(updatedEnd);
  }

  const whereClause = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const numPage = Math.max(1, Number(page) || 1);
  const numLimit = Math.max(1, Math.min(Number(limit) || PAGINATION.DEFAULT_PAGE_SIZE, PAGINATION.MAX_PAGE_SIZE));
  const offset = (numPage - 1) * numLimit;

  const sortableMap = {
    createdAt: "vd.vehicleDriverCreatedAt",
    updatedAt: "vd.vehicleDriverUpdatedAt",
    assignmentStartDate: "vd.assignmentStartDate",
    assignmentEndDate: "vd.assignmentEndDate",
  };
  const safeSortBy = sortableMap[sortBy] || "vd.vehicleDriverCreatedAt";
  const safeSortOrder =
    String(sortOrder).toUpperCase() === "ASC" ? "ASC" : "DESC";

  const sql = `
    SELECT 
      vd.*, 
      v.vehicleTypeUniqueId, v.licensePlate, v.color,
      vt.*,
      vo.ownerUniqueId,
      vo.roleId AS vehicleOwnerRoleId,
      ownerUser.fullName AS ownerUserFullName,
      ownerUser.phoneNumber AS ownerUserPhoneNumber,
      ownerCompany.companyName AS ownerCompanyName,
      ownerCompany.companyPhone AS ownerCompanyPhone,
      ownerCompany.companyEmail AS ownerCompanyEmail,
      fleetCompany.companyUniqueId AS companyUniqueId,
      fleetCompany.companyName AS companyName,
      fleetCompany.companyPhone AS companyPhone
    FROM VehicleDriver vd
    LEFT JOIN   Vehicle v ON vd.vehicleUniqueId = v.vehicleUniqueId
    LEFT JOIN VehicleTypes vt ON v.   vehicleTypeUniqueId = vt.vehicleTypeUniqueId
    LEFT JOIN VehicleOwnership vo
      ON vo.ownershipId = (
        SELECT activeOwnership.ownershipId
        FROM VehicleOwnership activeOwnership
        WHERE activeOwnership.vehicleUniqueId = v.vehicleUniqueId
          AND activeOwnership.ownershipEndDate IS NULL
          AND activeOwnership.vehicleOwnershipDeletedAt IS NULL
        ORDER BY activeOwnership.ownershipStartDate DESC,
                 activeOwnership.ownershipId DESC
        LIMIT 1
      )
    LEFT JOIN Users ownerUser
      ON ownerUser.userUniqueId = vo.ownerUniqueId
      AND vo.roleId IN (${usersRoles.driverRoleId}, ${usersRoles.vehicleOwnerRoleId})
    LEFT JOIN TransportCompany ownerCompany
      ON ownerCompany.companyUniqueId = vo.ownerUniqueId
      AND vo.roleId = ${usersRoles.companyRoleId}
      AND ownerCompany.isDeleted = 0
    LEFT JOIN CompanyVehicle activeFleet
      ON activeFleet.companyVehicleUniqueId = (
        SELECT currentFleet.companyVehicleUniqueId
        FROM CompanyVehicle currentFleet
        WHERE currentFleet.vehicleUniqueId = v.vehicleUniqueId
          AND currentFleet.companyVehicleDeletedAt IS NULL
          AND currentFleet.assignmentEndDate IS NULL
        ORDER BY currentFleet.assignmentStartDate DESC,
                 currentFleet.companyVehicleCreatedAt DESC
        LIMIT 1
      )
    LEFT JOIN TransportCompany fleetCompany
      ON fleetCompany.companyUniqueId = activeFleet.companyUniqueId
      AND fleetCompany.isDeleted = 0
    ${whereClause}
    ORDER BY ${safeSortBy} ${safeSortOrder}
    LIMIT ? OFFSET ?
  `;
  const countSql = `
    SELECT COUNT(*) as total
    FROM VehicleDriver vd
    LEFT JOIN Users dr ON vd.driverUserUniqueId = dr.userUniqueId
     ${whereClause}
  `;

  const executor = transactionStorage.getStore() || pool;
  const [rows] = await executor.query(sql, [...params, numLimit, offset]);
  const [countRows] = await executor.query(countSql, params);
  const total = countRows[0]?.total || 0;
  const totalPages = Math.ceil(total / numLimit);

  return {
    message: "Vehicle driver operation completed",
    data: (rows || []).map((row) => {
      const ownerRoleId = Number(row.vehicleOwnerRoleId);
      const isCompanyOwner = ownerRoleId === usersRoles.companyRoleId;
      const ownerType = isCompanyOwner
        ? "company"
        : ownerRoleId === usersRoles.driverRoleId
          ? "driver"
          : ownerRoleId === usersRoles.vehicleOwnerRoleId
            ? "otherindividual"
            : "unknown";

      return {
        ...row,
        ownerType,
        ownerFullName: isCompanyOwner
          ? row.ownerCompanyName
          : row.ownerUserFullName,
        ownerPhoneNumber: isCompanyOwner
          ? row.ownerCompanyPhone
          : row.ownerUserPhoneNumber,
        ownerCompanyName: isCompanyOwner ? row.ownerCompanyName : null,
        ownerCompanyPhone: isCompanyOwner ? row.ownerCompanyPhone : null,
        ownerCompanyEmail: isCompanyOwner ? row.ownerCompanyEmail : null,
        companyName:
          row.companyName || (isCompanyOwner ? row.ownerCompanyName : null),
        companyPhone:
          row.companyPhone || (isCompanyOwner ? row.ownerCompanyPhone : null),
        // Legacy alias kept so existing clients do not break.
        assignmentStatus: row.driverLinkStatus,
      };
    }),
    pagination: {
      currentPage: numPage,
      limit: numLimit,
      totalItems: total,
      totalPages,
    },
  };
};

// Update assignment
const updateVehicleDriverByUniqueId = async (
  vehicleDriverUniqueId,
  data = {},
) => {
  if (!vehicleDriverUniqueId) {
    throw new AppError("Missing ID", AppError.BAD_REQUEST);
  }

  const executor = getExecutor();
  const [existingRows] = await executor.query(
    `SELECT *
       FROM VehicleDriver
      WHERE vehicleDriverUniqueId = ?
        AND vehicleDriverDeletedAt IS NULL
      LIMIT 1`,
    [vehicleDriverUniqueId],
  );
  const existing = existingRows[0];
  if (!existing) {
    throw new AppError("Assignment not found", AppError.NOT_FOUND);
  }

  const fields = [];
  const params = [];

  if (data.vehicleUniqueId) {
    fields.push("vehicleUniqueId = ?");
    params.push(data.vehicleUniqueId);
  }
  if (data.driverUserUniqueId) {
    fields.push("driverUserUniqueId = ?");
    params.push(data.driverUserUniqueId);
  }
  const statusUpdate = resolveDriverLinkStatus(data, { required: false });
  if (statusUpdate.provided) {
    fields.push("driverLinkStatus = ?");
    params.push(statusUpdate.value);
  }
  if (data.assignmentStartDate) {
    fields.push("assignmentStartDate = ?");
    params.push(data.assignmentStartDate);
  }
  if (typeof data.assignmentEndDate !== "undefined") {
    fields.push("assignmentEndDate = ?");
    params.push(data.assignmentEndDate);
  }

  if (!fields.length) {
    throw new AppError("No fields to update", AppError.BAD_REQUEST);
  }

  const nextVehicleUniqueId = data.vehicleUniqueId || existing.vehicleUniqueId;
  const nextDriverUserUniqueId =
    data.driverUserUniqueId || existing.driverUserUniqueId;
  const nextStartDate = data.assignmentStartDate || existing.assignmentStartDate;
  const nextEndDate =
    typeof data.assignmentEndDate !== "undefined"
      ? data.assignmentEndDate
      : existing.assignmentEndDate;
  const nextStatus = statusUpdate.provided
    ? statusUpdate.value
    : existing.driverLinkStatus;

  if (
    nextEndDate &&
    new Date(nextEndDate).getTime() < new Date(nextStartDate).getTime()
  ) {
    throw new AppError(
      "assignmentEndDate cannot be before assignmentStartDate",
      AppError.BAD_REQUEST,
    );
  }

  // Validate only what actually changes, plus company ownership when supplied.
  if (data.vehicleUniqueId) {
    await assertVehicleIsActive(data.vehicleUniqueId, executor);
  }
  if (data.driverUserUniqueId) {
    await assertDriverIsAssignable(data.driverUserUniqueId, executor);
  }
  await assertCompanyOwnsVehicle(
    data.companyUniqueId,
    nextVehicleUniqueId,
    executor,
  );
  if (nextStatus === "active") {
    await assertNoOtherActiveLink(
      nextVehicleUniqueId,
      nextDriverUserUniqueId,
      executor,
      vehicleDriverUniqueId,
    );
    await assertNoOtherActiveFleetAssociation(
      nextDriverUserUniqueId,
      executor,
      vehicleDriverUniqueId,
    );
    await assertDriverHasNoOtherActiveCompanyAssociation(
      nextDriverUserUniqueId,
      {
        allowedCompanyUniqueIds: data.companyUniqueId
          ? [data.companyUniqueId]
          : [],
        excludeVehicleDriverUniqueId: vehicleDriverUniqueId,
        executor,
      },
    );
  }

  const sql = `UPDATE VehicleDriver SET ${fields.join(
    ", ",
  )}, vehicleDriverUpdatedAt = ? WHERE vehicleDriverUniqueId = ?`;
  params.push(currentDate(), vehicleDriverUniqueId);

  await insertHistoryRecord({
    sourceTable: "VehicleDriver",
    conditions: { vehicleDriverUniqueId },
    changeType: "UPDATE",
  });

  const [result] = await executor.query(sql, params);
  if (!result.affectedRows) {
    throw new AppError("Update failed or assignment not found", AppError.NOT_FOUND);
  }

  // Fetch the final row so the controller can refresh status and the client can
  // refresh its cached fleet without another request.
  const [[record]] = await executor.query(
    `SELECT vehicleDriverUniqueId, vehicleUniqueId, driverUserUniqueId,
            driverLinkStatus, assignmentStartDate, assignmentEndDate
       FROM VehicleDriver
      WHERE vehicleDriverUniqueId = ?
      LIMIT 1`,
    [vehicleDriverUniqueId],
  );

  return {
    message: "Vehicle driver assigned",
    data: {
      updated: true,
      vehicleDriverUniqueId: record?.vehicleDriverUniqueId,
      vehicleUniqueId: record?.vehicleUniqueId,
      driverUserUniqueId: record?.driverUserUniqueId,
      // The controller refreshes both drivers' pool status after commit.
      previousDriverUserUniqueId: existing.driverUserUniqueId,
      driverLinkStatus: record?.driverLinkStatus,
      assignmentStartDate: record?.assignmentStartDate,
      assignmentEndDate: record?.assignmentEndDate,
      // Legacy alias kept so existing clients do not break.
      assignmentStatus: record?.driverLinkStatus,
    },
  };
};

// Delete assignment
const deleteVehicleDriverByUniqueId = async (
  vehicleDriverUniqueId,
  data = {},
) => {
  if (!vehicleDriverUniqueId) {
    throw new AppError("Missing ID", AppError.BAD_REQUEST);
  }

  const executor = getExecutor();
  // Get the record before deletion to get driverUserUniqueId and vehicle.
  const [existingRecord] = await executor.query(
    `SELECT vehicleUniqueId, driverUserUniqueId
       FROM VehicleDriver
      WHERE vehicleDriverUniqueId = ?
        AND vehicleDriverDeletedAt IS NULL
      LIMIT 1`,
    [vehicleDriverUniqueId],
  );

  if (existingRecord.length === 0) {
    throw new AppError("Assignment not found", AppError.NOT_FOUND);
  }

  const { vehicleUniqueId, driverUserUniqueId } = existingRecord[0];
  await assertCompanyOwnsVehicle(data.companyUniqueId, vehicleUniqueId, executor);

  await insertHistoryRecord({
    sourceTable: "VehicleDriver",
    conditions: { vehicleDriverUniqueId },
    changeType: "DELETE",
  });

  const [result] = await executor.query(
    `DELETE FROM VehicleDriver WHERE vehicleDriverUniqueId = ?`,
    [vehicleDriverUniqueId],
  );
  if (!result.affectedRows) {
    throw new AppError("Delete failed or assignment not found", AppError.NOT_FOUND);
  }

  return {
    message: "Vehicle driver unassigned",
    data: { deleted: true, vehicleDriverUniqueId, vehicleUniqueId, driverUserUniqueId },
  };
};

module.exports = {
  createVehicleDriver,
  getVehicleDrivers,
  updateVehicleDriverByUniqueId,
  deleteVehicleDriverByUniqueId,
};
