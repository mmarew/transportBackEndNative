"use strict";

const { db, assertCompanyAccess } = require("../CompanyHelper.service");
const AppError = require("../../Utils/AppError");
const logger = require("../../Utils/logger");
const { usersRoles } = require("../../Utils/ListOfSeedData");
const {
  ACTIVE_JOURNEY_STATUSES,
  liveJourneySql,
} = require("../DriverQueue/helpers");

const AVAILABILITY_BUCKETS = new Set(["free", "reserved", "notAssignable"]);
const ACTIVE_JOURNEY_STATUS_SQL = ACTIVE_JOURNEY_STATUSES.join(", ");
const TERMINAL_ASSIGNMENT_STATUS_SQL = [
  "'completed'",
  "'cancelled_by_company'",
  "'cancelled_by_shipper'",
  "'cancelled_by_driver'",
  "'rejected_by_driver'",
].join(", ");

// This must stay identical to the terminal states used by
// findDriverBusyState/assertDriverNotDoubleBooked. The availability list is only
// useful if "free" here means the POST will actually accept the driver.
const ACTIVE_ASSIGNMENT_SQL = `EXISTS (
  SELECT 1 FROM CompanyBidVehicleAssignment cba
   WHERE (cba.driverUserUniqueId = vd.driverUserUniqueId OR cba.vehicleUniqueId = cv.vehicleUniqueId)
     AND cba.assignmentDeletedAt IS NULL
     AND cba.assignmentStatus NOT IN (${TERMINAL_ASSIGNMENT_STATUS_SQL})
)`;

const DRIVER_JOURNEY_SQL = `EXISTS (
  SELECT 1 FROM JourneyDecisions jd
  JOIN DriverRequest dr ON dr.driverRequestId = jd.driverRequestId
   WHERE dr.userUniqueId = vd.driverUserUniqueId
     AND dr.driverRequestDeletedAt IS NULL
     AND jd.journeyStatusId IN (${ACTIVE_JOURNEY_STATUS_SQL})
     AND ${liveJourneySql({
       decisionAlias: "jd",
       driverRequestAlias: "dr",
       assignmentAlias: "cbaLiveDriver",
     })}
)`;

const VEHICLE_JOURNEY_SQL = `EXISTS (
  SELECT 1
    FROM CompanyBidVehicleAssignment cbaVehicle
    JOIN JourneyDecisions jd2 ON jd2.journeyDecisionUniqueId = cbaVehicle.journeyDecisionUniqueId
    JOIN DriverRequest dr2 ON dr2.driverRequestId = jd2.driverRequestId
   WHERE cbaVehicle.vehicleUniqueId = cv.vehicleUniqueId
     AND cbaVehicle.assignmentDeletedAt IS NULL
     AND cbaVehicle.assignmentStatus NOT IN (${TERMINAL_ASSIGNMENT_STATUS_SQL})
     AND jd2.journeyDecisionDeletedAt IS NULL
     AND dr2.driverRequestDeletedAt IS NULL
     AND jd2.journeyStatusId IN (${ACTIVE_JOURNEY_STATUS_SQL})
     AND ${liveJourneySql({
       decisionAlias: "jd2",
       driverRequestAlias: "dr2",
       assignmentAlias: "cbaLiveVehicle",
     })}
)`;

const shapeRow = (row, includeReason = false) => {
  const shaped = {
    driverUserUniqueId: row.driverUserUniqueId,
    fullName: row.fullName,
    phoneNumber: row.phoneNumber,
    email: row.email,
    vehicleUniqueId: row.vehicleUniqueId,
    licensePlate: row.licensePlate,
    plateNumber: row.licensePlate,
    vehicleTypeUniqueId: row.vehicleTypeUniqueId,
    vehicleTypeName: row.vehicleTypeName,
    companyVehicleUniqueId: row.companyVehicleUniqueId,
    statusId: row.statusId,
    statusName: row.statusName,
    statusDescription: row.statusDescription,
  };
  if (includeReason) {
    shaped.reason = row.reason || "role_status_not_on_duty";
  }
  return shaped;
};

/**
 * Returns the company's dispatchable fleet split by backend-owned availability.
 *
 * `free` is the ONLY bucket that may be used to build a company assignment
 * payload. It uses the same busy definition as the assignment POST's
 * assertDriverNotDoubleBooked guard, so a driver held by a journey/assignment
 * (including status 2 on an order) is never offered to a dispatcher.
 */
