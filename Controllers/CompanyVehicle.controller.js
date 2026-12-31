"use strict";
const service = require("../Services/CompanyVehicle.service");
const maintenanceService = require("../Services/VehicleMaintenance.service");
const maintenanceReminderService = require("../Services/MaintenanceReminder.service");
const documentExpiryReminderService = require("../Services/DocumentExpiryReminder.service");
const fleetLocationService = require("../Services/CompanyFleetLocation.service");
const fleetReportService = require("../Services/CompanyFleetReport.service");
const fleetHistoryService = require("../Services/CompanyFleetHistory.service");
const finance = require("../Services/CompanyFinance/companyFinance.service");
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

exports.getFleetReport = async (req, res, next) => {
  try {
    ServerResponder(
      res,
      await fleetReportService.getFleetReport(req.query, req.user),
    );
  } catch (e) {
    next(e);
  }
};

exports.getVehicleLocation = async (req, res, next) => {
  try {
    ServerResponder(
      res,
      await fleetLocationService.getFleetVehicleLocation(
        req.params.companyVehicleUniqueId,
        req.user,
      ),
    );
  } catch (e) {
    next(e);
  }
};

exports.listMaintenance = async (req, res, next) => {
  try {
    ServerResponder(
      res,
      await maintenanceService.listMaintenance(
        req.params.companyVehicleUniqueId,
        req.user,
      ),
    );
  } catch (e) {
    next(e);
  }
};

exports.createMaintenance = async (req, res, next) => {
  try {
    ServerResponder(
      res,
      await maintenanceService.createMaintenance(
        req.params.companyVehicleUniqueId,
        req.body,
        req.user,
      ),
      HTTP_STATUS.CREATED,
    );
  } catch (e) {
    next(e);
  }
};

exports.updateMaintenance = async (req, res, next) => {
  try {
    ServerResponder(
      res,
      await maintenanceService.updateMaintenance(
        req.params.companyVehicleUniqueId,
        req.params.maintenanceUniqueId,
        req.body,
        req.user,
      ),
    );
  } catch (e) {
    next(e);
  }
};

exports.deleteMaintenance = async (req, res, next) => {
  try {
    ServerResponder(
      res,
      await maintenanceService.deleteMaintenance(
        req.params.companyVehicleUniqueId,
        req.params.maintenanceUniqueId,
        req.user,
      ),
    );
  } catch (e) {
    next(e);
  }
};

exports.getMaintenanceReminders = async (req, res, next) => {
  try {
    const daysAhead = Number(req.query.daysAhead) || 7;
    let companyUniqueId = req.query.companyUniqueId || null;
    if (!companyUniqueId && !(Number(req.user?.roleId) === 3 || Number(req.user?.roleId) === 6)) {
      companyUniqueId = await finance.resolveCompanyUniqueIdForUser(req.user, null);
    }
    const data = await maintenanceReminderService.getDueMaintenanceVehicles(
      daysAhead,
      companyUniqueId,
    );
    ServerResponder(res, {
      message: "Maintenance reminders fetched successfully",
      data,
    });
  } catch (e) {
    next(e);
  }
};

exports.runMaintenanceReminders = async (req, res, next) => {
  try {
    const daysAhead = Number(req.body?.daysAhead || req.query.daysAhead) || 7;
    let companyUniqueId = req.body?.companyUniqueId || req.query.companyUniqueId || null;
    if (!companyUniqueId && !(Number(req.user?.roleId) === 3 || Number(req.user?.roleId) === 6)) {
      companyUniqueId = await finance.resolveCompanyUniqueIdForUser(req.user, null);
    }
    const result = await maintenanceReminderService.runMaintenanceReminderCheck({
      daysAhead,
      companyUniqueId,
      trigger: "manual",
    });
    ServerResponder(res, {
      message: "Maintenance reminders processed",
      data: result,
    });
  } catch (e) {
    next(e);
  }
};

exports.getDocumentExpiryReminders = async (req, res, next) => {
  try {
    const daysAhead = Number(req.query.daysAhead) || 30;
    let companyUniqueId = req.query.companyUniqueId || null;
    if (!companyUniqueId && !(Number(req.user?.roleId) === 3 || Number(req.user?.roleId) === 6)) {
      companyUniqueId = await finance.resolveCompanyUniqueIdForUser(req.user, null);
    }
    const data = await documentExpiryReminderService.getDueDocumentExpiryVehicles(
      daysAhead,
      companyUniqueId,
    );
    ServerResponder(res, {
      message: "Document expiry reminders fetched successfully",
      data,
    });
  } catch (e) {
    next(e);
  }
};

exports.runDocumentExpiryReminders = async (req, res, next) => {
  try {
    const daysAhead = Number(req.body?.daysAhead || req.query.daysAhead) || 30;
    let companyUniqueId = req.body?.companyUniqueId || req.query.companyUniqueId || null;
    if (!companyUniqueId && !(Number(req.user?.roleId) === 3 || Number(req.user?.roleId) === 6)) {
      companyUniqueId = await finance.resolveCompanyUniqueIdForUser(req.user, null);
    }
    const result = await documentExpiryReminderService.runDocumentExpiryReminderCheck({
      daysAhead,
      companyUniqueId,
      trigger: "manual",
    });
    ServerResponder(res, {
      message: "Document expiry reminders processed",
      data: result,
    });
  } catch (e) {
    next(e);
  }
};

exports.getFleetAuditHistory = async (req, res, next) => {
  try {
    ServerResponder(
      res,
      await fleetHistoryService.getFleetAuditHistory(
        req.params.companyVehicleUniqueId,
        req.user,
      ),
    );
  } catch (e) {
    next(e);
  }
};

exports.bulkRemoveVehicles = async (req, res, next) => {
  try {
    const ids = req.body.companyVehicleUniqueIds || [];
    const data = [];
    for (const companyVehicleUniqueId of ids) {
      try {
        await executeInTransaction(() =>
          service.removeVehicle(
            companyVehicleUniqueId,
            req.user.userUniqueId,
            req.user,
          ),
        );
        data.push({ companyVehicleUniqueId, success: true });
      } catch (err) {
        data.push({
          companyVehicleUniqueId,
          success: false,
          message: err.message,
        });
      }
    }
    ServerResponder(res, { message: "Bulk remove completed", data });
  } catch (e) {
    next(e);
  }
};

exports.bulkDeactivateVehicles = async (req, res, next) => {
  try {
    const ids = req.body.companyVehicleUniqueIds || [];
    const data = [];
    for (const companyVehicleUniqueId of ids) {
      try {
        await executeInTransaction(() =>
          service.updateCompanyVehicle(
            companyVehicleUniqueId,
            { fleetAvailabilityStatus: "inactive" },
            req.user,
          ),
        );
        data.push({ companyVehicleUniqueId, success: true });
      } catch (err) {
        data.push({
          companyVehicleUniqueId,
          success: false,
          message: err.message,
        });
      }
    }
    ServerResponder(res, { message: "Bulk deactivate completed", data });
  } catch (e) {
    next(e);
  }
};
