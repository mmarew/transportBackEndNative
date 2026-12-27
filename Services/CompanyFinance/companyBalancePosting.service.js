"use strict";

const { v4: uuidv4 } = require("uuid");
const { currentDate, formatDateTime } = require("../../Utils/CurrentDate");
const { EAT_OFFSET_MS } = require("../../Utils/Timezone");
const AppError = require("../../Utils/AppError");
const { pool } = require("../../Middleware/Database.config");
const { transactionStorage } = require("../../Utils/TransactionContext");
const { roundMoney } = require("./companyFinance.math");

const db = () => transactionStorage.getStore() || pool;

const todayEat = () => currentDate().slice(0, 10);

const toEatDate = (value) => {
  if (!value) return todayEat();
  if (value instanceof Date) {
    return formatDateTime(new Date(value.getTime() + EAT_OFFSET_MS)).slice(0, 10);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10);
  }
  const parsed = new Date(value);
  if (!Number.isNaN(parsed.getTime())) {
    return formatDateTime(new Date(parsed.getTime() + EAT_OFFSET_MS)).slice(0, 10);
  }
  return todayEat();
};

const toNumber = (value) => Number(value || 0);

const formatPosting = (row, companyUniqueId) => ({
  companyBalancePostingUniqueId: row?.companyBalancePostingUniqueId || null,
  companyUniqueId: row?.companyUniqueId || companyUniqueId,
  sourceType: row?.sourceType || null,
  sourceUniqueId: row?.sourceUniqueId || null,
  accountUniqueId: row?.accountUniqueId || null,
  balanceDate: row?.balanceDate || null,
  sourceDate: row?.sourceDate || null,
  amount: toNumber(row?.amount),
  openingBalance: toNumber(row?.openingBalance),
  closingBalance: toNumber(row?.closingBalance),
  balance: toNumber(row?.closingBalance),
  description: row?.description || null,
  createdAt: row?.createdAt || null,
  currency: "ETB",
});

/** Latest posting row gives the current net job balance in one lookup. */
const getCurrentCompanyBalance = async (companyUniqueId, executor = db()) => {
  const [rows] = await executor.query(
    `SELECT * FROM CompanyBalancePosting
      WHERE companyUniqueId = ?
      ORDER BY companyBalancePostingId DESC
      LIMIT 1`,
    [companyUniqueId],
  );
  return formatPosting(rows?.[0], companyUniqueId);
};

/**
 * Register one actual cash movement (payment received, expense paid, reversal)
 * with a running closingBalance. Idempotent by (sourceType, sourceUniqueId).
 * Call inside a DB transaction.
 *
 * @param {Object} params
 * @param {string} params.companyUniqueId
 * @param {"INCOME"|"EXPENSE"|"REVERSAL"|"OPENING"|"TRANSFER"} params.sourceType
 * @param {string} params.sourceUniqueId - unique ID of the income/expense/payment row
 * @param {number} params.amount - positive for income, negative for expense/reversal
 * @param {string|Date} [params.eventDate] - actual payment/spend date (EAT)
 * @param {string} [params.description]
 * @param {string} [params.accountUniqueId] - optional cash/bank account link
 */
const applyCompanyBalancePosting = async ({
  companyUniqueId,
  sourceType,
  sourceUniqueId,
  amount,
  eventDate,
  description,
  accountUniqueId,
}) => {
  if (!companyUniqueId || !sourceUniqueId) {
    throw new AppError("companyUniqueId and sourceUniqueId are required", AppError.BAD_REQUEST);
  }
  const signedAmount = roundMoney(toNumber(amount));
  if (!Number.isFinite(signedAmount) || signedAmount === 0) return null;
  if (
    !["INCOME", "EXPENSE", "REVERSAL", "OPENING", "TRANSFER"].includes(sourceType)
  ) {
    throw new AppError("Invalid balance posting sourceType", AppError.BAD_REQUEST);
  }

  const executor = db();
  const balanceDate = toEatDate(eventDate);
  const sourceDate = toEatDate(eventDate);

  // Serialize concurrent postings for the same company.
  await executor.query(
    `SELECT companyUniqueId FROM TransportCompany WHERE companyUniqueId = ? FOR UPDATE`,
    [companyUniqueId],
  );

  const [existing] = await executor.query(
    `SELECT * FROM CompanyBalancePosting
      WHERE sourceType = ? AND sourceUniqueId = ? LIMIT 1`,
    [sourceType, sourceUniqueId],
  );
  if (existing?.length) {
    return { posted: false, balance: formatPosting(existing[0], companyUniqueId) };
  }

  const [latestRows] = await executor.query(
    `SELECT closingBalance
       FROM CompanyBalancePosting
      WHERE companyUniqueId = ?
      ORDER BY companyBalancePostingId DESC
      LIMIT 1`,
    [companyUniqueId],
  );
  const openingBalance = roundMoney(toNumber(latestRows?.[0]?.closingBalance));
  const closingBalance = roundMoney(openingBalance + signedAmount);

  const [inserted] = await executor.query(
    `INSERT IGNORE INTO CompanyBalancePosting
       (companyBalancePostingUniqueId, companyUniqueId, sourceType,
        sourceUniqueId, sourceDate, amount, openingBalance, closingBalance,
        balanceDate, description, accountUniqueId)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
       COALESCE(?, (SELECT accountUniqueId FROM CompanyFinanceAccount
                     WHERE companyUniqueId = ? AND isActive = 1
                     ORDER BY companyFinanceAccountId ASC LIMIT 1)))`,
    [
      uuidv4(),
      companyUniqueId,
      sourceType,
      sourceUniqueId,
      sourceDate,
      signedAmount,
      openingBalance,
      closingBalance,
      balanceDate,
      description ? String(description).slice(0, 255) : null,
      accountUniqueId || null,
      companyUniqueId,
    ],
  );
  if (!inserted.affectedRows) {
    return { posted: false, balance: await getCurrentCompanyBalance(companyUniqueId, executor) };
  }

  return {
    posted: true,
    balance: {
      companyUniqueId,
      accountUniqueId: accountUniqueId || null,
      balanceDate,
      amount: signedAmount,
      openingBalance,
      closingBalance,
      balance: closingBalance,
      currency: "ETB",
    },
  };
};

