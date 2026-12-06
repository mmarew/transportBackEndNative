"use strict";

const { pool } = require("../Middleware/Database.config");
const AppError = require("../Utils/AppError");
const { PAGINATION } = require("../Utils/Constants");
const { transactionStorage } = require("../Utils/TransactionContext");
const { getCompanyStatus, syncCompanyStatus } = require("./CompanyStatus.service");

const exec = () => transactionStorage.getStore() || pool;

async function getCompanyStatusCurrentList(filters = {}) {
  const page = Math.max(1, Number(filters.page) || 1);
  const limit = Math.min(
    Math.max(1, Number(filters.limit) || PAGINATION.DEFAULT_PAGE_SIZE),
    PAGINATION.MAX_PAGE_SIZE,
  );
  const offset = (page - 1) * limit;
  const where = [];
  const values = [];

  if (filters.companyUniqueId) {
    where.push("csc.companyUniqueId = ?");
    values.push(filters.companyUniqueId);
  }
  if (filters.statusName) {
    where.push("cs.statusName = ?");
    values.push(filters.statusName);
  }
  if (filters.search?.trim()) {
    where.push("(tc.companyName LIKE ? OR csc.companyUniqueId LIKE ?)");
    values.push(`%${filters.search.trim()}%`, `%${filters.search.trim()}%`);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const executor = exec();
  const [[count]] = await executor.query(
    `SELECT COUNT(*) AS total
     FROM CompanyStatusCurrent csc
     JOIN CompanyStatuses cs ON cs.statusId = csc.statusId
     JOIN TransportCompany tc ON tc.companyUniqueId = csc.companyUniqueId
     ${whereSql}`,
    values,
  );
  const [rows] = await executor.query(
    `SELECT csc.companyStatusUniqueId, csc.companyUniqueId, tc.companyName,
            csc.statusId, cs.statusName, csc.companyStatusDescription,
            csc.companyStatusChangedBy, csc.companyStatusCurrentVersion,
            csc.changedAt
     FROM CompanyStatusCurrent csc
     JOIN CompanyStatuses cs ON cs.statusId = csc.statusId
     JOIN TransportCompany tc ON tc.companyUniqueId = csc.companyUniqueId
     ${whereSql}
     ORDER BY csc.changedAt DESC
     LIMIT ? OFFSET ?`,
    [...values, limit, offset],
  );

  return {
    message: "Current company statuses retrieved",
    data: rows,
    pagination: {
      currentPage: page,
      limit,
      totalItems: Number(count.total),
      totalPages: Math.ceil(Number(count.total) / limit) || 1,
    },
  };
}

async function getCompanyStatusCurrent(companyUniqueId) {
  const status = await getCompanyStatus(companyUniqueId);
  if (!status) {
    throw new AppError("Company status not found", AppError.NOT_FOUND);
  }
  return { message: "Current company status retrieved", data: status };
}

async function getCompanyStatusHistory(companyUniqueId, filters = {}) {
  const page = Math.max(1, Number(filters.page) || 1);
  const limit = Math.min(
    Math.max(1, Number(filters.limit) || PAGINATION.DEFAULT_PAGE_SIZE),
    PAGINATION.MAX_PAGE_SIZE,
  );
  const offset = (page - 1) * limit;
  const executor = exec();

  const [[company]] = await executor.query(
    `SELECT companyUniqueId FROM TransportCompany WHERE companyUniqueId = ? LIMIT 1`,
    [companyUniqueId],
  );
  if (!company) {
    throw new AppError("Company not found", AppError.NOT_FOUND);
  }

  const [[count]] = await executor.query(
    `SELECT COUNT(*) AS total
     FROM CompanyStatusHistory
     WHERE companyUniqueId = ?`,
    [companyUniqueId],
  );
  const [rows] = await executor.query(
    `SELECT csh.companyStatusUniqueId, csh.companyUniqueId,
            currentStatus.statusName AS statusName,
            previousStatus.statusName AS oldStatusName,
            csh.changedBy, csh.changedAt, csh.reason
     FROM CompanyStatusHistory csh
     JOIN CompanyStatuses currentStatus ON currentStatus.statusId = csh.statusId
     LEFT JOIN CompanyStatuses previousStatus ON previousStatus.statusId = csh.oldStatusId
     WHERE csh.companyUniqueId = ?
     ORDER BY csh.changedAt DESC
     LIMIT ? OFFSET ?`,
    [companyUniqueId, limit, offset],
  );

  return {
    message: "Company status history retrieved",
    data: rows,
    pagination: {
      currentPage: page,
      limit,
      totalItems: Number(count.total),
      totalPages: Math.ceil(Number(count.total) / limit) || 1,
    },
  };
}

async function refreshCompanyStatus(companyUniqueId, changedBy) {
  return syncCompanyStatus(companyUniqueId, changedBy);
}

module.exports = {
  getCompanyStatusCurrentList,
  getCompanyStatusCurrent,
  getCompanyStatusHistory,
  refreshCompanyStatus,
};
