"use strict";

const { v4: uuidv4 } = require("uuid");
const { pool } = require("../../Middleware/Database.config");
const { transactionStorage } = require("../../Utils/TransactionContext");
const { currentDate } = require("../../Utils/CurrentDate");
const AppError = require("../../Utils/AppError");
const logger = require("../../Utils/logger");
const { toEatDate } = require("./companyBalancePosting.service");

const db = () => transactionStorage.getStore() || pool;

const lazyFinance = () => require("./companyFinance.service");

/** Best-effort audit trail write. It never blocks the main finance action. */
const logFinanceAudit = async ({
  companyUniqueId,
  action,
  entityType,
  entityUniqueId,
  actorUserUniqueId,
  oldValues,
  newValues,
  note,
}) => {
  try {
    if (!companyUniqueId || !action || !entityType) return;
    await db().query(
      `INSERT INTO CompanyFinanceAuditLog
         (auditLogUniqueId, companyUniqueId, action, entityType,
          entityUniqueId, actorUserUniqueId, oldValues, newValues, note, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        uuidv4(),
        companyUniqueId,
        String(action).slice(0, 80),
        String(entityType).slice(0, 50),
        entityUniqueId ? String(entityUniqueId).slice(0, 80) : null,
        actorUserUniqueId || null,
        oldValues ? JSON.stringify(oldValues) : null,
        newValues ? JSON.stringify(newValues) : null,
        note ? String(note).slice(0, 500) : null,
        currentDate(),
      ],
    );
  } catch (error) {
    logger.warn(`Finance audit log write failed: ${error?.message || error}`);
  }
};

const parseJsonColumn = (value) => {
  if (!value) return null;
  if (typeof value === "object") return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};

const listFinanceAuditLogs = async (filters = {}, user) => {
  const finance = lazyFinance();
  const companyUniqueId = await finance.resolveCompanyUniqueIdForUser(
    user,
    filters.companyUniqueId,
  );
  const conditions = ["l.companyUniqueId = ?"];
  const params = [companyUniqueId];
  if (filters.action) {
    conditions.push("l.action = ?");
    params.push(filters.action);
  }
  if (filters.entityType) {
    conditions.push("l.entityType = ?");
    params.push(filters.entityType);
  }
  if (filters.fromDate) {
    conditions.push("l.createdAt >= ?");
    params.push(new Date(filters.fromDate));
  }
  if (filters.toDate) {
    conditions.push("l.createdAt <= ?");
    params.push(new Date(filters.toDate));
  }
  const page = Math.max(1, Number(filters.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(filters.limit) || 20));
  const offset = (page - 1) * limit;
  const where = `WHERE ${conditions.join(" AND ")}`;
  const [countRows] = await db().query(
    `SELECT COUNT(*) AS total FROM CompanyFinanceAuditLog l ${where}`,
    params,
  );
  const [rows] = await db().query(
    `SELECT l.*, COALESCE(NULLIF(u.fullName, ''), u.phoneNumber) AS actorName
       FROM CompanyFinanceAuditLog l
       LEFT JOIN Users u ON u.userUniqueId = l.actorUserUniqueId
       ${where}
      ORDER BY l.companyFinanceAuditLogId DESC
      LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );
  return {
    message: "success",
    data: rows.map((row) => ({
      ...row,
      oldValues: parseJsonColumn(row.oldValues),
      newValues: parseJsonColumn(row.newValues),
    })),
    pagination: { page, limit, total: Number(countRows?.[0]?.total || 0) },
  };
};

const getPeriodLock = async (filters = {}, user) => {
  const finance = lazyFinance();
  const companyUniqueId = await finance.resolveCompanyUniqueIdForUser(
    user,
    filters.companyUniqueId,
  );
  const [rows] = await db().query(
    `SELECT companyUniqueId, lockedThroughDate, updatedByUserUniqueId, updatedAt
       FROM CompanyFinancePeriodLock WHERE companyUniqueId = ? LIMIT 1`,
    [companyUniqueId],
  );
  return {
    message: "success",
    data: {
      companyUniqueId,
      lockedThroughDate: rows?.[0]?.lockedThroughDate || null,
      updatedByUserUniqueId: rows?.[0]?.updatedByUserUniqueId || null,
      updatedAt: rows?.[0]?.updatedAt || null,
    },
  };
};

const setPeriodLock = async (body = {}, user) => {
  const finance = lazyFinance();
  const companyUniqueId = await finance.resolveCompanyUniqueIdForUser(
    user,
    body.companyUniqueId,
    { requireManager: true },
  );
  const lockedThroughDate = body.lockedThroughDate
    ? toEatDate(body.lockedThroughDate)
    : null;
  const now = currentDate();
  const [oldRows] = await db().query(
    `SELECT lockedThroughDate FROM CompanyFinancePeriodLock
      WHERE companyUniqueId = ? LIMIT 1`,
    [companyUniqueId],
  );
  await db().query(
    `INSERT INTO CompanyFinancePeriodLock
       (companyUniqueId, lockedThroughDate, updatedByUserUniqueId, updatedAt, createdAt)
     VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       lockedThroughDate = VALUES(lockedThroughDate),
       updatedByUserUniqueId = VALUES(updatedByUserUniqueId),
       updatedAt = VALUES(updatedAt)`,
    [companyUniqueId, lockedThroughDate, user?.userUniqueId || null, now, now],
  );
  await logFinanceAudit({
    companyUniqueId,
    action: lockedThroughDate ? "PERIOD_LOCK_SET" : "PERIOD_LOCK_CLEARED",
    entityType: "PERIOD_LOCK",
    entityUniqueId: companyUniqueId,
    actorUserUniqueId: user?.userUniqueId,
    oldValues: { lockedThroughDate: oldRows?.[0]?.lockedThroughDate || null },
    newValues: { lockedThroughDate },
  });
  return {
    message: lockedThroughDate ? "Finance period locked" : "Finance period unlocked",
    data: {
      companyUniqueId,
      lockedThroughDate,
      updatedByUserUniqueId: user?.userUniqueId || null,
      updatedAt: now,
    },
  };
};

const assertPeriodOpen = async (companyUniqueId, dateValue, label = "Transaction") => {
  const [rows] = await db().query(
    `SELECT lockedThroughDate FROM CompanyFinancePeriodLock
      WHERE companyUniqueId = ? LIMIT 1`,
    [companyUniqueId],
  );
  const lockedThroughDate = rows?.[0]?.lockedThroughDate;
  if (!lockedThroughDate) return;
  const locked = toEatDate(lockedThroughDate);
  const target = toEatDate(dateValue);
  if (target <= locked) {
    throw new AppError(
      `${label} date ${target} is in a locked finance period (locked through ${locked}).`,
      AppError.BAD_REQUEST,
    );
  }
};

module.exports = {
  logFinanceAudit,
  listFinanceAuditLogs,
  getPeriodLock,
  setPeriodLock,
  assertPeriodOpen,
};