const getAssignmentAvailability = async ({
  companyUniqueId,
  vehicleTypeUniqueId,
  availability,
  user,
}) => {
  if (!companyUniqueId) {
    throw new AppError("companyUniqueId is required", AppError.BAD_REQUEST);
  }

  const requestedAvailability = availability
    ? String(availability).trim()
    : null;
  if (
    requestedAvailability &&
    !AVAILABILITY_BUCKETS.has(requestedAvailability)
  ) {
    throw new AppError("Invalid availability filter", AppError.BAD_REQUEST);
  }

  await assertCompanyAccess(user, companyUniqueId);

  const filters = [companyUniqueId];
  let vehicleTypeFilter = "";
  if (vehicleTypeUniqueId) {
    vehicleTypeFilter = "AND v.vehicleTypeUniqueId = ?";
    filters.push(vehicleTypeUniqueId);
  }

  const [rows] = await db().query(
    `SELECT
       cv.companyVehicleUniqueId,
       cv.vehicleUniqueId,
       cv.fleetAvailabilityStatus AS companyVehicleFleetAvailabilityStatus,
       v.licensePlate,
       v.vehicleTypeUniqueId,
       vt.vehicleTypeName,
       vd.driverUserUniqueId,
       u.fullName,
       u.phoneNumber,
       u.email,
       ur.userRoleId,
       ursc.statusId,
       s.statusName,
       s.statusDescription,
       CASE
         WHEN ${ACTIVE_ASSIGNMENT_SQL}
           OR ${DRIVER_JOURNEY_SQL}
           OR ${VEHICLE_JOURNEY_SQL} THEN 'reserved'
         WHEN ursc.statusId = 1 THEN 'free'
         ELSE 'notAssignable'
       END AS availability,
       CASE
         WHEN ${ACTIVE_ASSIGNMENT_SQL} THEN 'on_active_assignment'
         WHEN ${DRIVER_JOURNEY_SQL} OR ${VEHICLE_JOURNEY_SQL} THEN 'on_active_journey'
         WHEN ursc.statusId = 1 THEN NULL
         ELSE 'role_status_not_on_duty'
       END AS reason
      FROM CompanyVehicle cv
      JOIN Vehicle v ON cv.vehicleUniqueId = v.vehicleUniqueId
      LEFT JOIN VehicleTypes vt ON vt.vehicleTypeUniqueId = v.vehicleTypeUniqueId
      JOIN VehicleDriver vd ON cv.vehicleUniqueId = vd.vehicleUniqueId
      JOIN Users u ON u.userUniqueId = vd.driverUserUniqueId
      JOIN UserRole ur ON ur.userUniqueId = vd.driverUserUniqueId AND ur.roleId = ${usersRoles.driverRoleId} AND ur.userRoleDeletedAt IS NULL
      LEFT JOIN UserRoleStatusCurrent ursc ON ursc.userRoleId = ur.userRoleId
      LEFT JOIN Statuses s ON s.statusId = ursc.statusId
      WHERE cv.companyUniqueId = ?
        AND cv.fleetAvailabilityStatus = 'active'
        AND cv.companyVehicleDeletedAt IS NULL
        AND vd.driverLinkStatus = 'active'
        AND vd.assignmentEndDate IS NULL
        AND u.isDeleted IS NULL
        AND u.userDeletedAt IS NULL
        ${vehicleTypeFilter}
      ORDER BY availability, u.fullName`,
    filters,
  );

  const result = {
    free: [],
    reserved: [],
    notAssignable: [],
  };

  for (const row of rows) {
    if (!AVAILABILITY_BUCKETS.has(row.availability)) continue;
    result[row.availability].push(shapeRow(row, row.availability !== "free"));
  }

  const counts = {
    free: result.free.length,
    reserved: result.reserved.length,
    notAssignable: result.notAssignable.length,
    total: rows.length,
  };

  logger.info("Assignment availability resolved", {
    companyUniqueId,
    vehicleTypeUniqueId: vehicleTypeUniqueId || null,
    requestedAvailability,
    counts,
  });

  if (requestedAvailability) {
    return {
      message: "success",
      data: {
        companyUniqueId,
        availability: requestedAvailability,
        counts: {
          [requestedAvailability]: counts[requestedAvailability],
          total: counts.total,
        },
        items: result[requestedAvailability],
      },
    };
  }

  return {
    message: "success",
    data: {
      companyUniqueId,
      counts,
      ...result,
    },
  };
};

module.exports = { getAssignmentAvailability };
