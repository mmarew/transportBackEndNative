"use strict";

const { v4: uuidv4 } = require("uuid");
const { pool } = require("../Middleware/Database.config");
const { currentDate } = require("../Utils/CurrentDate");
const AppError = require("../Utils/AppError");
const { PAGINATION } = require("../Utils/Constants");
const { transactionStorage } = require("../Utils/TransactionContext");
const { companyStatusList } = require("../Utils/ListOfSeedData");

const exec = () => transactionStorage.getStore() || pool;
const SYSTEM_STATUS_IDS = new Set(
  companyStatusList.map(({ statusId }) => statusId),
);

async function createCompanyStatus({ statusName, statusDescription, user }) {
  const userUniqueId = user?.userUniqueId;
  const [[existing]] = await exec().query(
    `SELECT statusUniqueId FROM CompanyStatuses WHERE statusName = ? LIMIT 1`,
    [statusName],
  );
  if (existing) {
    throw new AppError("Company status already exists", AppError.CONFLICT);
  }

  const statusUniqueId = uuidv4();
  const [result] = await exec().query(
    `INSERT INTO CompanyStatuses
       (statusUniqueId, statusName, statusDescription, statusCreatedBy, statusCreatedAt)
     VALUES (?, ?, ?, ?, ?)`,
    [statusUniqueId, statusName, statusDescription || null, userUniqueId, currentDate()],
  );

  return {
    message: "Company status created",
    data: {
      statusId: result.insertId,
      statusUniqueId,
      statusName,
      statusDescription: statusDescription || null,
    },
  };
}

async function updateCompanyStatus(statusUniqueId, data) {
  const userUniqueId = data.user?.userUniqueId;
  const [[current]] = await exec().query(
    `SELECT statusId, statusName
     FROM CompanyStatuses
     WHERE statusUniqueId = ? AND statusDeletedAt IS NULL
     LIMIT 1`,
    [statusUniqueId],
  );
  if (!current) {
    throw new AppError("Company status not found", AppError.NOT_FOUND);
  }
  if (
    SYSTEM_STATUS_IDS.has(Number(current.statusId)) &&
    data.statusName !== undefined &&
    data.statusName !== current.statusName
  ) {
    throw new AppError(
      "Built-in company statuses cannot be renamed",
      AppError.FORBIDDEN,
    );
  }

  const fields = [];
  const values = [];
  if (data.statusName !== undefined) {
    fields.push("statusName = ?");
    values.push(data.statusName);
  }
  if (data.statusDescription !== undefined) {
    fields.push("statusDescription = ?");
    values.push(data.statusDescription || null);
  }
  if (fields.length === 0) {
    throw new AppError("No fields provided to update", AppError.BAD_REQUEST);
  }

  fields.push("statusUpdatedBy = ?", "statusUpdatedAt = ?");
  values.push(userUniqueId, currentDate(), statusUniqueId);
  const [result] = await exec().query(
    `UPDATE CompanyStatuses
     SET ${fields.join(", ")}
     WHERE statusUniqueId = ? AND statusDeletedAt IS NULL`,
    values,
  );
  if (result.affectedRows === 0) {
    throw new AppError("Company status not found", AppError.NOT_FOUND);
  }
  return { message: "Company status updated", data: null };
}

async function deleteCompanyStatus(statusUniqueId, user) {
  const [[current]] = await exec().query(
    `SELECT statusId, statusName
     FROM CompanyStatuses
     WHERE statusUniqueId = ? AND statusDeletedAt IS NULL
     LIMIT 1`,
    [statusUniqueId],
  );
  if (!current) {
    throw new AppError("Company status not found", AppError.NOT_FOUND);
  }
  if (SYSTEM_STATUS_IDS.has(Number(current.statusId))) {
    throw new AppError(
      "Built-in company statuses cannot be deleted",
      AppError.FORBIDDEN,
    );
  }

  const [[usage]] = await exec().query(
    `SELECT COUNT(*) AS currentUsage
     FROM CompanyStatusCurrent
     WHERE statusId = ?`,
    [current.statusId],
  );
  if (Number(usage.currentUsage) > 0) {
    throw new AppError(
      "Company status is currently assigned and cannot be deleted",
      AppError.CONFLICT,
    );
  }

  const [result] = await exec().query(
    `UPDATE CompanyStatuses
     SET statusDeletedBy = ?, statusDeletedAt = ?
     WHERE statusUniqueId = ? AND statusDeletedAt IS NULL`,
    [user?.userUniqueId, currentDate(), statusUniqueId],
  );
  if (result.affectedRows === 0) {
    throw new AppError("Company status not found", AppError.NOT_FOUND);
  }
  return { message: "Company status deleted", data: null };
}

async function getCompanyStatuses(filters = {}) {
  const page = Math.max(1, Number(filters.page) || 1);
  const limit = Math.min(
    Math.max(1, Number(filters.limit) || PAGINATION.DEFAULT_PAGE_SIZE),
    PAGINATION.MAX_PAGE_SIZE,
  );
  const offset = (page - 1) * limit;
  const where = ["statusDeletedAt IS NULL"];
  const values = [];

  if (filters.statusUniqueId) {
    where.push("statusUniqueId = ?");
    values.push(filters.statusUniqueId);
  }
  if (filters.search?.trim()) {
    where.push("(statusName LIKE ? OR statusDescription LIKE ?)");
    values.push(`%${filters.search.trim()}%`, `%${filters.search.trim()}%`);
  }

  const whereSql = `WHERE ${where.join(" AND ")}`;
  const executor = exec();
  const [[count]] = await executor.query(
    `SELECT COUNT(*) AS total FROM CompanyStatuses ${whereSql}`,
    values,
  );
  const [statuses] = await executor.query(
    `SELECT statusId, statusUniqueId, statusName, statusDescription,
            statusCreatedAt, statusUpdatedAt
     FROM CompanyStatuses
     ${whereSql}
     ORDER BY statusCreatedAt DESC
     LIMIT ? OFFSET ?`,
    [...values, limit, offset],
  );

  return {
    message: "Company statuses retrieved",
    data: statuses,
    pagination: {
      currentPage: page,
      limit,
      totalItems: Number(count.total),
      totalPages: Math.ceil(Number(count.total) / limit) || 1,
    },
  };
}

module.exports = {
  createCompanyStatus,
  updateCompanyStatus,
  deleteCompanyStatus,
  getCompanyStatuses,
};
