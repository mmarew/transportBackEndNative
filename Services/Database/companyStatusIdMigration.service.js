"use strict";

const { companyStatusList } = require("../../Utils/ListOfSeedData");

const STATUS_ID_BY_NAME = new Map(
  companyStatusList.map(({ statusId, statusName }) => [statusName, statusId]),
);
const LEGACY_STATUS_IDS = new Set(
  companyStatusList.map(({ statusId }) => statusId),
);
const STATUS_ID = (statusName) => STATUS_ID_BY_NAME.get(statusName);

function resolveLegacyStatusId({
  statusId,
  statusName,
  reason,
  approvalStatus,
  offset,
}) {
  const canonicalId = STATUS_ID_BY_NAME.get(statusName);
  if (canonicalId) return canonicalId;

  if (statusName === "active") return STATUS_ID("active");

  const approval = String(approvalStatus || "").toLowerCase();
  if (approval === "suspended") {
    return STATUS_ID("inactive_banned_or_suspended");
  }

  const text = `${reason || ""} ${approvalStatus || ""}`.toLowerCase();
  if (/ban|suspend/.test(text)) {
    return STATUS_ID("inactive_banned_or_suspended");
  }
  if (/reject/.test(text)) {
    return STATUS_ID("inactive_documents_rejected");
  }
  if (/expir/.test(text)) {
    return STATUS_ID("inactive_documents_expired");
  }
  if (/document|not attached|required/.test(text)) {
    return STATUS_ID("inactive_required_documents_missing");
  }
  if (/pending|not approved|approval/.test(text)) {
    return STATUS_ID("inactive_pending_approval");
  }
  if (/subscription|balance|grace|trial/.test(text)) {
    return STATUS_ID("inactive_no_subscription");
  }
  if (statusName === "inactive") return STATUS_ID("inactive_no_subscription");

  return LEGACY_STATUS_IDS.has(Number(statusId))
    ? Number(statusId) + offset
    : Number(statusId);
}

async function migrateStableCompanyStatusIds(connection, changedBy) {
  const [statuses] = await connection.query(
    `SELECT statusId, statusUniqueId, statusName, statusDeletedAt
     FROM CompanyStatuses`,
  );
  const statusesById = new Map(
    statuses.map((status) => [Number(status.statusId), status]),
  );
  const canonicalRowsExist = companyStatusList.every((status) =>
    statuses.some(
      (row) =>
        Number(row.statusId) === status.statusId &&
        row.statusName === status.statusName &&
        row.statusDeletedAt === null,
    ),
  ) && !statuses.some((row) => row.statusName === "inactive");
  if (canonicalRowsExist) return;

  const maxStatusId = Math.max(0, ...statuses.map((row) => Number(row.statusId)));
  const offset = maxStatusId + companyStatusList.length + 1;

  const [currentRows] = await connection.query(
    `SELECT csc.companyStatusId, csc.statusId,
            csc.companyStatusDescription AS reason,
            cs.statusName, tc.approvalStatus
     FROM CompanyStatusCurrent csc
     JOIN CompanyStatuses cs ON cs.statusId = csc.statusId
     JOIN TransportCompany tc ON tc.companyUniqueId = csc.companyUniqueId`,
  );
  const [historyRows] = await connection.query(
    `SELECT csh.companyStatusHistoryId, csh.companyUniqueId,
            csh.statusId, csh.oldStatusId, csh.reason, cs.statusName,
            tc.approvalStatus, csh.changedAt
     FROM CompanyStatusHistory csh
     JOIN CompanyStatuses cs ON cs.statusId = csh.statusId
     JOIN TransportCompany tc ON tc.companyUniqueId = csh.companyUniqueId
     ORDER BY csh.companyUniqueId, csh.changedAt, csh.companyStatusHistoryId`,
  );

  if (statuses.length > 0) {
    await connection.query(
      `UPDATE CompanyStatuses
       SET statusId = statusId + ?
       WHERE statusId BETWEEN 1 AND ?`,
      [offset, companyStatusList.length],
    );
  }

  const currentTargets = currentRows.map((row) => ({
    companyStatusId: row.companyStatusId,
    statusId: resolveLegacyStatusId({ ...row, offset }),
  }));
  for (const row of currentTargets) {
    await connection.query(
      `UPDATE CompanyStatusCurrent SET statusId = ? WHERE companyStatusId = ?`,
      [row.statusId, row.companyStatusId],
    );
  }

  const previousTargets = new Map();
  for (const row of historyRows) {
    const statusId = resolveLegacyStatusId({ ...row, offset });
    const oldStatusId =
      row.oldStatusId === null
        ? null
        : previousTargets.get(row.companyUniqueId) ??
          resolveLegacyStatusId({
            statusId: row.oldStatusId,
            statusName:
              statusesById.get(Number(row.oldStatusId))?.statusName,
            offset,
          });
    await connection.query(
      `UPDATE CompanyStatusHistory
       SET statusId = ?, oldStatusId = ?
       WHERE companyStatusHistoryId = ?`,
      [statusId, oldStatusId, row.companyStatusHistoryId],
    );
    previousTargets.set(row.companyUniqueId, statusId);
  }

  const existingByName = new Map(
    statuses.map((status) => [status.statusName, status]),
  );
  const legacyInactive = existingByName.get("inactive");
  const noSubscriptionStatus =
    existingByName.get("inactive_no_subscription") || legacyInactive;

  if (
    legacyInactive &&
    noSubscriptionStatus !== legacyInactive &&
    legacyInactive.statusUniqueId
  ) {
    await connection.query(
      `UPDATE CompanyStatuses
       SET statusName = ?, statusDeletedAt = NOW(), statusDeletedBy = ?
       WHERE statusUniqueId = ?`,
      [
        `legacy_inactive_${legacyInactive.statusUniqueId.split("-")[0]}`,
        changedBy,
        legacyInactive.statusUniqueId,
      ],
    );
  }

  for (const status of companyStatusList) {
    const existing =
      status.statusId === STATUS_ID("inactive_no_subscription")
        ? noSubscriptionStatus
        : existingByName.get(status.statusName);
    if (existing) {
      await connection.query(
        `UPDATE CompanyStatuses
         SET statusId = ?, statusName = ?, statusDescription = ?,
             statusDeletedAt = NULL, statusDeletedBy = NULL
         WHERE statusUniqueId = ?`,
        [
          status.statusId,
          status.statusName,
          status.statusDescription,
          existing.statusUniqueId,
        ],
      );
    } else {
      await connection.query(
        `INSERT INTO CompanyStatuses
           (statusId, statusUniqueId, statusName, statusDescription,
            statusCreatedBy, statusCreatedAt)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          status.statusId,
          status.statusUniqueId,
          status.statusName,
          status.statusDescription,
          changedBy,
          status.statusCreatedAt,
        ],
      );
    }
  }
}

async function ensureStableCompanyStatusIds(connection, changedBy) {
  await connection.beginTransaction();
  try {
    await connection.query("SET FOREIGN_KEY_CHECKS = 0");
    await migrateStableCompanyStatusIds(connection, changedBy);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    await connection.query("SET FOREIGN_KEY_CHECKS = 1");
  }
}

module.exports = {
  ensureStableCompanyStatusIds,
  resolveLegacyStatusId,
};
