"use strict";

/**
 * Document expiry reminder service.
 *
 * Finds fleet vehicles whose documents are expired or expire soon and notifies
 * the operations chat via Telegram. Runs on a daily schedule and can also be
 * triggered manually through the API.
 */

const logger = require("../Utils/logger");
const { currentDate } = require("../Utils/CurrentDate");
const { db } = require("./CompanyHelper.service");
const telegram = require("../Utils/TelegramNotifier");

const DEFAULT_INTERVAL_SECONDS = 24 * 60 * 60; // one day
const DEFAULT_DAYS_AHEAD = 30;
const BOOT_DELAY_SECONDS = 60;

const getDueDocumentExpiryVehicles = async (daysAhead = DEFAULT_DAYS_AHEAD, companyUniqueId = null) => {
  const clauses = [
    "cv.companyVehicleDeletedAt IS NULL",
    "cv.approvalStatus = 'approved'",
    "ad.documentExpirationDate IS NOT NULL",
    "ad.attachedDocumentAcceptance <> 'REJECTED'",
    "ad.documentExpirationDate <= DATE_ADD(CURDATE(), INTERVAL ? DAY)",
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
            MIN(ad.documentExpirationDate) AS nearestExpiry
       FROM CompanyVehicle cv
       JOIN Vehicle v ON v.vehicleUniqueId = cv.vehicleUniqueId
       LEFT JOIN VehicleTypes vt ON vt.vehicleTypeUniqueId = v.vehicleTypeUniqueId
       JOIN TransportCompany tc ON tc.companyUniqueId = cv.companyUniqueId
       LEFT JOIN VehicleDriver vd
              ON vd.vehicleUniqueId = cv.vehicleUniqueId
             AND vd.driverLinkStatus = 'active'
             AND vd.assignmentEndDate IS NULL
       LEFT JOIN Users u ON u.userUniqueId = vd.driverUserUniqueId
       JOIN AttachedDocuments ad
         ON ad.ownerType = 'vehicle'
        AND ad.ownerUniqueId = cv.vehicleUniqueId
      ${where}
      GROUP BY cv.companyVehicleUniqueId, v.licensePlate, vt.vehicleTypeName,
               cv.companyUniqueId, tc.companyName, u.fullName
     HAVING MIN(ad.documentExpirationDate) <= DATE_ADD(CURDATE(), INTERVAL ? DAY)
      ORDER BY nearestExpiry ASC, v.licensePlate ASC`,
    [...params, daysAhead],
  );
  return rows || [];
};

const runDocumentExpiryReminderCheck = async (options = {}) => {
  const {
    daysAhead = DEFAULT_DAYS_AHEAD,
    trigger = "manual",
    companyUniqueId = null,
  } = options;
  const due = await getDueDocumentExpiryVehicles(daysAhead, companyUniqueId);
  if (due.length === 0) {
    logger.info("Document expiry reminder check completed", {
      trigger,
      dueCount: 0,
      timestamp: currentDate(),
    });
    return { checked: due.length, dueCount: 0, notified: false };
  }

  const lines = ["📄 *Documents expiring*"];
  for (const row of due) {
    const expiry = row.nearestExpiry
      ? new Date(row.nearestExpiry).toLocaleDateString("en-GB")
      : "—";
    lines.push(
      `• ${String(row.licensePlate ?? "—")} (${String(row.companyName ?? "—")}) — expires ${expiry}`,
    );
  }
  lines.push(`Total affected: ${due.length}`);

  try {
    await telegram.sendTelegramMessage(lines.join("\n"));
  } catch (error) {
    logger.warn("Document expiry notification failed", {
      error: error.message,
    });
  }

  logger.info("Document expiry reminder check completed", {
    trigger,
    dueCount: due.length,
    timestamp: currentDate(),
  });
  return { checked: due.length, dueCount: due.length, notified: true };
};

const startDocumentExpiryReminderService = (options = {}) => {
  const {
    intervalSeconds = DEFAULT_INTERVAL_SECONDS,
    daysAhead = DEFAULT_DAYS_AHEAD,
    runImmediately = true,
  } = options;

  logger.info("Starting Document Expiry Reminder Service", {
    intervalSeconds,
    daysAhead,
    runImmediately,
    timestamp: currentDate(),
  });

  const runCheck = async (trigger) => {
    try {
      await runDocumentExpiryReminderCheck({ daysAhead, trigger });
    } catch (error) {
      logger.error("Document expiry reminder check failed", {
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
      logger.info("Document Expiry Reminder Service stopped", {
        timestamp: currentDate(),
      });
    },
    intervalId,
    runNow: () => runCheck("manual"),
  };
};

module.exports = {
  getDueDocumentExpiryVehicles,
  runDocumentExpiryReminderCheck,
  startDocumentExpiryReminderService,
  DEFAULT_INTERVAL_SECONDS,
  DEFAULT_DAYS_AHEAD,
  BOOT_DELAY_SECONDS,
};
