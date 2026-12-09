"use strict";

/**
 * SantimPay status reconciliation.
 *
 * The hosted checkout settles through the `notifyUrl` webhook, but delivery is
 * not guaranteed (tunnel down, signature rejected, gateway hiccup). Without a
 * fallback a deposit would sit in `PENDING` forever even though the payer
 * cancelled or the session expired.
 *
 * This service asks SantimPay for the authoritative transaction status and
 * feeds a terminal result through the exact same money-safe path as the
 * webhook (`applyGatewayResultToDeposit`): row lock, idempotent transition,
 * integer-cent amount match, balance credited only on COMPLETED.
 *
 * Two entry points:
 * - `reconcileSantimPayDeposits({ userUniqueId, ownerType })` for an explicit
 *   refresh from the wallet (always scoped to the owner).
 * - `reconcilePendingSantimPayDeposits()` for the background sweeper that
 *   repairs deposits whose webhook never arrived.
 */

const { pool } = require("../../Middleware/Database.config");
const { executeInTransaction } = require("../../Utils/DatabaseTransaction");
const { minutesAgo } = require("../../Utils/CurrentDate");
const logger = require("../../Utils/logger");
const { checkTransactionStatus } = require("../../Utils/SantimPayService");
const { TIME } = require("../../Utils/Constants");
const {
  applyGatewayResultToDeposit,
} = require("./payment.service");
const {
  notifyDepositStatusChangedSafely,
} = require("../../Utils/DepositSocket");
const AppError = require("../../Utils/AppError");

const SANTIMPAY_SOURCE_KEY = "santimpay";
const DEFAULT_MIN_AGE_MINUTES = 2;
const DEFAULT_OWNER_BATCH_LIMIT = 10;
const DEFAULT_SWEEP_BATCH_LIMIT = 25;
const DEFAULT_SWEEP_INTERVAL_SECONDS = 120;
const BOOT_DELAY_SECONDS = 45;

// SantimPay reports a refused/timed-out payment as FAILED ("The transaction is
// canceled or third party times out."); the other values are defensive aliases.
const TERMINAL_STATUSES = new Set([
  "COMPLETED",
  "FAILED",
  "DECLINED",
  "CANCELLED",
  "CANCELED",
  "EXPIRED",
  "REVERSED",
]);

const pick = (source, keys) => {
  for (const key of keys) {
    if (source[key] !== undefined && source[key] !== null) {
      return source[key];
    }
  }
  return undefined;
};

// The status API returns the transaction at the top level. Some deployments (and
// the vendor SDK docs) wrap it in `{ data: {...} }`; accept both.
const unwrapTransaction = (response) => {
  if (!response || typeof response !== "object" || Array.isArray(response)) {
    return null;
  }
  if (
    response.data &&
    typeof response.data === "object" &&
    !Array.isArray(response.data)
  ) {
    return response.data;
  }
  return response;
};

const gatewayStatusOf = (transaction) =>
  String(pick(transaction, ["Status", "status"]) ?? "")
    .trim()
    .toUpperCase();

/**
 * Reconcile one deposit against SantimPay's authoritative status.
 *
 * Never throws: a gateway/network error leaves the row untouched so the next
 * sweep can retry, and one bad deposit cannot abort a batch.
 *
 * @param {{ userDepositUniqueId: string }} deposit
 * @returns {Promise<{ userDepositUniqueId: string, gatewayStatus: string|null,
 *   status?: string, updated: boolean, message?: string }>}
 */
