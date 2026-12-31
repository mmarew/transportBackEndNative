"use strict";

const AppError = require("../Utils/AppError");
const { db } = require("./CompanyHelper.service");
const finance = require("./CompanyFinance/companyFinance.service");

const getFleetAuditHistory = async (companyVehicleUniqueId, user) => {
  const [cvRows] = await db().query(
    `SELECT companyUniqueId, vehicleUniqueId
       FROM CompanyVehicle
      WHERE companyVehicleUniqueId = ? AND companyVehicleDeletedAt IS NULL
      LIMIT 1`,
    [companyVehicleUniqueId],
  );
  if (!cvRows || cvRows.length === 0) {
    throw new AppError("Fleet vehicle not found", AppError.NOT_FOUND);
  }
  const companyUniqueId = cvRows[0].companyUniqueId;
  const vehicleUniqueId = cvRows[0].vehicleUniqueId;
  await finance.resolveCompanyUniqueIdForUser(user, companyUniqueId);

  const events = [];

  // Company vehicle status/assignment history snapshots.
  const [cvHistory] = await db().query(
    `SELECT ch.changeType, ch.changedByUserId, ch.companyVehicleVersion,
            ch.fleetAvailabilityStatus, ch.approvalStatus, ch.assignmentStartDate,
            ch.assignmentEndDate, ch.companyVehicleUpdatedAt, ch.companyVehicleCreatedAt,
            u.fullName AS changedByName
       FROM CompanyVehicleHistory ch
       LEFT JOIN Users u ON u.userUniqueId = ch.changedByUserId
      WHERE ch.companyVehicleUniqueId = ?
      ORDER BY ch.companyVehicleVersion ASC`,
    [companyVehicleUniqueId],
  );
  for (const row of cvHistory || []) {
    events.push({
      type: "fleet_status",
      changeType: row.changeType,
      at: row.companyVehicleUpdatedAt || row.companyVehicleCreatedAt,
      actor: row.changedByName || row.changedByUserId || "system",
      details: `Fleet ${row.fleetAvailabilityStatus || ""}, approval ${row.approvalStatus || ""}`.trim(),
      version: row.companyVehicleVersion,
    });
  }

  // Driver link history.
  const [vdHistory] = await db().query(
    `SELECT vh.changeType, vh.changedByUserId, vh.vehicleDriverVersion,
            vh.driverUserUniqueId, vh.driverLinkStatus, vh.assignmentStartDate,
            vh.assignmentEndDate, vh.vehicleDriverUpdatedAt, vh.vehicleDriverCreatedAt,
            du.fullName AS driverName, cu.fullName AS changedByName
       FROM VehicleDriverHistory vh
       LEFT JOIN Users du ON du.userUniqueId = vh.driverUserUniqueId
       LEFT JOIN Users cu ON cu.userUniqueId = vh.changedByUserId
      WHERE vh.vehicleUniqueId = ?
      ORDER BY vh.vehicleDriverVersion ASC`,
    [vehicleUniqueId],
  );
  for (const row of vdHistory || []) {
    events.push({
      type: "driver_link",
      changeType: row.changeType,
      at: row.vehicleDriverUpdatedAt || row.vehicleDriverCreatedAt,
      actor: row.changedByName || row.changedByUserId || "system",
      details: `Driver ${row.driverName || row.driverUserUniqueId || "—"} ${row.driverLinkStatus || ""}`.trim(),
      version: row.vehicleDriverVersion,
    });
  }

  // Maintenance history (including soft-deleted rows).
  const [maintenanceRows] = await db().query(
    `SELECT maintenanceType, maintenanceDate, cost, maintenanceCreatedBy,
            maintenanceUpdatedBy, maintenanceCreatedAt, maintenanceUpdatedAt,
            maintenanceDeletedAt, maintenanceDeletedBy, nextDueDate
       FROM VehicleMaintenance
      WHERE vehicleUniqueId = ?
      ORDER BY maintenanceCreatedAt ASC`,
    [vehicleUniqueId],
  );
  for (const row of maintenanceRows || []) {
    events.push({
      type: "maintenance",
      changeType: row.maintenanceDeletedAt ? "DELETE" : "CREATE/UPDATE",
      at: row.maintenanceDeletedAt || row.maintenanceUpdatedAt || row.maintenanceCreatedAt,
      actor:
        row.maintenanceDeletedBy ||
        row.maintenanceUpdatedBy ||
        row.maintenanceCreatedBy ||
        "system",
      details: `${row.maintenanceType || "service"} on ${row.maintenanceDate}${row.cost != null ? `, cost ${row.cost}` : ""}`,
    });
  }

  events.sort((a, b) => {
    const ta = a.at ? new Date(a.at).getTime() : 0;
    const tb = b.at ? new Date(b.at).getTime() : 0;
    return tb - ta;
  });

  return { message: "success", data: events };
};

module.exports = { getFleetAuditHistory };
