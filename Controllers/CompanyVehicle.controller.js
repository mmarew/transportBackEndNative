"use strict";
const service = require("../Services/CompanyVehicle.service");
const ServerResponder = require("../Utils/ServerResponder");
const { executeInTransaction } = require("../Utils/DatabaseTransaction");
const { HTTP_STATUS } = require("../Utils/Constants");
const { accountStatus } = require("../Services/Account");
const { usersRoles } = require("../Utils/ListOfSeedData");
const logger = require("../Utils/logger");

// Recalculate a driver's status on the pool after the swap commits.
const refreshDriverStatus = async (driverUserUniqueId) => {
  if (!driverUserUniqueId) return;
  try {
    await accountStatus({
      ownerUserUniqueId: driverUserUniqueId,
      body: { roleId: usersRoles.driverRoleId },
    });
  } catch (err) {
    logger.warn("Driver status refresh failed (non-critical)", {
      driverUserUniqueId,
      error: err.message,
    });
  }
};

exports.assignVehicle = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      service.assignVehicle({
        ...req.body,
        createdByUserUniqueId: req.user.userUniqueId,
        // Set after the body spread so a client cannot spoof the caller.
        actor: req.user,
      }),
    );
    ServerResponder(res, result, HTTP_STATUS.CREATED);
  } catch (e) {
    next(e);
  }
};

exports.getCompanyVehicles = async (req, res, next) => {
  try {
    ServerResponder(res, await service.getCompanyVehicles(req.query, req.user));
  } catch (e) {
    next(e);
  }
};

exports.moveVehicle = async (req, res, next) => {
  try {
    let userUniqueId = req?.query?.userUniqueId;
    if (userUniqueId === "self") {
      userUniqueId = req.user.userUniqueId;
    }
    const result = await executeInTransaction(() =>
      service.moveVehicle({
        ...req.body,
        userUniqueId,
        assignmentStartDate: req.body.assignmentStartDate || new Date(),
        createdByUserUniqueId: req.user.userUniqueId,
        // Set after the body spread so a client cannot spoof the caller.
        actor: req.user,
      }),
    );
    ServerResponder(res, result);
  } catch (e) {
    next(e);
  }
};

exports.updateCompanyVehicle = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      service.updateCompanyVehicle(
        req.params.companyVehicleUniqueId,
        req.body,
        req.user,
      ),
    );
    ServerResponder(res, result);
  } catch (e) {
    next(e);
  }
};

exports.updateCompanyVehicleApproval = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      service.updateCompanyVehicleApproval(
        req.params.companyVehicleUniqueId,
        req.body,
        req.user,
      ),
    );
    ServerResponder(res, result);
  } catch (e) {
    next(e);
  }
};

exports.replaceFleetDriver = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      service.replaceFleetDriver({
        companyVehicleUniqueId: req.params.companyVehicleUniqueId,
        driverUserUniqueId: req.body.driverUserUniqueId,
        assignmentStartDate: req.body.assignmentStartDate,
        user: req.user,
        changedByUserUniqueId: req.user.userUniqueId,
      }),
    );

    const { driverUserUniqueId, previousDriverUserUniqueId } = result?.data || {};
    if (
      previousDriverUserUniqueId &&
      previousDriverUserUniqueId !== driverUserUniqueId
    ) {
      await refreshDriverStatus(previousDriverUserUniqueId);
    }
    await refreshDriverStatus(driverUserUniqueId);

    ServerResponder(res, result, HTTP_STATUS.CREATED);
  } catch (e) {
    next(e);
  }
};

exports.removeVehicle = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      service.removeVehicle(
        req.params.companyVehicleUniqueId,
        req.user.userUniqueId,
        req.user,
      ),
    );
    ServerResponder(res, result);
  } catch (e) {
    next(e);
  }
};
