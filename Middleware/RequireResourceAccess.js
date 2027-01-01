"use strict";

const { pool } = require("./Database.config");
const { transactionStorage } = require("../Utils/TransactionContext");
const AppError = require("../Utils/AppError");
const { usersRoles } = require("../Utils/ListOfSeedData");
const { assertCompanyAccess } = require("../Services/CompanyHelper.service");

const executor = () => transactionStorage.getStore() || pool;

const isAdmin = (user) =>
  [usersRoles.adminRoleId, usersRoles.supperAdminRoleId].includes(
    Number(user?.roleId),
  );

const platformAdminOr = (check) => {
  return async (req, _res, next) => {
    try {
      const user = req.user;
      if (isAdmin(user)) return next();
      await check(req, user);
      return next();
    } catch (error) {
      return next(error);
    }
  };
};

// Rating owner check (update/delete by :id)
const requireRatingOwnerOrAdmin = () =>
  platformAdminOr(async (req, user) => {
    const id = req.params?.id;
    const [[row]] = await executor().query(
      "SELECT ratedBy FROM Ratings WHERE ratingId = ? AND ratingDeletedAt IS NULL LIMIT 1",
      [id],
    );
    if (!row || row.ratedBy !== user?.userUniqueId) {
      throw new AppError("You can only change your own rating", AppError.FORBIDDEN);
    }
  });

// Driver request owner check (update by :driverRequestUniqueId)
const requireDriverRequestOwnerOrAdmin = () =>
  platformAdminOr(async (req, user) => {
    const id = req.params?.driverRequestUniqueId;
    const [[row]] = await executor().query(
      "SELECT userUniqueId FROM DriverRequest WHERE driverRequestUniqueId = ? LIMIT 1",
      [id],
    );
    if (!row || row.userUniqueId !== user?.userUniqueId) {
      throw new AppError("Access denied", AppError.FORBIDDEN);
    }
  });

// Resolve companyUniqueId from a vehicleUniqueId
const resolveCompanyByVehicle = async (vehicleUniqueId) => {
  const [[row]] = await executor().query(
    "SELECT companyUniqueId FROM CompanyVehicle WHERE vehicleUniqueId = ? AND companyVehicleDeletedAt IS NULL LIMIT 1",
    [vehicleUniqueId],
  );
  return row?.companyUniqueId || null;
};

// Vehicle status access (create: body.vehicleUniqueId; read/update/delete: by id or query)
const requireVehicleStatusAccess = () =>
  platformAdminOr(async (req, user) => {
    let vehicleUniqueId = req.body?.vehicleUniqueId || req.query?.vehicleUniqueId;
    if (req.params?.vehicleStatusUniqueId && !vehicleUniqueId) {
      const [[row]] = await executor().query(
        "SELECT vehicleUniqueId FROM VehicleStatus WHERE vehicleStatusUniqueId = ? AND vehicleStatusDeletedAt IS NULL LIMIT 1",
        [req.params.vehicleStatusUniqueId],
      );
      vehicleUniqueId = row?.vehicleUniqueId;
    }
    const companyUniqueId = await resolveCompanyByVehicle(vehicleUniqueId);
    if (!companyUniqueId) {
      throw new AppError("Access denied", AppError.FORBIDDEN);
    }
    await assertCompanyAccess(user, companyUniqueId);
  });

// Vehicle driver access (by :vehicleDriverUniqueId or companyUniqueId query)
const requireVehicleDriverAccess = () =>
  platformAdminOr(async (req, user) => {
    let vehicleUniqueId = null;
    if (req.params?.vehicleDriverUniqueId) {
      const [[row]] = await executor().query(
        "SELECT vehicleUniqueId FROM VehicleDriver WHERE vehicleDriverUniqueId = ? AND vehicleDriverDeletedAt IS NULL LIMIT 1",
        [req.params.vehicleDriverUniqueId],
      );
      vehicleUniqueId = row?.vehicleUniqueId;
    }
    const companyUniqueId =
      req.query?.companyUniqueId || req.body?.companyUniqueId;
    if (companyUniqueId) {
      await assertCompanyAccess(user, companyUniqueId);
    }
    if (vehicleUniqueId) {
      const cvCompany = await resolveCompanyByVehicle(vehicleUniqueId);
      if (!cvCompany) {
        throw new AppError("Access denied", AppError.FORBIDDEN);
      }
      await assertCompanyAccess(user, cvCompany);
    }
    if (!companyUniqueId && !vehicleUniqueId) {
      // non-admin without scope: handled by controller filtering; allow here
    }
  });

// List scoping helpers: set req.query so controllers only see own data.
const scopeQueryToSelf = (paramName) => {
  return (req, _res, next) => {
    const user = req.user;
    if (isAdmin(user)) return next();
    if (!req.query) req.query = {};
    if (paramName && !req.query[paramName]) {
      req.query[paramName] = user?.userUniqueId;
    }
    if (req.query.driverUserUniqueId === "all") {
      req.query.driverUserUniqueId = user?.userUniqueId;
    }
    next();
  };
};

module.exports = {
  isAdmin,
  requireRatingOwnerOrAdmin,
  requireDriverRequestOwnerOrAdmin,
  requireVehicleStatusAccess,
  requireVehicleDriverAccess,
  scopeQueryToSelf,
  resolveCompanyByVehicle,
};