/** Paginated posting history (the full transaction ledger for a company). */
const getCompanyBalanceHistory = async (
  companyUniqueId,
  { fromDate, toDate, page = 1, limit = 30, sourceType } = {},
) => {
  const conditions = ["companyUniqueId = ?"];
  const params = [companyUniqueId];
  if (fromDate) {
    conditions.push("balanceDate >= ?");
    params.push(toEatDate(fromDate));
  }
  if (toDate) {
    conditions.push("balanceDate <= ?");
    params.push(toEatDate(toDate));
  }
  if (sourceType) {
    conditions.push("sourceType = ?");
    params.push(sourceType);
  }
  const where = `WHERE ${conditions.join(" AND ")}`;
  const pageNum = Math.max(1, Number(page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(limit) || 30));
  const offset = (pageNum - 1) * pageSize;

  const [[{ total }]] = await db().query(
    `SELECT COUNT(*) AS total FROM CompanyBalancePosting ${where}`,
    params,
  );
  const [rows] = await db().query(
    `SELECT * FROM CompanyBalancePosting ${where}
      ORDER BY companyBalancePostingId DESC
      LIMIT ? OFFSET ?`,
    [...params, pageSize, offset],
  );
  return {
    message: "success",
    data: rows.map((r) => formatPosting(r, companyUniqueId)),
    pagination: { page: pageNum, limit: pageSize, total: Number(total || 0) },
  };
};

/**
 * Idempotent backfill from historical settled incomes and expenses into the
 * posting ledger. Run once after deploying for existing data.
 */
const rebuildCompanyBalancePostings = async (companyUniqueId) => {
  if (!companyUniqueId) {
    throw new AppError("companyUniqueId is required", AppError.BAD_REQUEST);
  }
  const executor = db();
  const [incomeRows] = await executor.query(
    `SELECT companyIncomeUniqueId, companyIncomeAmount, settledAt, incomeDate
       FROM CompanyIncome
      WHERE companyUniqueId = ? AND deletedAt IS NULL
        AND settlementStatus = 'SETTLED'
      ORDER BY COALESCE(settledAt, incomeDate) ASC, companyIncomeId ASC`,
    [companyUniqueId],
  );
  const [expenseRows] = await executor.query(
    `SELECT companyExpenseUniqueId, amount, expenseDate
       FROM CompanyExpense
      WHERE companyUniqueId = ? AND deletedAt IS NULL
      ORDER BY expenseDate ASC, companyExpenseId ASC`,
    [companyUniqueId],
  );
  const events = [
    ...incomeRows.map((r) => ({
      sourceType: "INCOME",
      sourceUniqueId: r.companyIncomeUniqueId,
      amount: toNumber(r.companyIncomeAmount),
      eventDate: r.settledAt || r.incomeDate,
      description: "Backfilled settled company income",
    })),
    ...expenseRows.map((r) => ({
      sourceType: "EXPENSE",
      sourceUniqueId: r.companyExpenseUniqueId,
      amount: -toNumber(r.amount),
      eventDate: r.expenseDate,
      description: "Backfilled company expense",
    })),
  ].sort(
    (a, b) =>
      String(toEatDate(a.eventDate)).localeCompare(String(toEatDate(b.eventDate))) ||
      String(a.sourceUniqueId).localeCompare(String(b.sourceUniqueId)),
  );

  for (const event of events) {
    await applyCompanyBalancePosting({ companyUniqueId, ...event });
  }
  return getCurrentCompanyBalance(companyUniqueId, executor);
};

module.exports = {
  todayEat,
  toEatDate,
  applyCompanyBalancePosting,
  getCurrentCompanyBalance,
  getCompanyBalanceHistory,
  rebuildCompanyBalancePostings,
};
