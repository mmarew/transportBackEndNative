"use strict";

const { v4: uuidv4 } = require("uuid");
const { currentDate } = require("../Utils/CurrentDate");
const AppError = require("../Utils/AppError");
const { db, assertCompanyManageAccess } = require("./CompanyHelper.service");
const { insertHistoryRecord } = require("./History/History.service");
const {
  usersRoles,
  companyRoles,
  USER_STATUS,
} = require("../Utils/ListOfSeedData");

// Same dispatch roles that may add or remove a fleet vehicle.
const FLEET_MANAGER_ROLE_IDS = [
  companyRoles.ownerUniqueId,
  companyRoles.managerUniqueId,
  companyRoles.dispatcherUniqueId,
];

// Terminal/administrative driver blocks. Onboarding states may still hold a link.
const BLOCKED_DRIVER_STATUSES = new Set([
  USER_STATUS.INACTIVE_USER_IS_BANNED_BY_ADMIN,
  USER_STATUS.ACCOUNT_DELETED,
  USER_STATUS.GRACE_PERIOD_EXPIRED,
]);

const LIVE_ASSIGNMENT_EXCLUDED_STATUSES = [
  "completed",
  "cancelled_by_company",
  "cancelled_by_shipper",
  "cancelled_by_driver",
  "rejected_by_driver",
];

/**
 * Replace the driver linked to a company fleet vehicle in one transaction.
 *
 *  1. Lock the CompanyVehicle row and check company manage access.
 *  2. Refuse an unapproved or inactive fleet vehicle.
 *  3. Refuse when the vehicle has a live job assignment.
 *  4. Validate the new driver (role, not blocked, no other active fleet link).
 *  5. Close the current active VehicleDriver link(s) as inactive.
 *  6. Insert the new active VehicleDriver link.
 *
 * The old link row stays in place for history. Callers refresh driver status
 * after the transaction commits.
 */
