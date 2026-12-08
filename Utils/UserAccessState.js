"use strict";

/**
 * Centralized "is this user-role allowed to authenticate?" check.
 *
 * A ban can be expressed in two places:
 *   1. `BannedUsers` — an active, unexpired row for (userUniqueId, roleId).
 *      Manual bans and the graduated auto-ban both write here.
 *   2. `UserRoleStatusCurrent.statusId = 6` — INACTIVE_USER_IS_BANNED_BY_ADMIN.
 *      The manual ban flow also flips the role status, and an admin unban
 *      restores it.
 *
 * Checking both keeps the decision consistent across the manual and automatic
 * ban paths: the auto-ban only inserts into BannedUsers, while an admin unban
 * is allowed to restore the role status even if the BannedUsers row is kept for
 * audit. A role that is not banned/blocked returns `null`.
 */

const { pool } = require("../Middleware/Database.config");
const { transactionStorage } = require("./TransactionContext");
const { currentDate } = require("./CurrentDate");
const { USER_STATUS } = require("./ListOfSeedData");

const BANNED_STATUS_ID = USER_STATUS.INACTIVE_USER_IS_BANNED_BY_ADMIN;

const executor = () => transactionStorage.getStore() || pool;

/**
 * Returns ban/status details when the user-role must not authenticate,
 * otherwise `null`.
 *
 * @param {string} userUniqueId
 * @param {number|string} roleId
 * @returns {Promise<null|{banned: true, banUniqueId: string|null, statusId: number|null}>}
 */
const getUserRoleAccessBlock = async (userUniqueId, roleId) => {
  if (!userUniqueId || roleId === undefined || roleId === null || roleId === "") {
    return null;
  }

  // One round trip: the ban lookup and the current role status are independent
  // scalar subqueries, so both are resolved without a second connection wait.
  const [rows] = await executor().query(
    `SELECT
       (SELECT bu.banUniqueId
          FROM BannedUsers bu
         WHERE bu.userUniqueId = ?
           AND bu.roleId = ?
           AND bu.isActive = TRUE
           AND (bu.banExpiresAt IS NULL OR bu.banExpiresAt > ?)
         LIMIT 1) AS banUniqueId,
       (SELECT ursc.statusId
          FROM UserRoleStatusCurrent ursc
          JOIN UserRole ur ON ur.userRoleId = ursc.userRoleId
         WHERE ur.userUniqueId = ?
           AND ur.roleId = ?
           AND ur.userRoleDeletedAt IS NULL
         LIMIT 1) AS statusId`,
    [userUniqueId, roleId, currentDate(), userUniqueId, roleId],
  );

  const row = rows?.[0] || {};
  const statusId =
    row.statusId === null || row.statusId === undefined
      ? null
      : Number(row.statusId);

  if (row.banUniqueId || statusId === BANNED_STATUS_ID) {
    return {
      banned: true,
      banUniqueId: row.banUniqueId || null,
      statusId,
    };
  }

  return null;
};

module.exports = {
  BANNED_STATUS_ID,
  getUserRoleAccessBlock,
};
