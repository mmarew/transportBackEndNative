"use strict";

const { v4: uuidv4 } = require("uuid");
const { pool } = require("../Middleware/Database.config");
const AppError = require("../Utils/AppError");
const { executeInTransaction } = require("../Utils/DatabaseTransaction");
const { transactionStorage } = require("../Utils/TransactionContext");
const { resolveCompanyAccessStatus } = require("./CompanySubscription.service");

const exec = () => transactionStorage.getStore() || pool;
const STATUS_NAME_BY_ACCESS_STATUS = {
  active: "active",
  // A funded wallet without a subscription must not read as active.
  active_balance: "inactive_no_subscription",
  banned: "inactive_banned_or_suspended",
  documents_pending: "inactive_pending_approval",
  no_subscription: "inactive_no_subscription",
  grace_period: "inactive_no_subscription",
  grace_period_expired: "inactive_no_subscription",
  documents_missing: "inactive_required_documents_missing",
  pending_approval: "inactive_pending_approval",
  documents_rejected: "inactive_documents_rejected",
  documents_expired: "inactive_documents_expired",
};

const persistCompanyStatus = async ({
  companyUniqueId,
  statusName,
  changedBy,
  reason,
}) =>
  executeInTransaction(async (connection) => {
    if (!changedBy) {
      throw new AppError("Status change actor is required", AppError.BAD_REQUEST);
    }

    const [[company]] = await connection.query(
      `SELECT companyUniqueId
       FROM TransportCompany
       WHERE companyUniqueId = ?
       LIMIT 1
       FOR UPDATE`,
      [companyUniqueId],
    );
    if (!company) {
      throw new AppError("Company not found", AppError.NOT_FOUND);
    }

    const [[status]] = await connection.query(
      `SELECT statusId FROM CompanyStatuses WHERE statusName = ? LIMIT 1`,
      [statusName],
    );
    if (!status) {
      throw new Error(`Company status '${statusName}' is not configured`);
    }

    const [[current]] = await connection.query(
      `SELECT companyStatusId, statusId
       FROM CompanyStatusCurrent
       WHERE companyUniqueId = ?
       FOR UPDATE`,
      [companyUniqueId],
    );

    if (current && Number(current.statusId) === Number(status.statusId)) {
      await connection.query(
        `UPDATE CompanyStatusCurrent
         SET companyStatusDescription = ?
         WHERE companyStatusId = ?`,
        [reason || null, current.companyStatusId],
      );
      return {
        companyUniqueId,
        status: statusName,
        reason: reason || null,
        changed: false,
      };
    }

    if (current) {
      await connection.query(
        `UPDATE CompanyStatusCurrent
         SET statusId = ?,
             companyStatusDescription = ?,
             companyStatusChangedBy = ?,
             companyStatusCurrentVersion = companyStatusCurrentVersion + 1,
             changedAt = NOW()
         WHERE companyStatusId = ?`,
        [status.statusId, reason || null, changedBy, current.companyStatusId],
      );
    } else {
      await connection.query(
        `INSERT INTO CompanyStatusCurrent
           (companyStatusUniqueId, companyUniqueId, statusId, companyStatusDescription,
            companyStatusChangedBy, changedAt)
         VALUES (?, ?, ?, ?, ?, NOW())`,
        [uuidv4(), companyUniqueId, status.statusId, reason || null, changedBy],
      );
    }

    await connection.query(
      `INSERT INTO CompanyStatusHistory
         (companyStatusUniqueId, companyUniqueId, statusId, oldStatusId,
          changedBy, changedAt, reason)
       VALUES (?, ?, ?, ?, ?, NOW(), ?)`,
      [
        uuidv4(),
        companyUniqueId,
        status.statusId,
        current?.statusId ?? null,
        changedBy,
        reason || null,
      ],
    );

    return {
      companyUniqueId,
      status: statusName,
      reason: reason || null,
      changed: true,
    };
  });

async function initializeCompanyStatus(companyUniqueId, changedBy) {
  return syncCompanyStatus(companyUniqueId, changedBy);
}

async function syncCompanyStatus(companyUniqueId, changedBy) {
  const access = await resolveCompanyAccessStatus(companyUniqueId);
  const statusName = STATUS_NAME_BY_ACCESS_STATUS[access.status];
  if (!statusName) {
    throw new Error(`Unsupported company access status '${access.status}'`);
  }
  return persistCompanyStatus({
    companyUniqueId,
    statusName,
    changedBy,
    reason: access.reason,
  });
}

async function getCompanyStatus(companyUniqueId) {
  const [[status]] = await exec().query(
    `SELECT csc.companyUniqueId, csc.statusId, cs.statusName AS status,
            csc.companyStatusUniqueId,
            csc.companyStatusDescription AS reason,
            csc.companyStatusCurrentVersion AS version, csc.changedAt
     FROM CompanyStatusCurrent csc
     JOIN CompanyStatuses cs ON cs.statusId = csc.statusId
     WHERE csc.companyUniqueId = ?
     LIMIT 1`,
    [companyUniqueId],
  );
  return status || null;
}

async function initializeMissingCompanyStatuses(changedBy) {
  const [companies] = await pool.query(
    `SELECT tc.companyUniqueId
     FROM TransportCompany tc
     LEFT JOIN CompanyStatusCurrent csc
       ON csc.companyUniqueId = tc.companyUniqueId
     WHERE csc.companyStatusId IS NULL`,
  );

  for (const company of companies) {
    await syncCompanyStatus(company.companyUniqueId, changedBy);
  }

  return companies.length;
}

module.exports = {
  initializeCompanyStatus,
  syncCompanyStatus,
  getCompanyStatus,
  initializeMissingCompanyStatuses,
};
