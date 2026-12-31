"use strict";

const { v4: uuidv4 } = require("uuid");
const { currentDate } = require("../Utils/CurrentDate");
const AppError = require("../Utils/AppError");
const {
  db,
  assertCompanyAccess,
  assertCompanyManageAccess,
} = require("./CompanyHelper.service");
const { companyRoles } = require("../Utils/ListOfSeedData");

const MAINTENANCE_MANAGER_ROLE_IDS = [
  companyRoles.ownerUniqueId,
  companyRoles.managerUniqueId,
  companyRoles.dispatcherUniqueId,
];

const MAINTENANCE_FIELDS = [
  "maintenanceType",
  "maintenanceDate",
  "odometerKm",
  "cost",
  "vendor",
  "notes",
  "nextDueDate",
];

const mapMaintenance = (row) => ({
  maintenanceUniqueId: row.maintenanceUniqueId,
  vehicleUniqueId: row.vehicleUniqueId,
  companyUniqueId: row.companyUniqueId,
  maintenanceType: row.maintenanceType,
  maintenanceDate: row.maintenanceDate,
  odometerKm: row.odometerKm === null ? null : Number(row.odometerKm),
  cost: row.cost === null ? null : Number(row.cost),
  vendor: row.vendor ?? null,
  notes: row.notes ?? null,
  nextDueDate: row.nextDueDate ?? null,
  maintenanceCreatedAt: row.maintenanceCreatedAt,
});

const resolveFleet = async (companyVehicleUniqueId) => {
  const [rows] = await db().query(
    `SELECT companyVehicleUniqueId, companyUniqueId, vehicleUniqueId
       FROM CompanyVehicle
      WHERE companyVehicleUniqueId = ?
        AND companyVehicleDeletedAt IS NULL
      LIMIT 1`,
    [companyVehicleUniqueId],
  );
  if (!rows || rows.length === 0) {
    throw new AppError(
      "Fleet assignment not found or already removed",
      AppError.NOT_FOUND,
    );
  }
  return rows[0];
};

exports.listMaintenance = async (companyVehicleUniqueId, user) => {
  const fleet = await resolveFleet(companyVehicleUniqueId);
  await assertCompanyAccess(user, fleet.companyUniqueId);

  const [rows] = await db().query(
    `SELECT *
       FROM VehicleMaintenance
      WHERE vehicleUniqueId = ?
        AND maintenanceDeletedAt IS NULL
      ORDER BY maintenanceDate DESC, maintenanceId DESC`,
    [fleet.vehicleUniqueId],
  );
  return {
    message: "Vehicle maintenance fetched successfully",
    data: (rows || []).map(mapMaintenance),
  };
};

exports.createMaintenance = async (companyVehicleUniqueId, data = {}, user = {}) => {
  const fleet = await resolveFleet(companyVehicleUniqueId);
  await assertCompanyManageAccess(
    user,
    fleet.companyUniqueId,
    MAINTENANCE_MANAGER_ROLE_IDS,
  );

  const maintenanceUniqueId = uuidv4();
  const now = currentDate();
  await db().query(
    `INSERT INTO VehicleMaintenance
      (maintenanceUniqueId, vehicleUniqueId, companyUniqueId, maintenanceType,
       maintenanceDate, odometerKm, cost, vendor, notes, nextDueDate,
       maintenanceCreatedBy, maintenanceCreatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      maintenanceUniqueId,
      fleet.vehicleUniqueId,
      fleet.companyUniqueId,
      data.maintenanceType || "service",
      data.maintenanceDate,
      data.odometerKm ?? null,
      data.cost ?? null,
      data.vendor ?? null,
      data.notes ?? null,
      data.nextDueDate ?? null,
      user.userUniqueId,
      now,
    ],
  );

  const [rows] = await db().query(
    `SELECT * FROM VehicleMaintenance WHERE maintenanceUniqueId = ? LIMIT 1`,
    [maintenanceUniqueId],
  );
  return {
    message: "Maintenance record added",
    data: mapMaintenance(rows[0]),
  };
};

exports.updateMaintenance = async (
  companyVehicleUniqueId,
  maintenanceUniqueId,
  changes = {},
  user = {},
) => {
  const fleet = await resolveFleet(companyVehicleUniqueId);
  await assertCompanyManageAccess(
    user,
    fleet.companyUniqueId,
    MAINTENANCE_MANAGER_ROLE_IDS,
  );

  const [existing] = await db().query(
    `SELECT maintenanceId
       FROM VehicleMaintenance
      WHERE maintenanceUniqueId = ?
        AND vehicleUniqueId = ?
        AND maintenanceDeletedAt IS NULL
      LIMIT 1`,
    [maintenanceUniqueId, fleet.vehicleUniqueId],
  );
  if (!existing || existing.length === 0) {
    throw new AppError("Maintenance record not found", AppError.NOT_FOUND);
  }

  const setParts = [];
  const values = [];
  for (const field of MAINTENANCE_FIELDS) {
    if (changes[field] !== undefined) {
      setParts.push(`${field} = ?`);
      values.push(changes[field]);
    }
  }
  if (setParts.length === 0) {
    throw new AppError("No maintenance fields provided", AppError.BAD_REQUEST);
  }
  setParts.push("maintenanceUpdatedAt = ?");
  values.push(currentDate(), maintenanceUniqueId);
  await db().query(
    `UPDATE VehicleMaintenance SET ${setParts.join(", ")} WHERE maintenanceUniqueId = ?`,
    values,
  );

  const [rows] = await db().query(
    `SELECT * FROM VehicleMaintenance WHERE maintenanceUniqueId = ? LIMIT 1`,
    [maintenanceUniqueId],
  );
  return {
    message: "Maintenance record updated",
    data: mapMaintenance(rows[0]),
  };
};

exports.deleteMaintenance = async (
  companyVehicleUniqueId,
  maintenanceUniqueId,
  user = {},
) => {
  const fleet = await resolveFleet(companyVehicleUniqueId);
  await assertCompanyManageAccess(
    user,
    fleet.companyUniqueId,
    MAINTENANCE_MANAGER_ROLE_IDS,
  );

  const [res] = await db().query(
    `UPDATE VehicleMaintenance
        SET maintenanceDeletedAt = ?,
            maintenanceUpdatedAt = ?
      WHERE maintenanceUniqueId = ?
        AND vehicleUniqueId = ?
        AND maintenanceDeletedAt IS NULL`,
    [currentDate(), currentDate(), maintenanceUniqueId, fleet.vehicleUniqueId],
  );
  if (!res || res.affectedRows === 0) {
    throw new AppError("Maintenance record not found", AppError.NOT_FOUND);
  }
  return { message: "Maintenance record removed", data: null };
};
