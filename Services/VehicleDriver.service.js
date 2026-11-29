const { getData } = require("../CRUD/Read/ReadData");
const { pool } = require("../Middleware/Database.config");
const { v4: uuidv4 } = require("uuid");
const { currentDate } = require("../Utils/CurrentDate");
const AppError = require("../Utils/AppError");

const { transactionStorage } = require("../Utils/TransactionContext");
const { PAGINATION } = require("../Utils/Constants");
const { insertHistoryRecord } = require("./History/History.service");

const DRIVER_LINK_STATUSES = ["active", "inactive"];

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

// Create a new VehicleDriver assignment
const createVehicleDriver = async (data) => {
  const {
    vehicleUniqueId,
    driverUserUniqueId,
    assignmentStartDate = currentDate(),
    assignmentEndDate = null,
    vehicleDriverCreatedBy,
    connection = null, // Optional connection for transaction
  } = data || {};
  const { value: driverLinkStatus } = resolveDriverLinkStatus(data);

  // Basic validation
  if (!vehicleUniqueId || !driverUserUniqueId) {
    throw new AppError("Missing required fields", AppError.BAD_REQUEST);
  }

  // first check if this vehicle is reserved by another user driver
  const vehicleDriver = await getData({
    tableName: "VehicleDriver",
    conditions: { vehicleUniqueId, driverLinkStatus: "active" },
    connection,
  });
  // if vehicle is reserved by current user driver
  for (let data of vehicleDriver) {
    if (
      data.driverUserUniqueId === driverUserUniqueId &&
      data.driverLinkStatus === "active"
    ) {
      throw new AppError("Vehicle is already reserved by you", AppError.BAD_REQUEST);
    }
  }
  // if vehicle is reserved by another user driver
  if (vehicleDriver.length) {
    throw new AppError("Vehicle is already reserved by another user", AppError.BAD_REQUEST);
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

  const queryExecutor = transactionStorage.getStore() || connection || pool;
  const [result] = await queryExecutor.query(sql, [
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
    where.push("dr.phoneNumber = ?");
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
      dr.fullName, dr.phoneNumber
    FROM VehicleDriver vd
    LEFT JOIN   Vehicle v ON vd.vehicleUniqueId = v.vehicleUniqueId
    LEFT JOIN VehicleTypes vt ON v.   vehicleTypeUniqueId = vt.vehicleTypeUniqueId
    LEFT JOIN Users dr ON vd.driverUserUniqueId = dr.userUniqueId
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
    data: (rows || []).map((row) => ({
      ...row,
      // Legacy alias kept so existing clients do not break.
      assignmentStatus: row.driverLinkStatus,
    })),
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

  const fields = [];
  const params = [];

  if (data.vehicleUniqueId) {
    fields.push("vehicleUniqueId = ?");
    params.push(data.vehicleUniqueId);
  }
  if (data.ownerUserUniqueId) {
    fields.push("ownerUserUniqueId = ?");
    params.push(data.ownerUserUniqueId);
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

  const sql = `UPDATE VehicleDriver SET ${fields.join(
    ", ",
  )}, vehicleDriverUpdatedAt = ? WHERE vehicleDriverUniqueId = ?`;
  params.push(currentDate(), vehicleDriverUniqueId);

  await insertHistoryRecord({
    sourceTable: "VehicleDriver",
    conditions: { vehicleDriverUniqueId },
    changeType: "UPDATE",
  });

  const executor = transactionStorage.getStore() || pool;
  const [result] = await executor.query(sql, params);
  if (!result.affectedRows) {
    throw new AppError("Update failed or assignment not found", AppError.NOT_FOUND);
  }

  // Fetch driverUserUniqueId so controller can refresh status post-commit.
  // Single PK lookup — negligible cost even inside transaction.
  const [[record]] = await executor.query(
    "SELECT driverUserUniqueId FROM VehicleDriver WHERE vehicleDriverUniqueId = ? LIMIT 1",
    [vehicleDriverUniqueId],
  );

  return {
    message: "Vehicle driver assigned",
    data: { updated: true, driverUserUniqueId: record?.driverUserUniqueId },
  };
};

// Delete assignment
const deleteVehicleDriverByUniqueId = async (vehicleDriverUniqueId) => {
  if (!vehicleDriverUniqueId) {
    throw new AppError("Missing ID", AppError.BAD_REQUEST);
  }

  // Get the record before deletion to get driverUserUniqueId
  const executor = transactionStorage.getStore() || pool;
  const [existingRecord] = await executor.query(
    "SELECT driverUserUniqueId FROM VehicleDriver WHERE vehicleDriverUniqueId = ?",
    [vehicleDriverUniqueId],
  );

  if (existingRecord.length === 0) {
    throw new AppError("Assignment not found", AppError.NOT_FOUND);
  }

  const driverUserUniqueId = existingRecord[0].driverUserUniqueId;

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

  return { message: "Vehicle driver assigned", data: { deleted: true, driverUserUniqueId } };
};

module.exports = {
  createVehicleDriver,
  getVehicleDrivers,
  updateVehicleDriverByUniqueId,
  deleteVehicleDriverByUniqueId,
};