exports.replaceFleetDriver = async ({
  companyVehicleUniqueId,
  driverUserUniqueId,
  assignmentStartDate,
  user,
  changedByUserUniqueId,
}) => {
  if (!driverUserUniqueId) {
    throw new AppError("driverUserUniqueId is required", AppError.BAD_REQUEST);
  }

  const executor = db();

  const [[fleet]] = await executor.query(
    `SELECT companyVehicleUniqueId, companyUniqueId, vehicleUniqueId,
            approvalStatus, fleetAvailabilityStatus
       FROM CompanyVehicle
      WHERE companyVehicleUniqueId = ?
        AND companyVehicleDeletedAt IS NULL
      LIMIT 1
      FOR UPDATE`,
    [companyVehicleUniqueId],
  );
  if (!fleet) {
    throw new AppError(
      "Fleet assignment not found or already removed",
      AppError.NOT_FOUND,
    );
  }

  await assertCompanyManageAccess(
    user,
    fleet.companyUniqueId,
    FLEET_MANAGER_ROLE_IDS,
  );

  if (
    fleet.approvalStatus !== "approved" ||
    fleet.fleetAvailabilityStatus !== "active"
  ) {
    throw new AppError(
      "Vehicle is not active in this company fleet. Reactivate it before changing the driver.",
      AppError.CONFLICT,
    );
  }

  const [liveJobs] = await executor.query(
    `SELECT assignmentUniqueId, assignmentStatus
       FROM CompanyBidVehicleAssignment
      WHERE vehicleUniqueId = ?
        AND assignmentDeletedAt IS NULL
        AND assignmentStatus NOT IN (?)
      LIMIT 1`,
    [fleet.vehicleUniqueId, LIVE_ASSIGNMENT_EXCLUDED_STATUSES],
  );
  if (liveJobs.length > 0) {
    throw new AppError(
      "Vehicle is on an active job. Free the job before changing its driver.",
      AppError.CONFLICT,
    );
  }

  const [driverRows] = await executor.query(
    `SELECT u.userUniqueId, ursc.statusId
       FROM Users u
       INNER JOIN UserRole ur
         ON ur.userUniqueId = u.userUniqueId
        AND ur.userRoleDeletedAt IS NULL
       INNER JOIN UserRoleStatusCurrent ursc
         ON ursc.userRoleId = ur.userRoleId
      WHERE u.userUniqueId = ?
        AND u.userDeletedAt IS NULL
        AND COALESCE(u.isDeleted, 0) = 0
        AND ur.roleId = ?
      LIMIT 1`,
    [driverUserUniqueId, usersRoles.driverRoleId],
  );
  const driver = driverRows[0];
  if (!driver || BLOCKED_DRIVER_STATUSES.has(Number(driver.statusId))) {
    throw new AppError(
      "Driver not found or not assignable",
      AppError.BAD_REQUEST,
    );
  }

  const [activeLinks] = await executor.query(
    `SELECT vehicleDriverUniqueId, driverUserUniqueId
       FROM VehicleDriver
      WHERE vehicleUniqueId = ?
        AND driverLinkStatus = 'active'
        AND vehicleDriverDeletedAt IS NULL
      FOR UPDATE`,
    [fleet.vehicleUniqueId],
  );
  if (
    activeLinks.some(
      (link) => link.driverUserUniqueId === driverUserUniqueId,
    )
  ) {
    throw new AppError(
      "Driver is already assigned to this vehicle",
      AppError.BAD_REQUEST,
    );
  }

  const [otherFleetLinks] = await executor.query(
    `SELECT vd.vehicleDriverUniqueId
       FROM VehicleDriver vd
       JOIN CompanyVehicle cv
         ON cv.vehicleUniqueId = vd.vehicleUniqueId
        AND cv.approvalStatus = 'approved'
        AND cv.fleetAvailabilityStatus = 'active'
        AND cv.companyVehicleDeletedAt IS NULL
      WHERE vd.driverUserUniqueId = ?
        AND vd.driverLinkStatus = 'active'
        AND vd.vehicleDriverDeletedAt IS NULL
        AND vd.assignmentEndDate IS NULL
        AND vd.vehicleUniqueId <> ?
      LIMIT 1`,
    [driverUserUniqueId, fleet.vehicleUniqueId],
  );
  if (otherFleetLinks.length > 0) {
    throw new AppError(
      "Driver already has an active fleet association. Deactivate the current fleet/driver link before adding another.",
      AppError.CONFLICT,
    );
  }

  const now = currentDate();
  for (const link of activeLinks) {
    await insertHistoryRecord({
      sourceTable: "VehicleDriver",
      conditions: { vehicleDriverUniqueId: link.vehicleDriverUniqueId },
      changeType: "UPDATE",
      changedByUserId: changedByUserUniqueId,
    });
    await executor.query(
      `UPDATE VehicleDriver
          SET driverLinkStatus = 'inactive',
              assignmentEndDate = COALESCE(assignmentEndDate, ?),
              vehicleDriverUpdatedBy = ?,
              vehicleDriverUpdatedAt = ?
        WHERE vehicleDriverUniqueId = ?`,
      [now, changedByUserUniqueId, now, link.vehicleDriverUniqueId],
    );
  }

  const vehicleDriverUniqueId = uuidv4();
  const startDate = assignmentStartDate || now;
  await executor.query(
    `INSERT INTO VehicleDriver
      (vehicleDriverUniqueId, vehicleUniqueId, driverUserUniqueId,
       driverLinkStatus, assignmentStartDate, assignmentEndDate,
       vehicleDriverCreatedBy, vehicleDriverCreatedAt)
     VALUES (?, ?, ?, 'active', ?, NULL, ?, ?)`,
    [
      vehicleDriverUniqueId,
      fleet.vehicleUniqueId,
      driverUserUniqueId,
      startDate,
      changedByUserUniqueId,
      now,
    ],
  );

  return {
    message: "Fleet driver replaced",
    data: {
      companyVehicleUniqueId: fleet.companyVehicleUniqueId,
      vehicleUniqueId: fleet.vehicleUniqueId,
      vehicleDriverUniqueId,
      driverUserUniqueId,
      previousVehicleDriverUniqueId: activeLinks[0]?.vehicleDriverUniqueId || null,
      previousDriverUserUniqueId: activeLinks[0]?.driverUserUniqueId || null,
      driverLinkStatus: "active",
      assignmentStatus: "active",
      assignmentStartDate: startDate,
    },
  };
};
