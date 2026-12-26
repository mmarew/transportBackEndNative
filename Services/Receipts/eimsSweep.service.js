"use strict";

const { pool } = require("../../Middleware/Database.config");
const { currentDate } = require("../../Utils/CurrentDate");
const logger = require("../../Utils/logger");
const config = require("../../Config/eims.config");
const { submitReceiptToEims } = require("./eimsSubmission.service");

const DEFAULT_INTERVAL_SECONDS = 300;
const BATCH_LIMIT = 20;
const MAX_RETRIES = 8;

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
  // No completion sweep: receipts are created only when the company issues
  // them from the pending completed-journey list.
  if (!config.enabled) return null;
  const tick = () => {
    sweepPendingEimsReceipts().catch((error) => {
      logger.error("EIMS receipt sweep error", { error: error.message });
    });
  };
  if (runImmediately) tick();
  const intervalId = setInterval(tick, intervalSeconds * 1000);
  return {
    stop: () => clearInterval(intervalId),
    intervalId,
    sweepNow: async () => ({
      eims: await sweepPendingEimsReceipts(),
    }),
  };
}

module.exports = {
  sweepPendingEimsReceipts,
  startEimsSweepService,
};
