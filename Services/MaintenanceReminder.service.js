"use strict";

/**
 * Maintenance reminder service.
 *
 * Finds fleet vehicles whose next service is due (or due soon) and notifies
 * the operations chat via Telegram. Runs on a daily schedule and can also be
 * triggered manually through the API.
 */

const logger = require("../Utils/logger");
const { currentDate } = require("../Utils/CurrentDate");
const { db } = require("./CompanyHelper.service");
const telegram = require("../Utils/TelegramNotifier");

const DEFAULT_INTERVAL_SECONDS = 24 * 60 * 60; // one day
const DEFAULT_DAYS_AHEAD = 7;
const BOOT_DELAY_SECONDS = 60;

/**
 * Query fleet vehicles whose next service is due within `daysAhead` days.
 *
 * @param {number} [daysAhead=7] - how far ahead to look
 * @param {string} [companyUniqueId] - optional company filter
 * @returns {Promise<Array>} list of due vehicles
 */
const getDueMaintenanceVehicles = async (daysAhead = DEFAULT_DAYS_AHEAD, companyUniqueId = null) => {
  const clauses = [
    "cv.companyVehicleDeletedAt IS NULL",
    "cv.approvalStatus = 'approved'",
    "vm.nextDueDate IS NOT NULL",
    "vm.nextDueDate <= DATE_ADD(CURDATE(), INTERVAL ? DAY)",
  ];
  const params = [daysAhead];
  if (companyUniqueId) {
    clauses.push("cv.companyUniqueId = ?");
    params.push(companyUniqueId);
  }
  const where = `WHERE ${clauses.join(" AND ")}`;
  const [rows] = await db().query(
    `SELECT cv.companyVehicleUniqueId,
            v.licensePlate,
            vt.vehicleTypeName,
            cv.companyUniqueId,
            tc.companyName,
            u.fullName AS driverFullName,
            vm.maintenanceType,
            vm.nextDueDate
       FROM CompanyVehicle cv
       JOIN Vehicle v ON v.vehicleUniqueId = cv.vehicleUniqueId
       JOIN VehicleTypes vt ON vt.vehicleTypeUniqueId = v.vehicleTypeUniqueId
       JOIN TransportCompany tc ON tc.companyUniqueId = cv.companyUniqueId
       LEFT JOIN VehicleDriver vd
              ON vd.vehicleUniqueId = cv.vehicleUniqueId
             AND vd.driverLinkStatus = 'active'
             AND vd.assignmentEndDate IS NULL
       LEFT JOIN Users u ON u.userUniqueId = vd.driverUserUniqueId
       JOIN VehicleMaintenance vm
         ON vm.vehicleUniqueId = cv.vehicleUniqueId
        AND vm.maintenanceDeletedAt IS NULL
        AND vm.maintenanceId = (
              SELECT vm2.maintenanceId
                FROM VehicleMaintenance vm2
               WHERE vm2.vehicleUniqueId = cv.vehicleUniqueId
                 AND vm2.maintenanceDeletedAt IS NULL
                 AND vm2.nextDueDate IS NOT NULL
               ORDER BY vm2.maintenanceDate DESC, vm2.maintenanceId DESC
               LIMIT 1
            )
     ${where}
     ORDER BY vm.nextDueDate ASC, v.licensePlate ASC`,
    params,
  );
  return rows || [];
};

/**
 * Run one reminder pass: find due vehicles and notify the operations chat.
 *
 * @param {object} [options]
 * @param {number} [options.daysAhead]
 * @param {string} [options.trigger] - "startup" | "scheduled" | "manual"
 * @param {string} [options.companyUniqueId] - optional company filter
 * @returns {Promise<{checked:number, dueCount:number, notified:boolean}>}
 */
const runMaintenanceReminderCheck = async (options = {}) => {
  const {
    daysAhead = DEFAULT_DAYS_AHEAD,
    trigger = "manual",
    companyUniqueId = null,
  } = options;
  const due = await getDueMaintenanceVehicles(daysAhead, companyUniqueId);
  if (due.length === 0) {
    logger.info("Maintenance reminder check completed", {
      trigger,
      dueCount: 0,
      timestamp: currentDate(),
    });
    return { checked: due.length, dueCount: 0, notified: false };
  }

  const lines = ["🛠️ *Maintenance due*"];
  for (const row of due) {
    const dueDate = row.nextDueDate
      ? new Date(row.nextDueDate).toLocaleDateString("en-GB")
      : "—";
    lines.push(
      `• ${String(row.licensePlate ?? "—")} (${String(row.companyName ?? "—")}) — ${String(row.maintenanceType ?? "service")} due ${dueDate}`,
    );
  }
  lines.push(`Total due: ${due.length}`);

  try {
    await telegram.sendTelegramMessage(lines.join("\n"));
  } catch (error) {
    logger.warn("Maintenance reminder notification failed", {
      error: error.message,
    });
  }

  logger.info("Maintenance reminder check completed", {
    trigger,
    dueCount: due.length,
    timestamp: currentDate(),
  });
  return { checked: due.length, dueCount: due.length, notified: true };
};

/**
 * Starts the periodic reminder service.
 *
 * @param {object} [options]
 * @param {number} [options.intervalSeconds]
 * @param {number} [options.daysAhead]
 * @param {boolean} [options.runImmediately]
 * @returns {{stop: Function, intervalId: NodeJS.Timeout, runNow: Function}}
 */
const startMaintenanceReminderService = (options = {}) => {
  const {
    intervalSeconds = DEFAULT_INTERVAL_SECONDS,
    daysAhead = DEFAULT_DAYS_AHEAD,
    runImmediately = true,
  } = options;

  logger.info("Starting Maintenance Reminder Service", {
    intervalSeconds,
    daysAhead,
    runImmediately,
    timestamp: currentDate(),
  });

  const runCheck = async (trigger) => {
    try {
      await runMaintenanceReminderCheck({ daysAhead, trigger });
    } catch (error) {
      logger.error("Maintenance reminder check failed", {
        trigger,
        error: error.message,
      });
    }
  };

  let bootTimer;
  if (runImmediately) {
    bootTimer = setTimeout(() => {
      runCheck("startup");
    }, BOOT_DELAY_SECONDS * 1000);
    if (typeof bootTimer.unref === "function") bootTimer.unref();
  }

  const intervalId = setInterval(() => {
    runCheck("scheduled");
  }, intervalSeconds * 1000);
  if (typeof intervalId.unref === "function") intervalId.unref();

  return {
    stop: () => {
      if (bootTimer) clearTimeout(bootTimer);
      clearInterval(intervalId);
      logger.info("Maintenance Reminder Service stopped", {
        timestamp: currentDate(),
      });
    },
    intervalId,
    runNow: () => runCheck("manual"),
  };
};

module.exports = {
  getDueMaintenanceVehicles,
  runMaintenanceReminderCheck,
  startMaintenanceReminderService,
  DEFAULT_INTERVAL_SECONDS,
  DEFAULT_DAYS_AHEAD,
  BOOT_DELAY_SECONDS,
};
