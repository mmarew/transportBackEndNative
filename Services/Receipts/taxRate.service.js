"use strict";

const { pool } = require("../../Middleware/Database.config");
const { transactionStorage } = require("../../Utils/TransactionContext");
const { currentDate } = require("../../Utils/CurrentDate");
const AppError = require("../../Utils/AppError");
const { taxRateList } = require("../../Utils/ListOfSeedData");

const db = () => transactionStorage.getStore() || pool;

/**
 * Idempotently insert the predefined tax rates. Safe to call with a plain
 * connection (migrations) or with the request executor (service).
 */
async function ensureTaxRateLookups(executor = db()) {
  for (const row of taxRateList) {
    const [existing] = await executor.query(
      `SELECT taxRateId FROM TaxRate
        WHERE taxRateUniqueId = ? OR taxName = ? OR rate = ?
        LIMIT 1`,
      [row.taxRateUniqueId, row.taxName, row.rate],
    );
    if (existing?.length) continue;
    await executor.query(
      `INSERT INTO TaxRate (taxRateUniqueId, taxName, rate, isActive, createdAt)
       VALUES (?, ?, ?, 1, ?)`,
      [row.taxRateUniqueId, row.taxName, row.rate, currentDate()],
    );
  }
  // Only VAT 15% and VAT 0% are allowed. Deactivate any old rates (5%, 10%, ...).
  await executor.query(
    `UPDATE TaxRate
        SET isActive = 0, updatedAt = ?
      WHERE isActive = 1 AND rate NOT IN (0, 15)`,
    [currentDate()],
  );
}

async function listTaxRates() {
  await ensureTaxRateLookups().catch(() => null);
  const [rows] = await db().query(
    `SELECT taxRateUniqueId, taxName, rate, isActive
       FROM TaxRate
      WHERE isActive = 1
      ORDER BY taxRateId ASC`,
  );
  return {
    message: "success",
    data: (rows || []).map((row) => ({ ...row, rate: Number(row.rate) })),
  };
}

async function resolveTaxRate(requestedRate) {
  await ensureTaxRateLookups().catch(() => null);
  const rate = Number(requestedRate);
  if (!Number.isFinite(rate)) {
    throw new AppError("VAT rate is invalid", AppError.BAD_REQUEST);
  }
  const [rows] = await db().query(
    `SELECT taxRateUniqueId, taxName, rate
       FROM TaxRate
      WHERE isActive = 1 AND rate = ?
      LIMIT 1`,
    [rate],
  );
  if (!rows?.length) {
    throw new AppError(
      "VAT rate must be one of the predefined tax rates",
      AppError.BAD_REQUEST,
    );
  }
  return { ...rows[0], rate: Number(rows[0].rate) };
}

module.exports = {
  ensureTaxRateLookups,
  listTaxRates,
  resolveTaxRate,
};
