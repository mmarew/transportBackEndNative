const { pool } = require("../Middleware/Database.config");
const { v4: uuidv4 } = require("uuid");
const { currentDate } = require("../Utils/CurrentDate");
const AppError = require("../Utils/AppError");
const { transactionStorage } = require("../Utils/TransactionContext");
const { insertHistoryRecord } = require("./History/History.service");
const { usersRoles } = require("../Utils/ListOfSeedData");

// Each wallet owner may only pick the deposit sources that belong to it. The
// role comes from the session token, never from the client.
const ROLE_DEPOSIT_SOURCE_KEYS = {
  [usersRoles.driverRoleId]: "Driver",
  [usersRoles.companyAdminRoleId]: "Transport company",
  [usersRoles.dispatcherRoleId]: "Transport company",
};

// Create
const createDepositSource = async ({ sourceKey, sourceLabel, user }) => {
  const depositSourceUniqueId = uuidv4();

  const executor = transactionStorage.getStore() || pool;
  const checkSql = `SELECT * FROM DepositSource WHERE sourceKey = ?`;
  const [existing] = await executor.query(checkSql, [sourceKey]);

  if (existing.length > 0) {
    return { message: "Deposit source already exists", data: { ...existing[0] } };
  }

  const createdBy = user?.userUniqueId || depositSourceUniqueId;
  const sql = `
    INSERT INTO DepositSource (depositSourceUniqueId, sourceKey, sourceLabel, depositSourceCreatedBy, depositSourceCreatedAt)
    VALUES (?, ?, ?, ?, ?)
  `;
  await executor.query(sql, [
    depositSourceUniqueId,
    sourceKey,
    sourceLabel,
    createdBy,
    currentDate(),
  ]);

  return {
    message: "Deposit source created successfully",
    data: {
      depositSourceUniqueId,
      sourceKey,
      sourceLabel,
    },
  };
};

// Get all — soft-deleted rows are never listed.
// Drivers get the Driver source, company admins and dispatchers the Transport
// company source. Platform admins get everything, or one sourceKey if asked.
const getAllDepositSources = async (filters = {}, user = {}) => {
  const executor = transactionStorage.getStore() || pool;
  const clauses = ["depositSourceDeletedAt IS NULL"];
  const params = [];

  const roleSourceKey = ROLE_DEPOSIT_SOURCE_KEYS[user?.roleId];
  const sourceKey = roleSourceKey || filters?.sourceKey;
  if (sourceKey) {
    clauses.push("sourceKey = ?");
    params.push(sourceKey);
  }

  const sql = `SELECT * FROM DepositSource WHERE ${clauses.join(" AND ")} ORDER BY depositSourceCreatedAt DESC`;
  const [result] = await executor.query(sql, params);
  return { message: "Deposit sources fetched successfully", data: result };
};

// Get by UUID
const getDepositSourceByUniqueId = async (depositSourceUniqueId) => {
  const executor = transactionStorage.getStore() || pool;
  const sql = `SELECT * FROM DepositSource WHERE depositSourceUniqueId = ?`;
  const [result] = await executor.query(sql, [depositSourceUniqueId]);

  if (result.length === 0) {
    throw new AppError("Deposit source not found", AppError.NOT_FOUND);
  }

  return { message: "Deposit source fetched successfully", data: result[0] };
};

// Update by UUID
const updateDepositSourceByUniqueId = async (
  depositSourceUniqueId,
  data,
  user,
) => {
  const userUniqueId = user?.userUniqueId;
  const setParts = [];
  const values = [];

  // Build dynamic SET clause based on provided fields
  if (data.sourceKey !== undefined) {
    setParts.push("sourceKey = ?");
    values.push(data.sourceKey);
  }
  if (data.sourceLabel !== undefined) {
    setParts.push("sourceLabel = ?");
    values.push(data.sourceLabel);
  }

  // Check if any fields were provided to update
  if (setParts.length === 0) {
    throw new AppError("No fields provided to update", AppError.BAD_REQUEST);
  }

  // Always update audit fields
  setParts.push("depositSourceUpdatedBy = ?");
  values.push(userUniqueId);
  setParts.push("depositSourceUpdatedAt = ?");
  values.push(currentDate());

  values.push(depositSourceUniqueId);
  const sql = `UPDATE DepositSource SET ${setParts.join(", ")} WHERE depositSourceUniqueId = ? AND depositSourceDeletedAt IS NULL`;

  await insertHistoryRecord({
    sourceTable: "DepositSource",
    conditions: { depositSourceUniqueId },
    changeType: "UPDATE",
    changedByUserId: userUniqueId,
  });

  const executor = transactionStorage.getStore() || pool;
  const [result] = await executor.query(sql, values);

  if (result.affectedRows === 0) {
    throw new AppError("Failed to update deposit source", AppError.INTERNAL_SERVER_ERROR);
  }

  return {
    message: "Deposit source updated successfully",
    data: { depositSourceUniqueId, ...data },
  };
};

// Delete by UUID
const deleteDepositSourceByUniqueId = async (depositSourceUniqueId, user) => {
  const executor = transactionStorage.getStore() || pool;
  // first check if it was deleted before
  const checkDeletedSql = `SELECT depositSourceDeletedAt FROM DepositSource WHERE depositSourceUniqueId = ?`;
  const [existing] = await executor.query(checkDeletedSql, [depositSourceUniqueId]);

  if (existing.length === 0) {
    throw new AppError("Deposit source not found", AppError.NOT_FOUND);
  }

  if (existing[0].depositSourceDeletedAt) {
    throw new AppError("Deposit source is already deleted", AppError.BAD_REQUEST);
  }

  const userUniqueId = user?.userUniqueId;
  const sql = `UPDATE DepositSource SET depositSourceDeletedAt = ?, depositSourceDeletedBy = ? WHERE depositSourceUniqueId = ?`;

  await insertHistoryRecord({
    sourceTable: "DepositSource",
    conditions: { depositSourceUniqueId },
    changeType: "DELETE",
    changedByUserId: userUniqueId,
  });

  const [result] = await executor.query(sql, [
    currentDate(),
    userUniqueId,
    depositSourceUniqueId,
  ]);

  if (result.affectedRows === 0) {
    throw new AppError("Failed to delete deposit source", AppError.INTERNAL_SERVER_ERROR);
  }

  return { message: `Deleted: ${depositSourceUniqueId}`, data: null };
};

module.exports = {
  createDepositSource,
  getAllDepositSources,
  getDepositSourceByUniqueId,
  updateDepositSourceByUniqueId,
  deleteDepositSourceByUniqueId,
};