const reconcileSantimPayDeposit = async (deposit) => {
  const userDepositUniqueId = deposit?.userDepositUniqueId;
  if (!userDepositUniqueId) {
    throw new AppError(
      "userDepositUniqueId is required for reconciliation",
      AppError.BAD_REQUEST,
    );
  }

  try {
    // The gateway indexes by the id we sent at initiation, which is our
    // userDepositUniqueId (not externalTransactionId, known only later).
    const response = await checkTransactionStatus(userDepositUniqueId);
    const transaction = unwrapTransaction(response);
    if (!transaction) {
      return {
        userDepositUniqueId,
        gatewayStatus: null,
        updated: false,
        message: "SantimPay returned an empty transaction",
      };
    }

    const gatewayStatus = gatewayStatusOf(transaction);
    if (!gatewayStatus) {
      return {
        userDepositUniqueId,
        gatewayStatus: null,
        updated: false,
        message: "SantimPay returned no transaction status",
      };
    }

    // A poll that still sees PENDING must not rewrite depositTime or clear the
    // stored reason; leave the row for the webhook / next sweep.
    if (!TERMINAL_STATUSES.has(gatewayStatus)) {
      return {
        userDepositUniqueId,
        gatewayStatus,
        updated: false,
        message: "SantimPay still reports the payment as pending",
      };
    }

    const amount = pick(transaction, ["totalAmount", "amount"]);
    if (
      gatewayStatus === "COMPLETED" &&
      (amount === undefined || amount === "")
    ) {
      // Never let a missing amount flow into applyGatewayResultToDeposit: it
      // would be treated as a mismatch and mark a real payment FAILED.
      logger.warn("SantimPay reported COMPLETED without an amount", {
        userDepositUniqueId,
        txnId: pick(transaction, ["txnId", "txnID", "transactionId"]),
      });
      return {
        userDepositUniqueId,
        gatewayStatus,
        updated: false,
        message: "SantimPay reported COMPLETED without an amount",
      };
    }

    const result = await executeInTransaction(async () =>
      applyGatewayResultToDeposit({
        depositUniqueId: userDepositUniqueId,
        externalTransactionId: pick(transaction, [
          "txnId",
          "txnID",
          "transactionId",
        ]),
        status: gatewayStatus,
        amount,
        currency: pick(transaction, ["currency", "Currency"]),
        message: pick(transaction, ["message", "StatusReason"]),
        paymentVia: pick(transaction, [
          "paymentVia",
          "paymentvia",
          "paymentViaName",
        ]),
        gatewayName: "SantimPay",
      }),
    );

    if (result?.updated) {
      // Same event as the webhook path: the wallet listens for it and refetches
      // instead of waiting for the next manual refresh.
      void notifyDepositStatusChangedSafely({
        ownerType: deposit.ownerType,
        ownerUniqueId: deposit.userUniqueId,
        userDepositUniqueId,
        status: result.status,
      });
    }

    return {
      userDepositUniqueId,
      gatewayStatus,
      status: result?.status,
      updated: result?.updated === true,
      message: result?.message,
    };
  } catch (error) {
    logger.warn("SantimPay status reconciliation failed", {
      userDepositUniqueId,
      error: error?.message || String(error),
    });
    return {
      userDepositUniqueId,
      gatewayStatus: null,
      updated: false,
      message: "SantimPay status check failed",
    };
  }
};

/**
 * Select gateway deposits that are still PENDING. The age guard keeps the
 * status API out of the critical path right after checkout opens, where an
 * in-flight payment is expected to be PENDING.
 */
const listPendingSantimPayDeposits = async ({
  userUniqueId,
  ownerType,
  userDepositUniqueId,
  minAgeMinutes = DEFAULT_MIN_AGE_MINUTES,
  limit = DEFAULT_SWEEP_BATCH_LIMIT,
} = {}) => {
  const conditions = [
    "dd.userDepositDeletedAt IS NULL",
    "dd.userDepositDeletedBy IS NULL",
    "dd.depositStatus = 'PENDING'",
    "ds.sourceKey = ?",
    "dd.userDepositCreatedAt <= ?",
  ];
  const params = [SANTIMPAY_SOURCE_KEY, minutesAgo(minAgeMinutes)];

  if (userUniqueId) {
    conditions.push("dd.userUniqueId = ?");
    params.push(userUniqueId);
  }
  if (ownerType) {
    conditions.push("dd.ownerType = ?");
    params.push(String(ownerType).trim().toUpperCase());
  }
  if (userDepositUniqueId) {
    conditions.push("dd.userDepositUniqueId = ?");
    params.push(userDepositUniqueId);
  }

  const sql = `
    SELECT dd.userDepositUniqueId, dd.ownerType, dd.userUniqueId
    FROM UserDeposit dd
    JOIN DepositSource ds
      ON ds.depositSourceUniqueId = dd.depositSourceUniqueId
    WHERE ${conditions.join(" AND ")}
    ORDER BY dd.userDepositCreatedAt ASC
    LIMIT ?`;

  const [rows] = await pool.query(sql, [...params, Number(limit)]);
  return rows;
};

