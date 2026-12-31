"use strict";

const AppError = require("../Utils/AppError");
const { db } = require("./CompanyHelper.service");
const finance = require("./CompanyFinance/companyFinance.service");

const round = (value, digits = 2) => {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  const factor = 10 ** digits;
  return Math.round(num * factor) / factor;
};

const toDateString = (value) => {
  if (!value) return null;
  if (typeof value === "string") {
    const match = value.match(/^(\d{4}-\d{2}-\d{2})/);
    if (match) return match[1];
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
};

const shiftDate = (dateString, days) => {
  const date = new Date(`${dateString}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

const normalizeDateRange = (filters = {}) => {
  const today = new Date().toISOString().slice(0, 10);
  const toDate = toDateString(filters.toDate) || today;
  const fromDate = toDateString(filters.fromDate) || shiftDate(toDate, -29);
  if (fromDate > toDate) {
    throw new AppError("fromDate must be on or before toDate", AppError.BAD_REQUEST);
  }
  return { fromDate, toDate };
};

const haversineKm = (lat1, lng1, lat2, lng2) => {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
};

const sumRouteDistances = (rows = []) => {
  const distanceByVehicle = new Map();
  let currentJourney = null;
  let previousPoint = null;
  let currentVehicle = null;

  for (const row of rows) {
    const lat = Number(row.latitude);
    const lng = Number(row.longitude);
    const journeyKey = `${row.vehicleUniqueId}:${row.journeyUniqueId}`;
    if (journeyKey !== currentJourney) {
      currentJourney = journeyKey;
      currentVehicle = row.vehicleUniqueId;
      previousPoint = null;
    }
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      if (previousPoint) {
        const segment = haversineKm(
          previousPoint.lat,
          previousPoint.lng,
          lat,
          lng,
        );
        distanceByVehicle.set(
          currentVehicle,
          (distanceByVehicle.get(currentVehicle) || 0) + segment,
        );
      }
      previousPoint = { lat, lng };
    }
  }
  return distanceByVehicle;
};

const getFleetReport = async (filters = {}, user = {}) => {
  const companyUniqueId = await finance.resolveCompanyUniqueIdForUser(
    user,
    filters.companyUniqueId,
  );
  const { fromDate, toDate } = normalizeDateRange(filters);

  const [fleetRows] = await db().query(
    `SELECT cv.companyVehicleUniqueId, cv.vehicleUniqueId,
            v.licensePlate, vt.vehicleTypeName
       FROM CompanyVehicle cv
       JOIN Vehicle v ON v.vehicleUniqueId = cv.vehicleUniqueId
       LEFT JOIN VehicleTypes vt ON vt.vehicleTypeUniqueId = v.vehicleTypeUniqueId
      WHERE cv.companyUniqueId = ?
        AND cv.companyVehicleDeletedAt IS NULL
      ORDER BY v.licensePlate ASC`,
    [companyUniqueId],
  );

  const [utilizationRows] = await db().query(
    `SELECT cba.vehicleUniqueId,
            COUNT(CASE WHEN cba.assignmentStatus = 'completed' THEN 1 END) AS trips,
            COUNT(DISTINCT DATE(COALESCE(j.journeyCompletedAt, cba.assignmentCreatedAt))) AS activeDays
       FROM CompanyBidVehicleAssignment cba
       JOIN CompanyBidRequest cbr
         ON cbr.companyBidRequestUniqueId = cba.companyBidRequestUniqueId
       LEFT JOIN Journey j
         ON j.journeyDecisionUniqueId = cba.journeyDecisionUniqueId
      WHERE cbr.companyUniqueId = ?
        AND cba.assignmentDeletedAt IS NULL
        AND cba.assignmentStatus NOT IN
            ('rejected_by_driver','cancelled_by_company','cancelled_by_shipper','cancelled_by_driver')
        AND DATE(COALESCE(j.journeyCompletedAt, cba.assignmentCreatedAt)) BETWEEN ? AND ?
      GROUP BY cba.vehicleUniqueId`,
    [companyUniqueId, fromDate, toDate],
  );

  const [routeRows] = await db().query(
    `SELECT cba.vehicleUniqueId, j.journeyUniqueId,
            jrp.latitude, jrp.longitude
       FROM CompanyBidVehicleAssignment cba
       JOIN CompanyBidRequest cbr
         ON cbr.companyBidRequestUniqueId = cba.companyBidRequestUniqueId
       JOIN Journey j
         ON j.journeyDecisionUniqueId = cba.journeyDecisionUniqueId
       JOIN JourneyRoutePoints jrp
         ON jrp.journeyDecisionUniqueId = j.journeyDecisionUniqueId
      WHERE cbr.companyUniqueId = ?
        AND cba.assignmentDeletedAt IS NULL
        AND jrp.journeyRoutePointsDeletedAt IS NULL
        AND cba.assignmentStatus NOT IN
            ('rejected_by_driver','cancelled_by_company','cancelled_by_shipper','cancelled_by_driver')
        AND DATE(COALESCE(j.journeyCompletedAt, cba.assignmentCreatedAt)) BETWEEN ? AND ?
      ORDER BY cba.vehicleUniqueId, j.journeyUniqueId, jrp.pointId`,
    [companyUniqueId, fromDate, toDate],
  );

  const [expenseRows] = await db().query(
    `SELECT e.vehicleUniqueId,
            COALESCE(SUM(CASE WHEN t.expenseTypeKey = 'FUEL_OWN_VEHICLE'
                              THEN e.amount ELSE 0 END), 0) AS fuelCost,
            COALESCE(SUM(CASE WHEN t.expenseTypeKey = 'REPAIR_MAINTENANCE_OWN_VEHICLE'
                              THEN e.amount ELSE 0 END), 0) AS repairCost
       FROM CompanyExpense e
       JOIN CompanyExpenseType t
         ON t.companyExpenseTypeUniqueId = e.companyExpenseTypeUniqueId
      WHERE e.companyUniqueId = ?
        AND e.deletedAt IS NULL
        AND e.vehicleUniqueId IS NOT NULL
        AND DATE(e.expenseDate) BETWEEN ? AND ?
        AND t.expenseTypeKey IN
            ('FUEL_OWN_VEHICLE','REPAIR_MAINTENANCE_OWN_VEHICLE')
      GROUP BY e.vehicleUniqueId`,
    [companyUniqueId, fromDate, toDate],
  );

  const [maintenanceRows] = await db().query(
    `SELECT vehicleUniqueId, COALESCE(SUM(cost), 0) AS maintenanceCost
       FROM VehicleMaintenance
      WHERE companyUniqueId = ?
        AND maintenanceDeletedAt IS NULL
        AND maintenanceDate BETWEEN ? AND ?
      GROUP BY vehicleUniqueId`,
    [companyUniqueId, fromDate, toDate],
  );

  const utilizationByVehicle = new Map(
    (utilizationRows || []).map((row) => [row.vehicleUniqueId, row]),
  );
  const distances = sumRouteDistances(routeRows || []);
  const expenseByVehicle = new Map(
    (expenseRows || []).map((row) => [row.vehicleUniqueId, row]),
  );
  const maintenanceByVehicle = new Map(
    (maintenanceRows || []).map((row) => [row.vehicleUniqueId, row]),
  );

  const vehicles = (fleetRows || []).map((row) => {
    const usage = utilizationByVehicle.get(row.vehicleUniqueId) || {};
    const expense = expenseByVehicle.get(row.vehicleUniqueId) || {};
    const maintenance = maintenanceByVehicle.get(row.vehicleUniqueId) || {};
    const distanceKm = round(distances.get(row.vehicleUniqueId) || 0, 1);
    const fuelCost = round(expense.fuelCost || 0);
    const repairCost = round(expense.repairCost || 0);
    const maintenanceCost = round(maintenance.maintenanceCost || 0);
    const totalCost = round(fuelCost + repairCost + maintenanceCost);
    return {
      companyVehicleUniqueId: row.companyVehicleUniqueId,
      vehicleUniqueId: row.vehicleUniqueId,
      licensePlate: row.licensePlate,
      vehicleTypeName: row.vehicleTypeName || null,
      trips: Number(usage.trips || 0),
      distanceKm,
      activeDays: Number(usage.activeDays || 0),
      fuelCost,
      repairCost,
      maintenanceCost,
      totalCost,
      costPerKm: distanceKm > 0 ? round(totalCost / distanceKm) : null,
    };
  });

  const totals = vehicles.reduce(
    (acc, vehicle) => ({
      trips: acc.trips + vehicle.trips,
      distanceKm: round(acc.distanceKm + vehicle.distanceKm, 1),
      activeDays: acc.activeDays + vehicle.activeDays,
      fuelCost: round(acc.fuelCost + vehicle.fuelCost),
      repairCost: round(acc.repairCost + vehicle.repairCost),
      maintenanceCost: round(acc.maintenanceCost + vehicle.maintenanceCost),
      totalCost: round(acc.totalCost + vehicle.totalCost),
    }),
    {
      trips: 0,
      distanceKm: 0,
      activeDays: 0,
      fuelCost: 0,
      repairCost: 0,
      maintenanceCost: 0,
      totalCost: 0,
    },
  );
  totals.costPerKm =
    totals.distanceKm > 0 ? round(totals.totalCost / totals.distanceKm) : null;

  // Cost and fuel alerts: simple rules that flag vehicles or the fleet when
  // spending looks out of line. These are hints for the dispatcher, not errors.
  const alerts = [];
  const costPerKmValues = vehicles
    .map((v) => v.costPerKm)
    .filter((v) => v !== null && Number.isFinite(v));
  const avgCostPerKm =
    costPerKmValues.length > 0
      ? costPerKmValues.reduce((a, b) => a + b, 0) / costPerKmValues.length
      : null;

  for (const vehicle of vehicles) {
    const spend = vehicle.fuelCost + vehicle.repairCost + vehicle.maintenanceCost;
    if (vehicle.distanceKm === 0 && spend > 0) {
      alerts.push({
        type: "cost_without_distance",
        severity: "warning",
        vehicleUniqueId: vehicle.vehicleUniqueId,
        licensePlate: vehicle.licensePlate,
        message: `${vehicle.licensePlate}: costs recorded but no GPS distance in range.`,
      });
    }
    if (
      avgCostPerKm !== null &&
      vehicle.costPerKm !== null &&
      vehicle.costPerKm > avgCostPerKm * 1.5
    ) {
      alerts.push({
        type: "high_cost_per_km",
        severity: "warning",
        vehicleUniqueId: vehicle.vehicleUniqueId,
        licensePlate: vehicle.licensePlate,
        message: `${vehicle.licensePlate}: cost per km is well above the fleet average.`,
      });
    }
    if (
      vehicle.maintenanceCost > 0 &&
      vehicle.maintenanceCost > vehicle.fuelCost &&
      vehicle.fuelCost >= 0
    ) {
      alerts.push({
        type: "maintenance_exceeds_fuel",
        severity: "info",
        vehicleUniqueId: vehicle.vehicleUniqueId,
        licensePlate: vehicle.licensePlate,
        message: `${vehicle.licensePlate}: maintenance cost is higher than fuel cost.`,
      });
    }
    if (vehicle.trips > 0 && vehicle.totalCost === 0) {
      alerts.push({
        type: "missing_costs",
        severity: "info",
        vehicleUniqueId: vehicle.vehicleUniqueId,
        licensePlate: vehicle.licensePlate,
        message: `${vehicle.licensePlate}: trips recorded but no costs in range.`,
      });
    }
  }

  if (totals.totalCost > 0 && totals.distanceKm === 0) {
    alerts.push({
      type: "fleet_cost_without_distance",
      severity: "warning",
      message: "Fleet has costs but no recorded GPS distance in range.",
    });
  }

  return {
    message: "success",
    data: {
      companyUniqueId,
      fromDate,
      toDate,
      currency: "ETB",
      vehicles,
      totals,
      alerts,
    },
  };
};

module.exports = {
  getFleetReport,
  normalizeDateRange,
  sumRouteDistances,
  haversineKm,
};
