"use strict";

const { pool } = require("../../Middleware/Database.config");
const { currentDate } = require("../../Utils/CurrentDate");
const logger = require("../../Utils/logger");
const config = require("../../Config/eims.config");
const { journeyStatusMap } = require("../../Utils/ListOfSeedData");
const { submitReceiptToEims } = require("./eimsSubmission.service");

const DEFAULT_INTERVAL_SECONDS = 300;
const BATCH_LIMIT = 20;
const MAX_RETRIES = 8;

/**
 * Creates `awaiting_company` rows for completed journeys where the completion
 * hook failed, without issuing receipts. Go-forward only: requires an explicit
 * SHIPPER_RECEIPTS_START_AT cutoff so historical journeys are never backfilled.
 */
async function sweepMissingCompletionReceipts({ limit = BATCH_LIMIT } = {}) {
  const cutoff = process.env.SHIPPER_RECEIPTS_START_AT;
  if (String(process.env.SHIPPER_RECEIPTS_ENABLED || "").toLowerCase() === "false") {
    return { scanned: 0, skipped: "RECEIPTS_DISABLED" };
  }
  if (!cutoff) return { scanned: 0, skipped: "NO_GO_FORWARD_CUTOFF" };

  const [rows] = await pool.query(
    `SELECT j.journeyUniqueId
       FROM Journey j
       JOIN JourneyDecisions jd
         ON jd.journeyDecisionUniqueId = j.journeyDecisionUniqueId
       LEFT JOIN JobRecite jr
         ON jr.jobType = 'TRANSPORT_JOURNEY'
        AND jr.jobUniqueId = j.journeyUniqueId
        AND jr.transactionType = 'JOB_COMPLETION'
      WHERE j.journeyStatusId = ?
        AND jr.jobReciteId IS NULL
        AND j.journeyCompletedAt >= ?
      ORDER BY j.journeyCompletedAt DESC
      LIMIT ?`,
    [
      Number(journeyStatusMap.journeyCompleted),
      cutoff,
      Math.min(100, Math.max(1, Number(limit) || BATCH_LIMIT)),
    ],
  );

  const { recordCompletionReceiptTrigger } = require("./receipt.service");
  let created = 0;
  for (const r of rows || []) {
    try {
      const receipt = await recordCompletionReceiptTrigger(r.journeyUniqueId);
      if (receipt) created += 1;
    } catch (error) {
      logger.warn("Completion receipt sweep failed", {
        journeyUniqueId: r.journeyUniqueId,
        error: error.message,
      });
    }
  }
  return { scanned: (rows || []).length, created, at: currentDate() };
}

async function sweepPendingEimsReceipts({ limit = BATCH_LIMIT } = {}) {
  if (!config.enabled) return { scanned: 0, submitted: 0, skipped: "EIMS_DISABLED" };

  const [rows] = await pool.query(
    `SELECT jobReciteUniqueId, fiscalRetryCount
       FROM JobRecite
      WHERE receiptStatus IN ('pending_fiscal', 'fiscal_failed')
        AND receiptNumber IS NOT NULL
        AND (updatedAt IS NULL OR updatedAt <= DATE_SUB(NOW(), INTERVAL 2 MINUTE))
        AND fiscalRetryCount < ?
      ORDER BY createdAt ASC
      LIMIT ?`,
    [MAX_RETRIES, Math.min(100, Math.max(1, Number(limit) || BATCH_LIMIT))],
  );

  let submitted = 0;
  let failed = 0;
  for (const r of rows || []) {
    try {
      const res = await submitReceiptToEims(r.jobReciteUniqueId);
      if (res?.data?.receiptStatus === "issued") submitted += 1;
      else failed += 1;
    } catch (error) {
      failed += 1;
      logger.warn("EIMS sweep failed for receipt", {
        jobReciteUniqueId: r.jobReciteUniqueId,
        error: error.message,
      });
    }
  }
  return { scanned: (rows || []).length, submitted, failed, at: currentDate() };
}

function startEimsSweepService({
  intervalSeconds = DEFAULT_INTERVAL_SECONDS,
  runImmediately = false,
} = {}) {
  if (!config.enabled && !process.env.SHIPPER_RECEIPTS_START_AT) return null;
  const tick = () => {
    sweepMissingCompletionReceipts().catch((error) => {
      logger.error("Completion receipt sweep error", { error: error.message });
    });
    if (config.enabled) {
      sweepPendingEimsReceipts().catch((error) => {
        logger.error("EIMS receipt sweep error", { error: error.message });
      });
    }
  };
  if (runImmediately) tick();
  const intervalId = setInterval(tick, intervalSeconds * 1000);
  return {
    stop: () => clearInterval(intervalId),
    intervalId,
    sweepNow: async () => ({
      completion: await sweepMissingCompletionReceipts(),
      eims: await sweepPendingEimsReceipts(),
    }),
  };
}

module.exports = {
  sweepMissingCompletionReceipts,
  sweepPendingEimsReceipts,
  startEimsSweepService,
};