const reconcileRows = async (rows) => {
  const results = [];
  for (const row of rows) {
    // Sequential on purpose: the batch is small and this avoids a burst of
    // outbound calls (and lock contention) against the gateway.
    results.push(await reconcileSantimPayDeposit(row));
  }
  return {
    checked: results.length,
    updated: results.filter((result) => result.updated).length,
    results,
  };
};

/**
 * Owner-scoped reconciliation used by the wallet refresh endpoint.
 */
const reconcileSantimPayDeposits = async ({
  userUniqueId,
  ownerType,
  userDepositUniqueId,
  minAgeMinutes = 0,
  limit = DEFAULT_OWNER_BATCH_LIMIT,
} = {}) => {
  if (!userUniqueId || !ownerType) {
    throw new AppError(
      "Owner type and user id are required for reconciliation",
      AppError.BAD_REQUEST,
    );
  }

  const rows = await listPendingSantimPayDeposits({
    userUniqueId,
    ownerType,
    userDepositUniqueId,
    minAgeMinutes,
    limit,
  });
  return reconcileRows(rows);
};

let sweepInFlight = false;

/**
 * Global sweep for deposits whose webhook never arrived. Serves both driver
 * and company deposits.
 */
const reconcilePendingSantimPayDeposits = async ({
  minAgeMinutes = DEFAULT_MIN_AGE_MINUTES,
  limit = DEFAULT_SWEEP_BATCH_LIMIT,
} = {}) => {
  if (sweepInFlight) {
    return { checked: 0, updated: 0, results: [], skipped: true };
  }

  sweepInFlight = true;
  try {
    const rows = await listPendingSantimPayDeposits({
      minAgeMinutes,
      limit,
    });
    return await reconcileRows(rows);
  } finally {
    sweepInFlight = false;
  }
};

/**
 * Periodic reconciler. Runs shortly after boot and then on an interval. The
 * interval is unref'd so it never keeps the process alive on its own.
 */
const startSantimPayReconciliationService = ({
  intervalSeconds = DEFAULT_SWEEP_INTERVAL_SECONDS,
  minAgeMinutes = DEFAULT_MIN_AGE_MINUTES,
  limit = DEFAULT_SWEEP_BATCH_LIMIT,
  runImmediately = true,
} = {}) => {
  let running = false;

  const run = async (trigger) => {
    if (running) {
      logger.debug("SantimPay reconciliation already running", { trigger });
      return { skipped: true };
    }
    running = true;
    try {
      const result = await reconcilePendingSantimPayDeposits({
        minAgeMinutes,
        limit,
      });
      if (result.checked > 0) {
        logger.info("SantimPay reconciliation run", {
          trigger,
          checked: result.checked,
          updated: result.updated,
        });
      }
      return result;
    } catch (error) {
      logger.error("SantimPay reconciliation run failed", {
        trigger,
        error: error.message,
      });
      return { checked: 0, updated: 0, results: [] };
    } finally {
      running = false;
    }
  };

  logger.info("SantimPay reconciliation service started", {
    intervalSeconds,
    minAgeMinutes,
    limit,
    runImmediately,
  });

  let bootTimer;
  if (runImmediately) {
    bootTimer = setTimeout(() => {
      run("startup");
    }, BOOT_DELAY_SECONDS * TIME.MILLISECONDS_PER_SECOND);
    if (typeof bootTimer.unref === "function") bootTimer.unref();
  }

  const intervalId = setInterval(() => {
    run("scheduled");
  }, intervalSeconds * TIME.MILLISECONDS_PER_SECOND);
  if (typeof intervalId.unref === "function") intervalId.unref();

  return {
    stop: () => {
      if (bootTimer) clearTimeout(bootTimer);
      clearInterval(intervalId);
      logger.info("SantimPay reconciliation service stopped");
    },
    intervalId,
    runNow: () => run("manual"),
  };
};

module.exports = {
  reconcileSantimPayDeposit,
  reconcileSantimPayDeposits,
  reconcilePendingSantimPayDeposits,
  startSantimPayReconciliationService,
  listPendingSantimPayDeposits,
  SANTIMPAY_SOURCE_KEY,
  DEFAULT_MIN_AGE_MINUTES,
  DEFAULT_OWNER_BATCH_LIMIT,
  DEFAULT_SWEEP_BATCH_LIMIT,
  DEFAULT_SWEEP_INTERVAL_SECONDS,
};
