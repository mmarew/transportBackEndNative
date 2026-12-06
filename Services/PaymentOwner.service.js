"use strict";

const { pool } = require("../Middleware/Database.config");
const { transactionStorage } = require("../Utils/TransactionContext");
const { usersRoles, companyRoles } = require("../Utils/ListOfSeedData");
const AppError = require("../Utils/AppError");

// A payment/ledger owner is either a human user (driver, shipper, admin) or a
// transport company. The two UUID spaces are independent, so the owner is the
// pair (ownerType, userUniqueId) and never a bare id.
const OWNER_TYPES = Object.freeze({
  DRIVER: "DRIVER",
  COMPANY: "COMPANY",
});

const db = (executor) => executor || transactionStorage.getStore() || pool;

function normalizeOwnerType(value, fallback = OWNER_TYPES.DRIVER) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  const normalized = String(value).trim().toUpperCase();
  if (
    normalized !== OWNER_TYPES.DRIVER &&
    normalized !== OWNER_TYPES.COMPANY
  ) {
    throw new AppError("Invalid owner type", AppError.BAD_REQUEST);
  }
  return normalized;
}

/**
 * Normalize an owner from service input.
 *
 * Accepts the canonical `{ ownerType, userUniqueId }` and the deprecated
 * `driverUniqueId` alias (mapped to userUniqueId + ownerType='DRIVER').
 */
function resolvePaymentOwner(input = {}, options = {}) {
  const hasOwnerType =
    input.ownerType !== undefined &&
    input.ownerType !== null &&
    input.ownerType !== "";
  let ownerType = normalizeOwnerType(
    input.ownerType,
    options.defaultOwnerType || OWNER_TYPES.DRIVER,
  );
  let userUniqueId = input.userUniqueId;

  if (!userUniqueId && input.driverUniqueId) {
    userUniqueId = input.driverUniqueId;
    if (!hasOwnerType) {
      ownerType = OWNER_TYPES.DRIVER;
    }
  }

  if (
    typeof userUniqueId !== "string" ||
    userUniqueId.trim().length === 0
  ) {
    throw new AppError(
      "Owner identifier is required",
      AppError.BAD_REQUEST,
    );
  }

  return { ownerType, userUniqueId: userUniqueId.trim() };
}

async function ownerExists({ ownerType, userUniqueId }, executor) {
  const connection = db(executor);
  if (ownerType === OWNER_TYPES.COMPANY) {
    const [rows] = await connection.query(
      `SELECT companyUniqueId
       FROM TransportCompany
       WHERE companyUniqueId = ?
         AND isDeleted = FALSE
         AND companyDeletedAt IS NULL
         AND approvalStatus = 'approved'
       LIMIT 1`,
      [userUniqueId],
    );
    return rows.length > 0;
  }

  const [rows] = await connection.query(
    `SELECT userUniqueId
     FROM Users
     WHERE userUniqueId = ? AND userDeletedAt IS NULL
     LIMIT 1`,
    [userUniqueId],
  );
  return rows.length > 0;
}

async function assertOwnerExists(owner, executor) {
  if (!(await ownerExists(owner, executor))) {
    throw new AppError("Payment owner not found", AppError.NOT_FOUND);
  }
}

/**
 * Company payments may only be made by an active owner or manager member, or
 * by a platform admin. The role comes from CompanyMembership, not the client.
 */
async function assertCompanyPayerAccess(user, companyUniqueId, executor) {
  if (!companyUniqueId) {
    throw new AppError("Company is required", AppError.BAD_REQUEST);
  }

  const roleId = user?.roleId;
  if (
    roleId === usersRoles.adminRoleId ||
    roleId === usersRoles.supperAdminRoleId
  ) {
    return;
  }

  const connection = db(executor);
  const [rows] = await connection.query(
    `SELECT membershipId
     FROM CompanyMembership
     WHERE userUniqueId = ?
       AND companyUniqueId = ?
       AND membershipStatus = 'active'
       AND membershipDeletedAt IS NULL
       AND companyRoleUniqueId IN (?, ?)
     LIMIT 1`,
    [
      user?.userUniqueId,
      companyUniqueId,
      companyRoles.ownerUniqueId,
      companyRoles.managerUniqueId,
    ],
  );

  if (rows.length === 0) {
    throw new AppError(
      "Access Denied: you cannot make payments for this company",
      AppError.FORBIDDEN,
    );
  }
}

module.exports = {
  OWNER_TYPES,
  normalizeOwnerType,
  resolvePaymentOwner,
  ownerExists,
  assertOwnerExists,
  assertCompanyPayerAccess,
};
