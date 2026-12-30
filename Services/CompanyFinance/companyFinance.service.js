"use strict";

const { v4: uuidv4 } = require("uuid");
const { pool } = require("../../Middleware/Database.config");
const { transactionStorage } = require("../../Utils/TransactionContext");
const { insertData } = require("../../CRUD/Create/CreateData");
const { currentDate, formatDateTime } = require("../../Utils/CurrentDate");
const { roundMoney } = require("./companyFinance.math");
const {
  applyCompanyBalancePosting,
  getCurrentCompanyBalance,
  getCompanyBalanceHistory: getPostingHistory,
  rebuildCompanyBalancePostings,
  toEatDate,
} = require("./companyBalancePosting.service");
const AppError = require("../../Utils/AppError");
const logger = require("../../Utils/logger");
const {
  logFinanceAudit,
  assertPeriodOpen,
} = require("./companyFinanceControl.service");
const {
  usersRoles,
  companyRoles,
  companyExpenseTypeList,
  companyIncomeTypeList,
} = require("../../Utils/ListOfSeedData");

const db = () => transactionStorage.getStore() || pool;

function isPlatformAdmin(user) {
  const roleId = Number(user?.roleId);
  return (
    roleId === Number(usersRoles.adminRoleId) ||
    roleId === Number(usersRoles.supperAdminRoleId)
  );
}

// Finance officers manage all finance records (accounts, expenses, incomes,
// commissions, reports). Cashiers can only record incomes and issue receipts.
const FINANCE_MANAGER_COMPANY_ROLE_IDS = [
  companyRoles.ownerUniqueId,
  companyRoles.managerUniqueId,
  companyRoles.financeOfficerUniqueId,
];
const CASHIER_COMPANY_ROLE_IDS = [
  ...FINANCE_MANAGER_COMPANY_ROLE_IDS,
  companyRoles.cashierUniqueId,
];

const allowedRoleIdsForOptions = ({ requireManager = false, allowCashier = false } = {}) => {
  if (!requireManager) return null;
  return allowCashier ? CASHIER_COMPANY_ROLE_IDS : FINANCE_MANAGER_COMPANY_ROLE_IDS;
};

async function assertCompanyAccessForUser(user, companyUniqueId, options = {}) {
  if (!companyUniqueId) throw new AppError("Company not found", AppError.NOT_FOUND);
  if (isPlatformAdmin(user)) return companyUniqueId;
  const [rows] = await db().query(
    `SELECT companyRoleUniqueId FROM CompanyMembership
      WHERE userUniqueId = ? AND companyUniqueId = ?
        AND membershipStatus = 'active' AND membershipDeletedAt IS NULL`,
    [user?.userUniqueId, companyUniqueId],
  );
  const allowedRoleIds = allowedRoleIdsForOptions(options);
  const hasAllowedRole = (rows || []).some(
    (row) => !allowedRoleIds || allowedRoleIds.includes(row.companyRoleUniqueId),
  );
  if (
    !rows?.length ||
    (allowedRoleIds && !hasAllowedRole)
  ) {
    throw new AppError("Access denied for this company", AppError.FORBIDDEN);
  }
  return companyUniqueId;
}

async function resolveCompanyUniqueIdForUser(user, requestedCompanyUniqueId, options = {}) {
  if (requestedCompanyUniqueId) {
    return assertCompanyAccessForUser(user, requestedCompanyUniqueId, options);
  }
  if (isPlatformAdmin(user)) {
    throw new AppError("companyUniqueId is required", AppError.BAD_REQUEST);
  }
  const [rows] = await db().query(
    `SELECT companyUniqueId, companyRoleUniqueId FROM CompanyMembership
      WHERE userUniqueId = ? AND membershipStatus = 'active' AND membershipDeletedAt IS NULL`,
    [user?.userUniqueId],
  );
  const allowedRoleIds = allowedRoleIdsForOptions(options);
  const eligible = rows.filter(
    (r) => !allowedRoleIds || allowedRoleIds.includes(r.companyRoleUniqueId),
  );
  const ids = [...new Set(eligible.map((r) => r.companyUniqueId).filter(Boolean))];
  if (!ids.length) throw new AppError("No active company membership", AppError.FORBIDDEN);
  if (ids.length > 1) {
    throw new AppError(
      "companyUniqueId is required because you belong to more than one company",
      AppError.BAD_REQUEST,
    );
  }
  return ids[0];
}

const ensureSeededLookups = async (executor, tableName, idCol, rows, keyCol, nameCol, descCol) => {
  for (const row of rows) {
    const uniqueId = row[idCol];
    const [existing] = await executor.query(
      `SELECT ${idCol} FROM ${tableName} WHERE ${idCol} = ? OR ${keyCol} = ? LIMIT 1`,
      [uniqueId, row[keyCol]],
    );
    if (existing?.length) continue;
    await executor.query(
      `INSERT INTO ${tableName} (${idCol}, ${keyCol}, ${nameCol}, ${descCol}, isActive, createdAt)
       VALUES (?, ?, ?, ?, 1, ?)`,
      [uniqueId, row[keyCol], row[nameCol], row.description || null, currentDate()],
    );
  }
};

const ensureCompanyFinanceLookups = async (executor = db()) => {
  await ensureSeededLookups(
    executor,
    "CompanyExpenseType",
    "companyExpenseTypeUniqueId",
    companyExpenseTypeList,
    "expenseTypeKey",
    "expenseTypeName",
    "description",
  );
  await ensureSeededLookups(
    executor,
    "CompanyIncomeType",
    "companyIncomeTypeUniqueId",
    companyIncomeTypeList,
    "incomeTypeKey",
    "incomeTypeName",
    "description",
  );
  // Keep seeded descriptions in sync (commission types no longer carry fixed
  // percentages in their text).
  for (const row of companyIncomeTypeList) {
    await executor.query(
      `UPDATE CompanyIncomeType SET description = ?
        WHERE incomeTypeKey = ? AND (description IS NULL OR description <> ?)`,
      [row.description || null, row.incomeTypeKey, row.description || null],
    );
  }
};

const listExpenseTypes = async () => {
  await ensureCompanyFinanceLookups().catch(() => null);
  const [rows] = await db().query(
    `SELECT companyExpenseTypeUniqueId, expenseTypeKey, expenseTypeName, description, isActive
       FROM CompanyExpenseType WHERE deletedAt IS NULL ORDER BY companyExpenseTypeId ASC`,
  );
  return { message: "success", data: rows };
};

const listIncomeTypes = async () => {
  await ensureCompanyFinanceLookups().catch(() => null);
  const [rows] = await db().query(
    `SELECT companyIncomeTypeUniqueId, incomeTypeKey, incomeTypeName, description, isActive
       FROM CompanyIncomeType WHERE deletedAt IS NULL ORDER BY companyIncomeTypeId ASC`,
  );
  return { message: "success", data: rows };
};

const resolveExpenseType = async (expenseTypeInput) => {
  await ensureCompanyFinanceLookups().catch(() => null);
  const [rows] = await db().query(
    `SELECT * FROM CompanyExpenseType
      WHERE deletedAt IS NULL AND isActive = 1
        AND (companyExpenseTypeUniqueId = ? OR expenseTypeKey = ?)
      LIMIT 1`,
    [expenseTypeInput, expenseTypeInput],
  );
  if (!rows?.length) {
    throw new AppError("Valid companyExpenseType is required", AppError.BAD_REQUEST);
  }
  return rows[0];
};

const resolveIncomeType = async (incomeTypeInput) => {
  await ensureCompanyFinanceLookups().catch(() => null);
  const [rows] = await db().query(
    `SELECT * FROM CompanyIncomeType
      WHERE deletedAt IS NULL AND isActive = 1
        AND (companyIncomeTypeUniqueId = ? OR incomeTypeKey = ?)
      LIMIT 1`,
    [incomeTypeInput, incomeTypeInput],
  );
  if (!rows?.length) {
    throw new AppError("Valid companyIncomeType is required", AppError.BAD_REQUEST);
  }
  return rows[0];
};

const resolveFinanceAccountUniqueId = async (
  companyUniqueId,
  requested,
  requestedAccountNumber = null,
) => {
  if (requested) {
    const [rows] = await db().query(
      `SELECT accountUniqueId FROM CompanyFinanceAccount
        WHERE accountUniqueId = ? AND companyUniqueId = ? AND isActive = 1 LIMIT 1`,
      [requested, companyUniqueId],
    );
    if (!rows?.length) {
      throw new AppError("Finance account not found", AppError.NOT_FOUND);
    }
    return requested;
  }
  if (requestedAccountNumber) {
    const normalized = String(requestedAccountNumber).trim();
    const [rows] = await db().query(
      `SELECT accountUniqueId FROM CompanyFinanceAccount
        WHERE companyUniqueId = ? AND accountNumber = ? AND isActive = 1 LIMIT 1`,
      [companyUniqueId, normalized],
    );
    if (!rows?.length) {
      throw new AppError("Finance account not found", AppError.NOT_FOUND);
    }
    return rows[0].accountUniqueId;
  }
  // No default account is created automatically. Use an existing active
  // account when available; otherwise leave postings unlinked.
  const [rows] = await db().query(
    `SELECT accountUniqueId FROM CompanyFinanceAccount
      WHERE companyUniqueId = ? AND isActive = 1
      ORDER BY companyFinanceAccountId ASC LIMIT 1`,
    [companyUniqueId],
  );
  return rows?.[0]?.accountUniqueId || null;
};

const createExpense = async (body, user) => {
  const companyUniqueId = await resolveCompanyUniqueIdForUser(user, body.companyUniqueId, {
    requireManager: true,
  });
  const expenseDate = body.expenseDate ? new Date(body.expenseDate) : new Date();
  await assertPeriodOpen(companyUniqueId, expenseDate, "Expense");
  const expenseType = await resolveExpenseType(
    body.companyExpenseTypeUniqueId || body.expenseTypeKey || body.expenseType,
  );
  const accountUniqueId = await resolveFinanceAccountUniqueId(
    companyUniqueId,
    body.accountUniqueId,
    body.accountNumber,
  );
  // A journey expense must point to a journey that has income for this
  // company. Driver and vehicle are filled from that income row.
  let journeyIncome = null;
  if (body.journeyUniqueId) {
    const [incomeRows] = await db().query(
      `SELECT driverUserUniqueId, vehicleUniqueId, settlementStatus
         FROM CompanyIncome
        WHERE companyUniqueId = ? AND journeyUniqueId = ? AND deletedAt IS NULL
        ORDER BY companyIncomeId DESC
        LIMIT 1`,
      [companyUniqueId, body.journeyUniqueId],
    );
    journeyIncome = incomeRows?.[0] || null;
    if (!journeyIncome) {
      throw new AppError(
        "Journey income not found for this company",
        AppError.BAD_REQUEST,
      );
    }
    if (journeyIncome.settlementStatus === "REVERSED") {
      throw new AppError(
        "Cannot add expense to a reversed journey income",
        AppError.BAD_REQUEST,
      );
    }
  }
  const record = {
    companyExpenseUniqueId: uuidv4(),
    companyUniqueId,
    companyExpenseTypeUniqueId: expenseType.companyExpenseTypeUniqueId,
    amount: Number(body.amount),
    currency: (body.currency || "ETB").toUpperCase(),
    expenseDate,
    attachmentUrl: body.attachmentUrl || null,
    accountUniqueId,
    vehicleUniqueId:
      body.vehicleUniqueId || journeyIncome?.vehicleUniqueId || null,
    driverUserUniqueId:
      body.driverUserUniqueId || journeyIncome?.driverUserUniqueId || null,
    journeyUniqueId: body.journeyUniqueId || null,
    reference: body.reference || null,
    note: body.note || null,
    recordedByUserUniqueId: user?.userUniqueId || null,
    createdAt: currentDate(),
  };
  await insertData({ tableName: "CompanyExpense", colAndVal: record });
  // Actual cash out → deduct from the dedicated daily job balance.
  await applyCompanyBalancePosting({
    companyUniqueId,
    sourceType: "EXPENSE",
    sourceUniqueId: record.companyExpenseUniqueId,
    amount: -roundMoney(record.amount),
    eventDate: record.expenseDate,
    description: `Expense: ${expenseType.expenseTypeKey}`,
    accountUniqueId,
  });
  await logFinanceAudit({
    companyUniqueId,
    action: "EXPENSE_CREATED",
    entityType: "EXPENSE",
    entityUniqueId: record.companyExpenseUniqueId,
    actorUserUniqueId: user?.userUniqueId,
    newValues: { amount: record.amount, expenseDate: record.expenseDate, expenseTypeKey: expenseType.expenseTypeKey },
  });
  const [accountRows] = await db().query(
    `SELECT accountName, accountNumber FROM CompanyFinanceAccount WHERE accountUniqueId = ? LIMIT 1`,
    [accountUniqueId],
  );
  const account = accountRows?.[0] || {};
  return {
    message: "Company expense recorded",
    data: {
      ...record,
      expenseTypeKey: expenseType.expenseTypeKey,
      accountName: account.accountName || null,
      accountNumber: account.accountNumber || null,
    },
  };
};

const listExpenses = async (filters, user) => {
  const companyUniqueId = await resolveCompanyUniqueIdForUser(user, filters.companyUniqueId);
  const conditions = ["e.companyUniqueId = ?", "e.deletedAt IS NULL"];
  const params = [companyUniqueId];
  if (filters.companyExpenseTypeUniqueId) {
    conditions.push(
      "(e.companyExpenseTypeUniqueId = ? OR t.expenseTypeKey = ?)",
    );
    params.push(filters.companyExpenseTypeUniqueId, filters.companyExpenseTypeUniqueId);
  }
  if (filters.journeyUniqueId) {
    conditions.push("e.journeyUniqueId = ?");
    params.push(filters.journeyUniqueId);
  }
  if (filters.driverUserUniqueId) {
    conditions.push("e.driverUserUniqueId = ?");
    params.push(filters.driverUserUniqueId);
  }
  if (filters.vehicleUniqueId) {
    conditions.push("e.vehicleUniqueId = ?");
    params.push(filters.vehicleUniqueId);
  }
  if (filters.fromDate) {
    conditions.push("e.expenseDate >= ?");
    params.push(new Date(filters.fromDate));
  }
  if (filters.toDate) {
    conditions.push("e.expenseDate <= ?");
    params.push(new Date(filters.toDate));
  }
  const page = Math.max(1, Number(filters.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(filters.limit) || 20));
  const offset = (page - 1) * limit;
  const where = `WHERE ${conditions.join(" AND ")}`;
  const [countRows] = await db().query(
    `SELECT COUNT(*) AS total
       FROM CompanyExpense e
       JOIN CompanyExpenseType t ON t.companyExpenseTypeUniqueId = e.companyExpenseTypeUniqueId
       ${where}`,
    params,
  );
  const [rows] = await db().query(
    `SELECT e.*, t.expenseTypeKey, t.expenseTypeName,
            COALESCE(NULLIF(u.fullName, ''), u.phoneNumber) AS driverName,
            u.phoneNumber AS driverPhone,
            v.licensePlate AS vehiclePlate,
            sr.shipperRequestId, srb.batchId,
            a.accountName AS accountName,
            a.accountNumber AS accountNumber
       FROM CompanyExpense e
       JOIN CompanyExpenseType t ON t.companyExpenseTypeUniqueId = e.companyExpenseTypeUniqueId
       LEFT JOIN Users u ON u.userUniqueId = e.driverUserUniqueId
       LEFT JOIN Vehicle v ON v.vehicleUniqueId = e.vehicleUniqueId
       LEFT JOIN CompanyFinanceAccount a ON a.accountUniqueId = e.accountUniqueId
       LEFT JOIN Journey j ON j.journeyUniqueId = e.journeyUniqueId
       LEFT JOIN JourneyDecisions jd ON jd.journeyDecisionUniqueId = j.journeyDecisionUniqueId
       LEFT JOIN ShipperRequest sr ON sr.shipperRequestId = jd.shipperRequestId
       LEFT JOIN ShipperRequestBatch srb ON srb.batchUniqueId = sr.shipperRequestBatchUniqueId
       ${where}
       ORDER BY e.expenseDate DESC, e.companyExpenseId DESC
       LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );
  return {
    message: "success",
    data: rows,
    pagination: { page, limit, total: Number(countRows?.[0]?.total || 0) },
  };
};

const createManualIncome = async (body, user) => {
  const companyUniqueId = await resolveCompanyUniqueIdForUser(user, body.companyUniqueId, {
    requireManager: true,
    allowCashier: true,
  });
  const incomeDate = body.incomeDate ? new Date(body.incomeDate) : new Date();
  await assertPeriodOpen(companyUniqueId, incomeDate, "Income");
  const accountUniqueId = await resolveFinanceAccountUniqueId(
    companyUniqueId,
    body.accountUniqueId,
    body.accountNumber,
  );
  const incomeType = await resolveIncomeType(
    body.companyIncomeTypeUniqueId || body.incomeTypeKey || body.incomeType,
  );
  const grossAmount = roundMoney(body.grossAmount ?? body.amount);
  const commissionRate =
    body.commissionRatePercent === undefined || body.commissionRatePercent === null
      ? null
      : Number(body.commissionRatePercent);
  // Commission rate is the single source of truth for the split. Shares are
  // derived from it when a rate is given; otherwise keep the old defaults.
  const companyIncomeAmount =
    commissionRate === null
      ? roundMoney(body.companyIncomeAmount ?? grossAmount)
      : roundMoney((grossAmount * commissionRate) / 100);
  const supporterPayoutAmount =
    commissionRate === null
      ? body.supporterPayoutAmount === undefined || body.supporterPayoutAmount === null
        ? null
        : roundMoney(body.supporterPayoutAmount)
      : roundMoney(grossAmount - companyIncomeAmount);
  const record = {
    companyIncomeUniqueId: uuidv4(),
    companyUniqueId,
    companyIncomeTypeUniqueId: incomeType.companyIncomeTypeUniqueId,
    sourceType: "MANUAL",
    journeyUniqueId: body.journeyUniqueId || null,
    journeyDecisionUniqueId: body.journeyDecisionUniqueId || null,
    assignmentUniqueId: body.assignmentUniqueId || null,
    vehicleUniqueId: body.vehicleUniqueId || null,
    driverUserUniqueId: body.driverUserUniqueId || null,
    grossAmount,
    companyIncomeAmount,
    supporterPayoutAmount,
    commissionRatePercent: commissionRate,
    vehicleRelation: body.vehicleRelation || "UNKNOWN",
    jobSource: body.jobSource || "MANUAL",
    // Manual income normally records money actually received; ACCRUED can be
    // requested explicitly when booking before collection.
    settlementStatus: body.settlementStatus || "SETTLED",
    paymentUniqueId: body.paymentUniqueId || null,
    settledAt:
      (body.settlementStatus || "SETTLED") === "SETTLED"
        ? body.settledAt
          ? new Date(body.settledAt)
          : new Date()
        : null,
    settlementReference: body.settlementReference || null,
    currency: (body.currency || "ETB").toUpperCase(),
    incomeDate: body.incomeDate ? new Date(body.incomeDate) : new Date(),
    reference: body.reference || null,
    idempotencyKey: body.idempotencyKey || null,
    note: body.note || null,
    accountUniqueId,
    recordedByUserUniqueId: user?.userUniqueId || null,
    createdAt: currentDate(),
  };
  try {
    await insertData({ tableName: "CompanyIncome", colAndVal: record });
  } catch (error) {
    if (error?.code === "ER_DUP_ENTRY" && record.idempotencyKey) {
      const [rows] = await db().query(
        `SELECT * FROM CompanyIncome WHERE idempotencyKey = ? LIMIT 1`,
        [record.idempotencyKey],
      );
      return { message: "Company income already recorded", data: rows?.[0] || null };
    }
    throw error;
  }
  // Manual income defaults to SETTLED (money actually received). Only settled
  // income affects the daily job balance; ACCRUED rows wait for payment.
  if (record.settlementStatus === "SETTLED") {
    await applyCompanyBalancePosting({
      companyUniqueId,
      sourceType: "INCOME",
      sourceUniqueId: record.companyIncomeUniqueId,
      amount: roundMoney(record.companyIncomeAmount),
      eventDate: record.settledAt || record.incomeDate,
      description: `Income: ${incomeType.incomeTypeKey}`,
      accountUniqueId,
    });
  }

  // Every manual income gets one linked receipt, keyed by the income UUID.
  // This runs in the same transaction; a receipt failure rolls back the income.
  const receiptService = require("../Receipts/receipt.service");
  const receiptResult = await receiptService.generateReceipt(
    {
      jobSource: "MANUAL_INCOME",
      companyIncomeUniqueId: record.companyIncomeUniqueId,
      receiptNumber: body.receiptNumber,
      vatRate: body.vatRate,
      customerTin: body.customerTin || undefined,
      customerName: body.customerName || undefined,
    },
    user,
  );
  await logFinanceAudit({
    companyUniqueId,
    action: "INCOME_CREATED",
    entityType: "INCOME",
    entityUniqueId: record.companyIncomeUniqueId,
    actorUserUniqueId: user?.userUniqueId,
    newValues: {
      grossAmount,
      companyIncomeAmount,
      supporterPayoutAmount,
      settlementStatus: record.settlementStatus,
    },
  });
  const receipt = receiptResult?.data || {};
  const [accountRows] = await db().query(
    `SELECT accountName, accountNumber FROM CompanyFinanceAccount WHERE accountUniqueId = ? LIMIT 1`,
    [accountUniqueId],
  );
  const account = accountRows?.[0] || {};
  return {
    message: "Company income recorded",
    data: {
      ...record,
      incomeTypeKey: incomeType.incomeTypeKey,
      accountName: account.accountName || null,
      accountNumber: account.accountNumber || null,
      jobReciteUniqueId: receipt.jobReciteUniqueId || null,
      receiptNumber: receipt.receiptNumber || null,
      receiptStatus: receipt.receiptStatus || null,
    },
  };
};

const getExpenseRow = async (companyExpenseUniqueId) => {
  const [rows] = await db().query(
    `SELECT * FROM CompanyExpense WHERE companyExpenseUniqueId = ? AND deletedAt IS NULL LIMIT 1`,
    [companyExpenseUniqueId],
  );
  return rows?.[0] || null;
};

const getExpenseBalancePosting = async (companyExpenseUniqueId) => {
  const [rows] = await db().query(
    `SELECT * FROM CompanyBalancePosting
      WHERE sourceType = 'EXPENSE' AND sourceUniqueId = ? LIMIT 1`,
    [companyExpenseUniqueId],
  );
  return rows?.[0] || null;
};

const nextExpenseAdjustmentSeq = async (companyExpenseUniqueId) => {
  const [rows] = await db().query(
    `SELECT COUNT(*) AS total FROM CompanyBalancePosting
      WHERE (sourceType = 'EXPENSE' OR sourceType = 'REVERSAL')
        AND (sourceUniqueId LIKE ? OR sourceUniqueId = ?)`,
    [`${companyExpenseUniqueId}:adjust:%`, `${companyExpenseUniqueId}:reversal`],
  );
  return Number(rows?.[0]?.total || 0) + 1;
};

const updateExpense = async (companyExpenseUniqueId, body, user) => {
  const row = await getExpenseRow(companyExpenseUniqueId);
  if (!row) throw new AppError("Company expense not found", AppError.NOT_FOUND);
  await assertCompanyAccessForUser(user, row.companyUniqueId, {
    requireManager: true,
  });

  const typeInput =
    body.companyExpenseTypeUniqueId || body.expenseTypeKey || body.expenseType;
  const expenseType = typeInput ? await resolveExpenseType(typeInput) : null;
  const newTypeId = expenseType
    ? expenseType.companyExpenseTypeUniqueId
    : row.companyExpenseTypeUniqueId;
  const newAmount =
    body.amount !== undefined ? roundMoney(body.amount) : roundMoney(row.amount);
  let newAccountUniqueId;
  if (body.accountUniqueId !== undefined || body.accountNumber !== undefined) {
    newAccountUniqueId = await resolveFinanceAccountUniqueId(
      row.companyUniqueId,
      body.accountUniqueId,
      body.accountNumber,
    );
  } else {
    newAccountUniqueId =
      row.accountUniqueId ||
      (await resolveFinanceAccountUniqueId(row.companyUniqueId, null));
  }
  const newCurrency = body.currency ? body.currency.toUpperCase() : row.currency;
  const newExpenseDate = body.expenseDate
    ? new Date(body.expenseDate)
    : new Date(row.expenseDate);
  await assertPeriodOpen(row.companyUniqueId, row.expenseDate, "Expense");
  if (toEatDate(newExpenseDate) !== toEatDate(row.expenseDate)) {
    await assertPeriodOpen(row.companyUniqueId, newExpenseDate, "Expense");
  }

  await db().query(
    `UPDATE CompanyExpense
        SET companyExpenseTypeUniqueId = ?,
            amount = ?,
            currency = ?,
            expenseDate = ?,
            vehicleUniqueId = ?,
            driverUserUniqueId = ?,
            journeyUniqueId = ?,
            reference = ?,
            attachmentUrl = ?,
            accountUniqueId = ?,
            note = ?,
            updatedAt = ?
      WHERE companyExpenseUniqueId = ? AND deletedAt IS NULL`,
    [
      newTypeId,
      newAmount,
      newCurrency,
      newExpenseDate,
      body.vehicleUniqueId !== undefined
        ? body.vehicleUniqueId || null
        : row.vehicleUniqueId,
      body.driverUserUniqueId !== undefined
        ? body.driverUserUniqueId || null
        : row.driverUserUniqueId,
      body.journeyUniqueId !== undefined
        ? body.journeyUniqueId || null
        : row.journeyUniqueId,
      body.reference !== undefined ? body.reference || null : row.reference,
      body.attachmentUrl !== undefined
        ? body.attachmentUrl || null
        : row.attachmentUrl || null,
      newAccountUniqueId,
      body.note !== undefined ? body.note || null : row.note,
      currentDate(),
      companyExpenseUniqueId,
    ],
  );

  // Correction posting: reverse the old expense posting, then post the new
  // amount on the new date. The ledger stays append-only for audit.
  const original = await getExpenseBalancePosting(companyExpenseUniqueId);
  if (original) {
    const originalAmount = roundMoney(-Number(original.amount));
    const originalDate = toEatDate(original.balanceDate || original.sourceDate);
    const amountChanged = originalAmount !== newAmount;
    const dateChanged = originalDate !== toEatDate(newExpenseDate);
    if (amountChanged || dateChanged) {
      const seq = await nextExpenseAdjustmentSeq(companyExpenseUniqueId);
      const label = expenseType ? expenseType.expenseTypeKey : "expense";
      await applyCompanyBalancePosting({
        companyUniqueId: row.companyUniqueId,
        sourceType: "REVERSAL",
        sourceUniqueId: `${companyExpenseUniqueId}:adjust:${seq}:reversal`,
        amount: originalAmount,
        eventDate: original.balanceDate || original.sourceDate,
        description: `Expense adjustment reversal: ${label}`,
        accountUniqueId: original.accountUniqueId || null,
      });
      await applyCompanyBalancePosting({
        companyUniqueId: row.companyUniqueId,
        sourceType: "EXPENSE",
        sourceUniqueId: `${companyExpenseUniqueId}:adjust:${seq}:new`,
        amount: -newAmount,
        eventDate: newExpenseDate,
        description: `Expense adjustment: ${label}`,
        accountUniqueId: newAccountUniqueId,
      });
    }
  }

  const [updatedRows] = await db().query(
    `SELECT e.*, t.expenseTypeKey, t.expenseTypeName,
            a.accountName AS accountName, a.accountNumber AS accountNumber
       FROM CompanyExpense e
       JOIN CompanyExpenseType t ON t.companyExpenseTypeUniqueId = e.companyExpenseTypeUniqueId
       LEFT JOIN CompanyFinanceAccount a ON a.accountUniqueId = e.accountUniqueId
      WHERE e.companyExpenseUniqueId = ? LIMIT 1`,
    [companyExpenseUniqueId],
  );
  await logFinanceAudit({
    companyUniqueId: row.companyUniqueId,
    action: "EXPENSE_UPDATED",
    entityType: "EXPENSE",
    entityUniqueId: companyExpenseUniqueId,
    actorUserUniqueId: user?.userUniqueId,
    oldValues: { amount: row.amount, expenseDate: row.expenseDate },
    newValues: { amount: newAmount, expenseDate: newExpenseDate },
  });
  return {
    message: "Company expense updated",
    data: updatedRows?.[0] || null,
  };
};

const deleteExpense = async (companyExpenseUniqueId, user) => {
  const row = await getExpenseRow(companyExpenseUniqueId);
  if (!row) throw new AppError("Company expense not found", AppError.NOT_FOUND);
  await assertCompanyAccessForUser(user, row.companyUniqueId, {
    requireManager: true,
  });
  await assertPeriodOpen(row.companyUniqueId, row.expenseDate, "Expense");

  const original = await getExpenseBalancePosting(companyExpenseUniqueId);
  const now = currentDate();
  await db().query(
    `UPDATE CompanyExpense
        SET deletedAt = ?, deletedBy = ?, updatedAt = ?
      WHERE companyExpenseUniqueId = ? AND deletedAt IS NULL`,
    [now, user?.userUniqueId || null, now, companyExpenseUniqueId],
  );
  // Reverse the expense cash movement in the daily job balance.
  if (original) {
    await applyCompanyBalancePosting({
      companyUniqueId: row.companyUniqueId,
      sourceType: "REVERSAL",
      sourceUniqueId: `${companyExpenseUniqueId}:reversal`,
      amount: -roundMoney(Number(original.amount)),
      eventDate: now,
      description: "Expense deleted",
      accountUniqueId: original.accountUniqueId || null,
    });
  }
  await logFinanceAudit({
    companyUniqueId: row.companyUniqueId,
    action: "EXPENSE_DELETED",
    entityType: "EXPENSE",
    entityUniqueId: companyExpenseUniqueId,
    actorUserUniqueId: user?.userUniqueId,
    oldValues: { amount: row.amount, expenseDate: row.expenseDate },
  });
  return {
    message: "Company expense deleted",
    data: { companyExpenseUniqueId },
  };
};

const listIncomes = async (filters, user) => {
  const companyUniqueId = await resolveCompanyUniqueIdForUser(user, filters.companyUniqueId);
  const conditions = ["i.companyUniqueId = ?", "i.deletedAt IS NULL"];
  const params = [companyUniqueId];
  if (filters.companyIncomeTypeUniqueId) {
    conditions.push(
      "(i.companyIncomeTypeUniqueId = ? OR t.incomeTypeKey = ?)",
    );
    params.push(filters.companyIncomeTypeUniqueId, filters.companyIncomeTypeUniqueId);
  }
  if (filters.sourceType) {
    conditions.push("i.sourceType = ?");
    params.push(filters.sourceType);
  }
  if (filters.settlementStatus) {
    conditions.push("i.settlementStatus = ?");
    params.push(filters.settlementStatus);
  }
  if (filters.paymentUniqueId) {
    conditions.push("i.paymentUniqueId = ?");
    params.push(filters.paymentUniqueId);
  }
  if (filters.fromDate) {
    conditions.push("i.incomeDate >= ?");
    params.push(new Date(filters.fromDate));
  }
  if (filters.toDate) {
    conditions.push("i.incomeDate <= ?");
    params.push(new Date(filters.toDate));
  }
  const page = Math.max(1, Number(filters.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(filters.limit) || 20));
  const offset = (page - 1) * limit;
  const where = `WHERE ${conditions.join(" AND ")}`;
  const [countRows] = await db().query(
    `SELECT COUNT(*) AS total
       FROM CompanyIncome i
       JOIN CompanyIncomeType t ON t.companyIncomeTypeUniqueId = i.companyIncomeTypeUniqueId
       ${where}`,
    params,
  );
  const [rows] = await db().query(
    `SELECT i.*, t.incomeTypeKey, t.incomeTypeName,
            COALESCE(NULLIF(u.fullName, ''), u.phoneNumber) AS driverName,
            u.phoneNumber AS driverPhone,
            v.licensePlate AS vehiclePlate,
            vt.vehicleTypeName AS vehicleTypeName,
            sr.shipperRequestId, srb.batchId,
            a.accountName AS accountName,
            a.accountNumber AS accountNumber,
            jr.jobReciteUniqueId, jr.receiptNumber, jr.receiptStatus,
            (SELECT COALESCE(SUM(c.amount), 0)
               FROM CompanyIncomeCollection c
              WHERE c.companyIncomeUniqueId = i.companyIncomeUniqueId) AS collectedAmount,
            (CASE WHEN i.settlementStatus = 'SETTLED' THEN 0
                  ELSE GREATEST(i.companyIncomeAmount -
                    (SELECT COALESCE(SUM(c.amount), 0)
                       FROM CompanyIncomeCollection c
                      WHERE c.companyIncomeUniqueId = i.companyIncomeUniqueId), 0)
             END) AS remainingAmount,
            (SELECT COALESCE(SUM(ce.amount), 0)
               FROM CompanyExpense ce
              WHERE ce.companyUniqueId = i.companyUniqueId
                AND ce.journeyUniqueId = i.journeyUniqueId
                AND ce.deletedAt IS NULL) AS expenseTotal,
            (SELECT COUNT(*)
               FROM CompanyExpense ce
              WHERE ce.companyUniqueId = i.companyUniqueId
                AND ce.journeyUniqueId = i.journeyUniqueId
                AND ce.deletedAt IS NULL) AS expenseCount,
            (i.companyIncomeAmount -
              (SELECT COALESCE(SUM(ce.amount), 0)
                 FROM CompanyExpense ce
                WHERE ce.companyUniqueId = i.companyUniqueId
                  AND ce.journeyUniqueId = i.journeyUniqueId
                  AND ce.deletedAt IS NULL)) AS netAmount
       FROM CompanyIncome i
       JOIN CompanyIncomeType t ON t.companyIncomeTypeUniqueId = i.companyIncomeTypeUniqueId
       LEFT JOIN Users u ON u.userUniqueId = i.driverUserUniqueId
       LEFT JOIN Vehicle v ON v.vehicleUniqueId = i.vehicleUniqueId
       LEFT JOIN VehicleTypes vt ON vt.vehicleTypeUniqueId = v.vehicleTypeUniqueId
       LEFT JOIN Journey j ON j.journeyUniqueId = i.journeyUniqueId
       LEFT JOIN JourneyDecisions jd ON jd.journeyDecisionUniqueId = j.journeyDecisionUniqueId
       LEFT JOIN ShipperRequest sr ON sr.shipperRequestId = jd.shipperRequestId
       LEFT JOIN ShipperRequestBatch srb ON srb.batchUniqueId = sr.shipperRequestBatchUniqueId
       LEFT JOIN CompanyFinanceAccount a ON a.accountUniqueId = i.accountUniqueId
       LEFT JOIN JobRecite jr
         ON jr.companyIncomeUniqueId = i.companyIncomeUniqueId
        AND jr.transactionType = 'JOB_COMPLETION'
       ${where}
       ORDER BY i.incomeDate DESC, i.companyIncomeId DESC
       LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );
  return {
    message: "success",
    data: rows,
    pagination: { page, limit, total: Number(countRows?.[0]?.total || 0) },
  };
};

const getJourneySettlementContext = async (journeyUniqueId) => {
  const [rows] = await db().query(
    `SELECT
        j.journeyUniqueId, j.journeyDecisionUniqueId, j.journeyStatusId,
        j.journeyCompletedAt, j.fare,
        jd.driverRequestId, jd.shipperRequestId, jd.shippingCostByDriver,
        dr.userUniqueId AS driverUserUniqueId,
        sr.shippingCost AS shipperShippingCost, sr.shipperRequestUniqueId,
        cbva.assignmentUniqueId, cbva.vehicleUniqueId AS assignedVehicleUniqueId,
        cbr.companyUniqueId AS assignedCompanyUniqueId
       FROM Journey j
       JOIN JourneyDecisions jd ON jd.journeyDecisionUniqueId = j.journeyDecisionUniqueId
       JOIN DriverRequest dr ON dr.driverRequestId = jd.driverRequestId
       JOIN ShipperRequest sr ON sr.shipperRequestId = jd.shipperRequestId
       LEFT JOIN CompanyBidVehicleAssignment cbva
         ON cbva.journeyDecisionUniqueId = jd.journeyDecisionUniqueId
        AND cbva.assignmentDeletedAt IS NULL
       LEFT JOIN CompanyBidRequest cbr
         ON cbr.companyBidRequestUniqueId = cbva.companyBidRequestUniqueId
      WHERE j.journeyUniqueId = ?
      LIMIT 1`,
    [journeyUniqueId],
  );
  return rows?.[0] || null;
};

const getActiveDriverVehicle = async (driverUserUniqueId) => {
  const [rows] = await db().query(
    `SELECT vehicleUniqueId FROM VehicleDriver
      WHERE driverUserUniqueId = ? AND driverLinkStatus = 'active'
        AND vehicleDriverDeletedAt IS NULL
        AND (assignmentEndDate IS NULL OR assignmentEndDate >= NOW())
      ORDER BY assignmentStartDate DESC, vehicleDriverId DESC
      LIMIT 1`,
    [driverUserUniqueId],
  );
  return rows?.[0]?.vehicleUniqueId || null;
};

const getActiveOwnership = async (vehicleUniqueId) => {
  const [rows] = await db().query(
    `SELECT ownerUniqueId, roleId FROM VehicleOwnership
      WHERE vehicleUniqueId = ? AND ownershipEndDate IS NULL
        AND vehicleOwnershipDeletedAt IS NULL
      ORDER BY ownershipStartDate DESC, ownershipId DESC
      LIMIT 1`,
    [vehicleUniqueId],
  );
  return rows?.[0] || null;
};

const getActiveFleetCompany = async (vehicleUniqueId) => {
  const [rows] = await db().query(
    `SELECT companyUniqueId FROM CompanyVehicle
      WHERE vehicleUniqueId = ? AND approvalStatus = 'approved'
        AND fleetAvailabilityStatus = 'active'
        AND companyVehicleDeletedAt IS NULL
      ORDER BY assignmentStartDate DESC, companyVehicleId DESC
      LIMIT 1`,
    [vehicleUniqueId],
  );
  return rows?.[0]?.companyUniqueId || null;
};

/**
 * Company share (%) for a supporter job at a point in time. Looks at the
 * company's companyIncomeCommission rules and returns the latest rule whose
 * effective window covers `at`. Returns null when no rule matches.
 */
const resolveCommissionRatePercent = async ({ companyUniqueId, jobSource, at }) => {
  if (!companyUniqueId || !jobSource) return null;
  const atDate = at || currentDate();
  try {
    const [rows] = await db().query(
      `SELECT commissionRatePercent
         FROM companyIncomeCommission
        WHERE companyUniqueId = ? AND jobSource = ?
          AND isActive = 1 AND deletedAt IS NULL
          AND effectiveFrom <= ?
          AND (effectiveTo IS NULL OR effectiveTo > ?)
        ORDER BY effectiveFrom DESC, companyIncomeCommissionId DESC
        LIMIT 1`,
      [companyUniqueId, jobSource, atDate, atDate],
    );
    if (!rows?.length) return null;
    const rate = Number(rows[0].commissionRatePercent);
    return Number.isFinite(rate) ? rate : null;
  } catch (error) {
    logger.warn("Commission rate lookup failed; company share is 0%", {
      companyUniqueId,
      jobSource,
      error: error?.message,
    });
    return null;
  }
};

const computeCompanyIncome = async ({
  grossAmount,
  companyUniqueId,
  ownership,
  fleetCompanyUniqueId,
  assignmentCompanyUniqueId,
  at,
  commissionRatePercent,
}) => {
  const isOwn =
    ownership &&
    Number(ownership.roleId) === Number(usersRoles.companyRoleId) &&
    ownership.ownerUniqueId === companyUniqueId;
  const companyAssigned = assignmentCompanyUniqueId === companyUniqueId;
  const jobSource = companyAssigned ? "COMPANY_ASSIGNED" : "SUPPORTER_DIRECT";
  if (isOwn) {
    // Company-owned vehicles always stay fixed at 100%. A different rate in
    // the request is rejected, so the receipt never shows a rate the income
    // does not use.
    const ownOverride =
      commissionRatePercent === undefined || commissionRatePercent === null
        ? null
        : Number(commissionRatePercent);
    if (ownOverride !== null && ownOverride !== 100) {
      throw new AppError(
        "This vehicle belongs to the company. The commission rate is fixed at 100%.",
        AppError.BAD_REQUEST,
      );
    }
    return {
      vehicleRelation: "OWN",
      jobSource,
      commissionRatePercent: 100,
      companyIncomeAmount: roundMoney(grossAmount),
      supporterPayoutAmount: roundMoney(0),
      incomeTypeKey: "TRANSPORT_OWN_VEHICLE",
    };
  }

  const isSupporterFleet = !!fleetCompanyUniqueId && fleetCompanyUniqueId === companyUniqueId;
  if (!isSupporterFleet) {
    return null; // not this company's fleet income
  }

  // A rate chosen at receipt issue time overrides the configured rule.
  const override =
    commissionRatePercent === undefined || commissionRatePercent === null
      ? null
      : Number(commissionRatePercent);
  if (
    override !== null &&
    (!Number.isFinite(override) || override < 0 || override > 100)
  ) {
    throw new AppError(
      "Commission rate must be between 0 and 100",
      AppError.BAD_REQUEST,
    );
  }
  // With no override and no rule, the company share is 0% and the supporter
  // gets the full gross amount. There is no default rate.
  const configuredRate =
    override !== null
      ? override
      : await resolveCommissionRatePercent({
          companyUniqueId,
          jobSource,
          at,
        });
  const rate = configuredRate ?? 0;
  const companyIncomeAmount = roundMoney((grossAmount * rate) / 100);
  return {
    vehicleRelation: "SUPPORTER",
    jobSource,
    commissionRatePercent: rate,
    companyIncomeAmount,
    supporterPayoutAmount: roundMoney(grossAmount - companyIncomeAmount),
    incomeTypeKey: companyAssigned
      ? "SUPPORTER_COMMISSION_COMPANY_ASSIGNED"
      : "SUPPORTER_COMMISSION_DIRECT",
  };
};

/**
 * Record company income for a completed journey. `at` is the time used to pick
 * the company commission rate (the receipt issue time); incomeDate stays the
 * journey completion date.
 */
async function recordJourneyCompanyIncome(
  journeyUniqueId,
  { actorUserUniqueId, at, commissionRatePercent, accountUniqueId } = {},
) {
  if (!journeyUniqueId) return { message: "No journeyUniqueId", data: null };
  await ensureCompanyFinanceLookups().catch(() => null);

  const ctx = await getJourneySettlementContext(journeyUniqueId);
  if (!ctx) return { message: "Journey not found for settlement", data: null };

  const vehicleUniqueId =
    ctx.assignedVehicleUniqueId || (await getActiveDriverVehicle(ctx.driverUserUniqueId));
  if (!vehicleUniqueId) {
    logger.warn("Journey company income skipped: no vehicle", { journeyUniqueId });
    return { message: "No vehicle found for journey", data: null };
  }

  const ownership = await getActiveOwnership(vehicleUniqueId);
  const fleetCompanyUniqueId = ctx.assignedCompanyUniqueId || (await getActiveFleetCompany(vehicleUniqueId));
  const companyUniqueId = ctx.assignedCompanyUniqueId || fleetCompanyUniqueId || null;
  if (!companyUniqueId) {
    return { message: "No company context for journey income", data: null };
  }

  const grossAmount = roundMoney(
    ctx.shippingCostByDriver ?? ctx.shipperShippingCost ?? ctx.fare ?? 0,
  );
  const selectedAccountUniqueId = accountUniqueId
    ? await resolveFinanceAccountUniqueId(companyUniqueId, accountUniqueId)
    : null;
  const journeyAccountUniqueId =
    selectedAccountUniqueId ||
    (await resolveFinanceAccountUniqueId(companyUniqueId, null));
  if (!(grossAmount > 0)) {
    logger.warn("Journey company income skipped: no gross amount", { journeyUniqueId });
    return { message: "No gross amount for journey", data: null };
  }

  const computed = await computeCompanyIncome({
    grossAmount,
    companyUniqueId,
    ownership,
    fleetCompanyUniqueId,
    assignmentCompanyUniqueId: ctx.assignedCompanyUniqueId,
    at: at || ctx.journeyCompletedAt || new Date(),
    commissionRatePercent,
  });
  if (!computed) {
    return { message: "Journey is not company fleet income", data: null };
  }

  const incomeType = await resolveIncomeType(computed.incomeTypeKey);
  const idempotencyKey = `journey:${journeyUniqueId}:company:${companyUniqueId}:income`;
  const [existing] = await db().query(
    `SELECT * FROM CompanyIncome WHERE idempotencyKey = ? LIMIT 1`,
    [idempotencyKey],
  );
  if (existing?.length) {
    // A reversed row (voided receipt, then re-issued) accrues again with the
    // rate at the new issue time. Any other status stays as it is.
    if (existing[0].settlementStatus === "REVERSED") {
      await db().query(
        `UPDATE CompanyIncome
            SET settlementStatus = 'ACCRUED',
                companyIncomeTypeUniqueId = ?,
                grossAmount = ?, companyIncomeAmount = ?,
                supporterPayoutAmount = ?, commissionRatePercent = ?,
                vehicleRelation = ?, jobSource = ?,
                incomeDate = ?, note = ?, updatedAt = ?,
                accountUniqueId = COALESCE(?, accountUniqueId, ?),
                paymentUniqueId = NULL, settledAt = NULL, settlementReference = NULL
          WHERE companyIncomeUniqueId = ?`,
        [
          incomeType.companyIncomeTypeUniqueId,
          grossAmount,
          computed.companyIncomeAmount,
          computed.supporterPayoutAmount,
          computed.commissionRatePercent,
          computed.vehicleRelation,
          computed.jobSource,
          ctx.journeyCompletedAt || new Date(),
          `Re-accrued on receipt re-issue (${computed.vehicleRelation}, ${computed.jobSource})`,
          currentDate(),
          selectedAccountUniqueId,
          journeyAccountUniqueId,
          existing[0].companyIncomeUniqueId,
        ],
      );
      const [refreshed] = await db().query(
        `SELECT * FROM CompanyIncome WHERE companyIncomeUniqueId = ? LIMIT 1`,
        [existing[0].companyIncomeUniqueId],
      );
      logger.info("Company journey income re-accrued after receipt re-issue", {
        journeyUniqueId,
        companyUniqueId,
        commissionRatePercent: computed.commissionRatePercent,
        companyIncomeAmount: computed.companyIncomeAmount,
      });
      return { message: "Company income recorded", data: refreshed?.[0] || existing[0] };
    }
    return { message: "Company income already recorded", data: existing[0] };
  }

  const record = {
    companyIncomeUniqueId: uuidv4(),
    companyUniqueId,
    companyIncomeTypeUniqueId: incomeType.companyIncomeTypeUniqueId,
    sourceType: "JOURNEY_SETTLEMENT",
    journeyUniqueId: ctx.journeyUniqueId,
    journeyDecisionUniqueId: ctx.journeyDecisionUniqueId,
    assignmentUniqueId: ctx.assignmentUniqueId || null,
    vehicleUniqueId,
    driverUserUniqueId: ctx.driverUserUniqueId || null,
    grossAmount,
    companyIncomeAmount: computed.companyIncomeAmount,
    supporterPayoutAmount: computed.supporterPayoutAmount,
    commissionRatePercent: computed.commissionRatePercent,
    vehicleRelation: computed.vehicleRelation,
    jobSource: computed.jobSource,
    // Accrual at delivery completion — never booked as cash; settle later via
    // settleCompanyIncome() with the actual JourneyPayments.paymentUniqueId.
    settlementStatus: "ACCRUED",
    paymentUniqueId: null,
    settledAt: null,
    settlementReference: null,
    currency: "ETB",
    incomeDate: ctx.journeyCompletedAt || new Date(),
    reference: ctx.shipperRequestUniqueId || null,
    idempotencyKey,
    note: `Auto-settled from journey completion (${computed.vehicleRelation}, ${computed.jobSource})`,
    accountUniqueId: journeyAccountUniqueId,
    recordedByUserUniqueId: actorUserUniqueId || null,
    createdAt: currentDate(),
  };

  try {
    await insertData({ tableName: "CompanyIncome", colAndVal: record });
  } catch (error) {
    if (error?.code === "ER_DUP_ENTRY") {
      const [rows] = await db().query(
        `SELECT * FROM CompanyIncome WHERE idempotencyKey = ? LIMIT 1`,
        [idempotencyKey],
      );
      return { message: "Company income already recorded", data: rows?.[0] || null };
    }
    throw error;
  }

  logger.info("Company journey income recorded", {
    journeyUniqueId,
    companyUniqueId,
    vehicleRelation: computed.vehicleRelation,
    jobSource: computed.jobSource,
    commissionRatePercent: computed.commissionRatePercent,
    companyIncomeAmount: computed.companyIncomeAmount,
  });

  return { message: "Company income recorded", data: record };
}

/**
 * Current net job balance from the dedicated CompanyBalancePosting ledger.
 * Latest posting row carries the running closingBalance — one-row lookup,
 * never scans historical transactions.
 */
const getCompanyLedgerBalance = async (filters, user) => {
  const companyUniqueId = await resolveCompanyUniqueIdForUser(user, filters.companyUniqueId);
  return {
    message: "success",
    data: await getCurrentCompanyBalance(companyUniqueId),
  };
};

const getCompanyBalanceHistory = async (filters, user) => {
  const companyUniqueId = await resolveCompanyUniqueIdForUser(user, filters.companyUniqueId);
  return getPostingHistory(companyUniqueId, filters);
};

const getCompanyIncomeRow = async (companyIncomeUniqueId) => {
  const [rows] = await db().query(
    `SELECT * FROM CompanyIncome WHERE companyIncomeUniqueId = ? AND deletedAt IS NULL LIMIT 1`,
    [companyIncomeUniqueId],
  );
  return rows?.[0] || null;
};

/**
 * Transition an ACCRUED income row to SETTLED when payment is collected.
 * Links the existing JourneyPayments row instead of inserting a duplicate
 * CompanyIncome record. Idempotent when already SETTLED.
 */
const getIncomeCollectedAmount = async (companyIncomeUniqueId, executor = db()) => {
  const [rows] = await executor.query(
    `SELECT COALESCE(SUM(amount), 0) AS total
       FROM CompanyIncomeCollection WHERE companyIncomeUniqueId = ?`,
    [companyIncomeUniqueId],
  );
  return roundMoney(rows?.[0]?.total);
};

const settleCompanyIncome = async (companyIncomeUniqueId, body = {}, user) => {
  const row = await getCompanyIncomeRow(companyIncomeUniqueId);
  if (!row) throw new AppError("Company income not found", AppError.NOT_FOUND);
  await assertCompanyAccessForUser(user, row.companyUniqueId, {
    requireManager: true,
    allowCashier: true,
  });
  const settleAccountUniqueId = body.accountUniqueId
    ? await resolveFinanceAccountUniqueId(row.companyUniqueId, body.accountUniqueId)
    : row.accountUniqueId
      ? row.accountUniqueId
      : await resolveFinanceAccountUniqueId(row.companyUniqueId, null);

  if (row.settlementStatus === "SETTLED") {
    return { message: "Company income already settled", data: row };
  }
  if (row.settlementStatus === "REVERSED") {
    throw new AppError("Cannot settle a reversed company income", AppError.BAD_REQUEST);
  }

  const paymentUniqueId = body.paymentUniqueId || row.paymentUniqueId || null;
  const settledAt = body.settledAt ? new Date(body.settledAt) : new Date();
  await assertPeriodOpen(row.companyUniqueId, settledAt, "Income payment");
  const settlementReference =
    body.settlementReference === undefined
      ? row.settlementReference
      : body.settlementReference;
  const totalAmount = roundMoney(row.companyIncomeAmount);
  const alreadyCollected = await getIncomeCollectedAmount(companyIncomeUniqueId);
  const remaining = roundMoney(totalAmount - alreadyCollected);

  // Partial payment / collection: record an installment, keep ACCRUED until
  // the full company share is collected. A full amount marks it SETTLED.
  if (body.amount !== undefined && body.amount !== null) {
    const payAmount = roundMoney(body.amount);
    if (!Number.isFinite(payAmount) || payAmount <= 0) {
      throw new AppError("Payment amount must be greater than zero", AppError.BAD_REQUEST);
    }
    if (payAmount > remaining + 0.001) {
      throw new AppError(
        `Payment amount cannot exceed the remaining balance of ${remaining.toFixed(2)}`,
        AppError.BAD_REQUEST,
      );
    }
    const collectionUniqueId = uuidv4();
    const now = currentDate();
    await db().query(
      `INSERT INTO CompanyIncomeCollection
         (collectionUniqueId, companyIncomeUniqueId, companyUniqueId,
          amount, collectedAt, reference, recordedByUserUniqueId, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        collectionUniqueId,
        companyIncomeUniqueId,
        row.companyUniqueId,
        payAmount,
        settledAt,
        settlementReference || null,
        user?.userUniqueId || null,
        now,
      ],
    );
    const newCollected = roundMoney(alreadyCollected + payAmount);
    const fullyPaid = newCollected >= totalAmount - 0.001;
    if (fullyPaid) {
      await db().query(
        `UPDATE CompanyIncome
            SET settlementStatus = 'SETTLED',
                paymentUniqueId = ?,
                settledAt = ?,
                settlementReference = ?,
                accountUniqueId = COALESCE(?, accountUniqueId),
                updatedAt = ?
          WHERE companyIncomeUniqueId = ? AND settlementStatus = 'ACCRUED'`,
        [
          paymentUniqueId,
          settledAt,
          settlementReference || null,
          settleAccountUniqueId,
          now,
          companyIncomeUniqueId,
        ],
      );
    } else {
      await db().query(
        `UPDATE CompanyIncome
            SET updatedAt = ?,
                accountUniqueId = COALESCE(?, accountUniqueId)
          WHERE companyIncomeUniqueId = ? AND settlementStatus = 'ACCRUED'`,
        [now, settleAccountUniqueId, companyIncomeUniqueId],
      );
    }
    await applyCompanyBalancePosting({
      companyUniqueId: row.companyUniqueId,
      sourceType: "INCOME",
      sourceUniqueId: `${row.companyIncomeUniqueId}:collect:${collectionUniqueId}`,
      amount: payAmount,
      eventDate: settledAt,
      description: fullyPaid
        ? "Company income settled on payment"
        : "Partial company income payment",
      accountUniqueId: settleAccountUniqueId,
    });
    await logFinanceAudit({
      companyUniqueId: row.companyUniqueId,
      action: fullyPaid ? "INCOME_SETTLED" : "INCOME_PARTIAL_PAYMENT",
      entityType: "INCOME",
      entityUniqueId: companyIncomeUniqueId,
      actorUserUniqueId: user?.userUniqueId,
      oldValues: { collectedAmount: alreadyCollected, settlementStatus: row.settlementStatus },
      newValues: {
        paymentAmount: payAmount,
        collectedAmount: newCollected,
        remainingAmount: Math.max(roundMoney(totalAmount - newCollected), 0),
        settlementStatus: fullyPaid ? "SETTLED" : "ACCRUED",
      },
    });
    const updated = await getCompanyIncomeRow(companyIncomeUniqueId);
    return {
      message: fullyPaid
        ? "Company income settled"
        : "Company income payment recorded",
      data: {
        ...(updated || row),
        collectedAmount: newCollected,
        remainingAmount: Math.max(roundMoney(totalAmount - newCollected), 0),
      },
    };
  }

  if (remaining <= 0) {
    await db().query(
      `UPDATE CompanyIncome
          SET settlementStatus = 'SETTLED', paymentUniqueId = ?, settledAt = ?,
              accountUniqueId = COALESCE(?, accountUniqueId), updatedAt = ?
        WHERE companyIncomeUniqueId = ? AND settlementStatus = 'ACCRUED'`,
      [
        paymentUniqueId,
        settledAt,
        settleAccountUniqueId,
        currentDate(),
        companyIncomeUniqueId,
      ],
    );
    const current = await getCompanyIncomeRow(companyIncomeUniqueId);
    return { message: "Company income settled", data: current };
  }

  const [result] = await db().query(
    `UPDATE CompanyIncome
        SET settlementStatus = 'SETTLED',
            paymentUniqueId = ?,
            settledAt = ?,
            settlementReference = ?,
            accountUniqueId = COALESCE(?, accountUniqueId),
            updatedAt = ?
      WHERE companyIncomeUniqueId = ? AND settlementStatus = 'ACCRUED'`,
    [
      paymentUniqueId,
      settledAt,
      settlementReference || null,
      settleAccountUniqueId,
      currentDate(),
      companyIncomeUniqueId,
    ],
  );

  if (!result?.affectedRows) {
    const current = await getCompanyIncomeRow(companyIncomeUniqueId);
    return { message: "Company income already settled", data: current };
  }
  // Actual payment collected → add to the dedicated daily job balance.
  await applyCompanyBalancePosting({
    companyUniqueId: row.companyUniqueId,
    sourceType: "INCOME",
    sourceUniqueId: row.companyIncomeUniqueId,
    amount: remaining,
    eventDate: settledAt,
    description: "Company income settled on payment",
    accountUniqueId: settleAccountUniqueId,
  });
  await logFinanceAudit({
    companyUniqueId: row.companyUniqueId,
    action: "INCOME_SETTLED",
    entityType: "INCOME",
    entityUniqueId: companyIncomeUniqueId,
    actorUserUniqueId: user?.userUniqueId,
    oldValues: { settlementStatus: row.settlementStatus },
    newValues: { settlementStatus: "SETTLED", paymentAmount: remaining },
  });
  const updated = await getCompanyIncomeRow(companyIncomeUniqueId);
  return { message: "Company income settled", data: updated };
};

/** Mark a supporter payout as paid, recording the date and reference. */
const markSupporterPayoutPaid = async (companyIncomeUniqueId, body = {}, user) => {
  const row = await getCompanyIncomeRow(companyIncomeUniqueId);
  if (!row) throw new AppError("Company income not found", AppError.NOT_FOUND);
  await assertCompanyAccessForUser(user, row.companyUniqueId, {
    requireManager: true,
    allowCashier: true,
  });
  if (row.settlementStatus === "REVERSED") {
    throw new AppError("Cannot pay a reversed company income", AppError.BAD_REQUEST);
  }
  const payoutAmount = roundMoney(row.supporterPayoutAmount || 0);
  if (payoutAmount <= 0) {
    throw new AppError("This income has no supporter payout", AppError.BAD_REQUEST);
  }
  if (row.supporterPayoutStatus === "PAID") {
    return { message: "Supporter payout already marked paid", data: row };
  }
  const paidAt = body.paidAt ? new Date(body.paidAt) : new Date();
  await assertPeriodOpen(row.companyUniqueId, paidAt, "Supporter payout");
  await db().query(
    `UPDATE CompanyIncome
        SET supporterPayoutStatus = 'PAID',
            supporterPayoutPaidAt = ?,
            supporterPayoutReference = ?,
            updatedAt = ?
      WHERE companyIncomeUniqueId = ? AND settlementStatus <> 'REVERSED'`,
    [
      paidAt,
      body.reference ? String(body.reference).slice(0, 120) : null,
      currentDate(),
      companyIncomeUniqueId,
    ],
  );
  await logFinanceAudit({
    companyUniqueId: row.companyUniqueId,
    action: "SUPPORTER_PAYOUT_PAID",
    entityType: "INCOME",
    entityUniqueId: companyIncomeUniqueId,
    actorUserUniqueId: user?.userUniqueId,
    oldValues: {
      supporterPayoutStatus: row.supporterPayoutStatus || "PENDING",
    },
    newValues: {
      supporterPayoutStatus: "PAID",
      supporterPayoutAmount: payoutAmount,
      paidAt,
      reference: body.reference || null,
    },
  });
  const updated = await getCompanyIncomeRow(companyIncomeUniqueId);
  return { message: "Supporter payout marked paid", data: updated };
};

/** Mark an accrued/settled income row as REVERSED (e.g. journey voided). */
/** Edit an unsettled MANUAL income row (no balance posting exists yet). */
const updateManualIncome = async (companyIncomeUniqueId, body, user) => {
  const row = await getCompanyIncomeRow(companyIncomeUniqueId);
  if (!row) throw new AppError("Company income not found", AppError.NOT_FOUND);
  await assertCompanyAccessForUser(user, row.companyUniqueId, {
    requireManager: true,
    allowCashier: true,
  });
  if (row.sourceType !== "MANUAL") {
    throw new AppError(
      "Only manual company income can be edited",
      AppError.BAD_REQUEST,
    );
  }
  if (row.settlementStatus !== "ACCRUED") {
    throw new AppError(
      "Only ACCRUED company income can be edited; settle or reverse it instead",
      AppError.BAD_REQUEST,
    );
  }
  await assertPeriodOpen(row.companyUniqueId, row.incomeDate, "Income");
  if (body.incomeDate && toEatDate(body.incomeDate) !== toEatDate(row.incomeDate)) {
    await assertPeriodOpen(row.companyUniqueId, body.incomeDate, "Income");
  }

  const typeInput =
    body.companyIncomeTypeUniqueId || body.incomeTypeKey || body.incomeType;
  const incomeType = typeInput ? await resolveIncomeType(typeInput) : null;

  const oldGross = roundMoney(row.grossAmount);
  const oldCompanyAmount = roundMoney(row.companyIncomeAmount);
  const newGross =
    body.grossAmount !== undefined ? roundMoney(body.grossAmount) : oldGross;
  const newRate =
    body.commissionRatePercent !== undefined
      ? body.commissionRatePercent === null
        ? null
        : Number(body.commissionRatePercent)
      : row.commissionRatePercent === null || row.commissionRatePercent === undefined
        ? null
        : Number(row.commissionRatePercent);
  let newCompanyAmount;
  let newSupporterPayout;
  if (newRate !== null) {
    // Commission rate is the single source of truth for the split.
    newCompanyAmount = roundMoney((newGross * newRate) / 100);
    newSupporterPayout = roundMoney(newGross - newCompanyAmount);
  } else {
    if (body.companyIncomeAmount !== undefined) {
      newCompanyAmount = roundMoney(body.companyIncomeAmount);
    } else if (body.grossAmount !== undefined && oldCompanyAmount === oldGross) {
      newCompanyAmount = newGross;
    } else {
      newCompanyAmount = oldCompanyAmount;
    }
    newSupporterPayout =
      body.supporterPayoutAmount !== undefined
        ? body.supporterPayoutAmount === null
          ? null
          : roundMoney(body.supporterPayoutAmount)
        : row.supporterPayoutAmount;
  }

  await db().query(
    `UPDATE CompanyIncome
        SET companyIncomeTypeUniqueId = ?,
            grossAmount = ?,
            companyIncomeAmount = ?,
            supporterPayoutAmount = ?,
            commissionRatePercent = ?,
            vehicleRelation = ?,
            jobSource = ?,
            currency = ?,
            incomeDate = ?,
            vehicleUniqueId = ?,
            driverUserUniqueId = ?,
            journeyUniqueId = ?,
            reference = ?,
            note = ?,
            accountUniqueId = ?,
            updatedAt = ?
      WHERE companyIncomeUniqueId = ? AND sourceType = 'MANUAL'
        AND settlementStatus = 'ACCRUED'`,
    [
      incomeType
        ? incomeType.companyIncomeTypeUniqueId
        : row.companyIncomeTypeUniqueId,
      newGross,
      newCompanyAmount,
      newSupporterPayout,
      newRate,
      body.vehicleRelation !== undefined
        ? body.vehicleRelation
        : row.vehicleRelation,
      body.jobSource !== undefined ? body.jobSource : row.jobSource,
      body.currency ? body.currency.toUpperCase() : row.currency,
      body.incomeDate ? new Date(body.incomeDate) : new Date(row.incomeDate),
      body.vehicleUniqueId !== undefined
        ? body.vehicleUniqueId || null
        : row.vehicleUniqueId,
      body.driverUserUniqueId !== undefined
        ? body.driverUserUniqueId || null
        : row.driverUserUniqueId,
      body.journeyUniqueId !== undefined
        ? body.journeyUniqueId || null
        : row.journeyUniqueId,
      body.reference !== undefined ? body.reference || null : row.reference,
      body.note !== undefined ? body.note || null : row.note,
      body.accountNumber !== undefined
        ? await resolveFinanceAccountUniqueId(
            row.companyUniqueId,
            body.accountUniqueId,
            body.accountNumber,
          )
        : body.accountUniqueId !== undefined
          ? body.accountUniqueId || null
          : row.accountUniqueId || null,
      currentDate(),
      companyIncomeUniqueId,
    ],
  );

  const [updatedRows] = await db().query(
    `SELECT i.*, t.incomeTypeKey, t.incomeTypeName,
            a.accountName AS accountName, a.accountNumber AS accountNumber
       FROM CompanyIncome i
       JOIN CompanyIncomeType t ON t.companyIncomeTypeUniqueId = i.companyIncomeTypeUniqueId
       LEFT JOIN CompanyFinanceAccount a ON a.accountUniqueId = i.accountUniqueId
      WHERE i.companyIncomeUniqueId = ? LIMIT 1`,
    [companyIncomeUniqueId],
  );
  await logFinanceAudit({
    companyUniqueId: row.companyUniqueId,
    action: "INCOME_UPDATED",
    entityType: "INCOME",
    entityUniqueId: companyIncomeUniqueId,
    actorUserUniqueId: user?.userUniqueId,
    oldValues: { grossAmount: oldGross, companyIncomeAmount: oldCompanyAmount },
    newValues: { grossAmount: newGross, companyIncomeAmount: newCompanyAmount },
  });
  return {
    message: "Company income updated",
    data: updatedRows?.[0] || null,
  };
};

const reverseCompanyIncome = async (companyIncomeUniqueId, body = {}, user) => {
  const row = await getCompanyIncomeRow(companyIncomeUniqueId);
  if (!row) throw new AppError("Company income not found", AppError.NOT_FOUND);
  await assertCompanyAccessForUser(user, row.companyUniqueId, {
    requireManager: true,
    allowCashier: true,
  });

  if (row.settlementStatus === "REVERSED") {
    return { message: "Company income already reversed", data: row };
  }

  await assertPeriodOpen(row.companyUniqueId, new Date(), "Income reversal");
  const collected = await getIncomeCollectedAmount(companyIncomeUniqueId);
  const reason = String(body.reason || "Reversed by company finance").trim();
  const note = `[REVERSED] ${reason}`;
  await db().query(
    `UPDATE CompanyIncome
        SET settlementStatus = 'REVERSED',
            updatedAt = ?,
            note = CASE
              WHEN note IS NULL OR note = '' THEN ?
              ELSE CONCAT(note, ' | ', ?)
            END
      WHERE companyIncomeUniqueId = ? AND settlementStatus <> 'REVERSED'`,
    [currentDate(), note, note, companyIncomeUniqueId],
  );
  // Reverse a previously settled cash income in the daily balance.
  const reversedAmount =
    row.settlementStatus === "SETTLED"
      ? collected > 0
        ? collected
        : roundMoney(row.companyIncomeAmount)
      : collected;
  if (reversedAmount > 0) {
    await applyCompanyBalancePosting({
      companyUniqueId: row.companyUniqueId,
      sourceType: "REVERSAL",
      sourceUniqueId: `${row.companyIncomeUniqueId}:reversal`,
      amount: -reversedAmount,
      eventDate: currentDate(),
      description: `Reversal: ${reason}`.slice(0, 255),
      accountUniqueId: row.accountUniqueId || null,
    });
  }
  await logFinanceAudit({
    companyUniqueId: row.companyUniqueId,
    action: "INCOME_REVERSED",
    entityType: "INCOME",
    entityUniqueId: companyIncomeUniqueId,
    actorUserUniqueId: user?.userUniqueId,
    oldValues: { settlementStatus: row.settlementStatus },
    newValues: { settlementStatus: "REVERSED", reason, reversedAmount },
  });
  const updated = await getCompanyIncomeRow(companyIncomeUniqueId);
  return { message: "Company income reversed", data: updated };
};

const COMMISSION_JOB_SOURCES = [
  "COMPANY_ASSIGNED",
  "SUPPORTER_DIRECT",
  "OTHERS",
];

const commissionRateForSource = (jobSource, rate) =>
  jobSource === "OTHERS" ? 100 : roundMoney(rate);

const listCommissionRates = async (filters = {}, user) => {
  const companyUniqueId = await resolveCompanyUniqueIdForUser(
    user,
    filters.companyUniqueId,
    { requireManager: true },
  );
  const params = [companyUniqueId];
  let sql = `SELECT companyIncomeCommissionUniqueId, companyUniqueId, jobSource,
                    commissionRatePercent, effectiveFrom, effectiveTo, isActive,
                    note, createdBy, createdAt, updatedAt
               FROM companyIncomeCommission
              WHERE companyUniqueId = ? AND deletedAt IS NULL`;
  if (filters.jobSource) {
    sql += " AND jobSource = ?";
    params.push(filters.jobSource);
  }
  sql += " ORDER BY jobSource ASC, effectiveFrom DESC, companyIncomeCommissionId DESC";
  const [rows] = await db().query(sql, params);
  return { message: "success", data: rows };
};

/**
 * Insert a new commission rate version for the company. The new rate applies
 * right away (effectiveFrom defaults to now); open earlier rules for the same
 * jobSource are closed with effectiveTo = new effectiveFrom so history stays.
 */
const createCommissionRate = async (body, user) => {
  const companyUniqueId = await resolveCompanyUniqueIdForUser(
    user,
    body.companyUniqueId,
    { requireManager: true },
  );
  const jobSource = body.jobSource;
  if (!COMMISSION_JOB_SOURCES.includes(jobSource)) {
    throw new AppError(
      "jobSource must be COMPANY_ASSIGNED, SUPPORTER_DIRECT or OTHERS",
      AppError.BAD_REQUEST,
    );
  }
  const rate = commissionRateForSource(jobSource, body.commissionRatePercent);
  const now = currentDate();
  let effectiveFrom;
  if (body.effectiveFrom) {
    effectiveFrom = new Date(body.effectiveFrom);
  } else {
    // DATETIME has second precision. If a rule was saved in this same second,
    // start the new version one second after the latest rule so it is not
    // rejected as having the same effective date.
    const [latestRows] = await db().query(
      `SELECT MAX(effectiveFrom) AS latestEffectiveFrom FROM companyIncomeCommission
        WHERE companyUniqueId = ? AND jobSource = ? AND deletedAt IS NULL`,
      [companyUniqueId, jobSource],
    );
    const latest = latestRows?.[0]?.latestEffectiveFrom;
    const base = new Date(`${now.replace(" ", "T")}Z`);
    const latestDate = latest
      ? latest instanceof Date
        ? latest
        : new Date(`${String(latest).replace(" ", "T")}Z`)
      : null;
    if (latestDate && latestDate.getTime() >= base.getTime()) {
      base.setTime(latestDate.getTime() + 1000);
    }
    effectiveFrom = formatDateTime(base);
  }

  // Reject a duplicate rate amount for the same job source. The rate amount
  // is checked against all existing rules (open or closed), so a new date
  // alone does not create another rule with the same percentage. A rule that
  // has the same effective date is the row handled below and is not counted.
  const [duplicateRate] = await db().query(
    `SELECT companyIncomeCommissionUniqueId FROM companyIncomeCommission
      WHERE companyUniqueId = ? AND jobSource = ? AND deletedAt IS NULL
        AND commissionRatePercent = ? AND effectiveFrom <> ?
      LIMIT 1`,
    [companyUniqueId, jobSource, rate, effectiveFrom],
  );
  if (duplicateRate?.length) {
    throw new AppError(
      "A rule with the same rate already exists for this job source",
      AppError.BAD_REQUEST,
    );
  }

  // Reject a rule that would overlap an already scheduled later rule.
  const [later] = await db().query(
    `SELECT companyIncomeCommissionUniqueId FROM companyIncomeCommission
      WHERE companyUniqueId = ? AND jobSource = ? AND deletedAt IS NULL
        AND effectiveFrom > ?
        AND (effectiveTo IS NULL OR effectiveTo > ?)
      LIMIT 1`,
    [companyUniqueId, jobSource, effectiveFrom, effectiveFrom],
  );
  if (later?.length) {
    throw new AppError(
      "A rule with a later effective date already exists for this job source",
      AppError.BAD_REQUEST,
    );
  }

  // A rule with the same effective date is replaced in place, so saving the
  // same date again updates the rate instead of failing or duplicating it.
  const [same] = await db().query(
    `SELECT companyIncomeCommissionUniqueId, createdBy, createdAt
       FROM companyIncomeCommission
      WHERE companyUniqueId = ? AND jobSource = ? AND deletedAt IS NULL
        AND effectiveFrom = ?
      ORDER BY (effectiveTo IS NULL) DESC, companyIncomeCommissionId DESC
      LIMIT 1`,
    [companyUniqueId, jobSource, effectiveFrom],
  );

  await db().query(
    `UPDATE companyIncomeCommission
        SET effectiveTo = ?, updatedAt = ?
      WHERE companyUniqueId = ? AND jobSource = ? AND deletedAt IS NULL
        AND effectiveTo IS NULL AND isActive = 1 AND effectiveFrom < ?`,
    [effectiveFrom, now, companyUniqueId, jobSource, effectiveFrom],
  );

  if (same?.length) {
    const existing = same[0];
    await db().query(
      `UPDATE companyIncomeCommission
          SET commissionRatePercent = ?, effectiveTo = NULL, isActive = 1,
              note = ?, updatedAt = ?
        WHERE companyIncomeCommissionUniqueId = ? AND deletedAt IS NULL`,
      [rate, body.note || null, now, existing.companyIncomeCommissionUniqueId],
    );
    return {
      message: "Commission rate created",
      data: {
        companyIncomeCommissionUniqueId: existing.companyIncomeCommissionUniqueId,
        companyUniqueId,
        jobSource,
        commissionRatePercent: rate,
        effectiveFrom,
        effectiveTo: null,
        isActive: 1,
        note: body.note || null,
        createdBy: existing.createdBy || null,
        createdAt: existing.createdAt || now,
        updatedAt: now,
      },
    };
  }

  const record = {
    companyIncomeCommissionUniqueId: uuidv4(),
    companyUniqueId,
    jobSource,
    commissionRatePercent: rate,
    effectiveFrom,
    effectiveTo: null,
    isActive: 1,
    note: body.note || null,
    createdBy: user?.userUniqueId || null,
    createdAt: now,
  };
  await insertData({ tableName: "companyIncomeCommission", colAndVal: record });
  return { message: "Commission rate created", data: record };
};

/**
 * Edit a rate immediately, or deactivate it (sets isActive = 0 and closes
 * effectiveTo = now). Reactivating clears effectiveTo and closes any other
 * open rule for the same jobSource.
 */
const updateCommissionRate = async (companyIncomeCommissionUniqueId, body = {}, user) => {
  const [rows] = await db().query(
    `SELECT * FROM companyIncomeCommission
      WHERE companyIncomeCommissionUniqueId = ? AND deletedAt IS NULL LIMIT 1`,
    [companyIncomeCommissionUniqueId],
  );
  const row = rows?.[0];
  if (!row) throw new AppError("Commission rate not found", AppError.NOT_FOUND);
  await assertCompanyAccessForUser(user, row.companyUniqueId, {
    requireManager: true,
  });

  const now = currentDate();
  const jobSource =
    body.jobSource !== undefined ? body.jobSource : row.jobSource;
  if (!COMMISSION_JOB_SOURCES.includes(jobSource)) {
    throw new AppError(
      "jobSource must be COMPANY_ASSIGNED, SUPPORTER_DIRECT or OTHERS",
      AppError.BAD_REQUEST,
    );
  }
  const jobSourceChanged = jobSource !== row.jobSource;
  const rate = commissionRateForSource(
    jobSource,
    body.commissionRatePercent !== undefined
      ? body.commissionRatePercent
      : row.commissionRatePercent,
  );

  if (jobSourceChanged) {
    const [duplicateRate] = await db().query(
      `SELECT companyIncomeCommissionUniqueId FROM companyIncomeCommission
        WHERE companyUniqueId = ? AND jobSource = ? AND deletedAt IS NULL
          AND commissionRatePercent = ? AND effectiveFrom <> ?
          AND companyIncomeCommissionUniqueId <> ?
        LIMIT 1`,
      [
        row.companyUniqueId,
        jobSource,
        rate,
        row.effectiveFrom,
        companyIncomeCommissionUniqueId,
      ],
    );
    if (duplicateRate?.length) {
      throw new AppError(
        "A rule with the same rate already exists for this job source",
        AppError.BAD_REQUEST,
      );
    }
  }

  let isActive = Number(row.isActive);
  let effectiveTo = row.effectiveTo;
  let closeOtherOpenRules = jobSourceChanged && isActive === 1 && !effectiveTo;
  if (body.isActive !== undefined) {
    isActive = body.isActive ? 1 : 0;
    if (body.isActive) {
      effectiveTo = null;
      closeOtherOpenRules = true;
    } else {
      effectiveTo = effectiveTo || now;
    }
  }

  if (closeOtherOpenRules) {
    await db().query(
      `UPDATE companyIncomeCommission
          SET effectiveTo = ?, updatedAt = ?
        WHERE companyUniqueId = ? AND jobSource = ? AND deletedAt IS NULL
          AND effectiveTo IS NULL AND isActive = 1
          AND companyIncomeCommissionUniqueId <> ?`,
      [now, now, row.companyUniqueId, jobSource, companyIncomeCommissionUniqueId],
    );
  }

  await db().query(
    `UPDATE companyIncomeCommission
        SET commissionRatePercent = ?, isActive = ?, effectiveTo = ?, note = ?, updatedAt = ?, jobSource = ?
      WHERE companyIncomeCommissionUniqueId = ? AND deletedAt IS NULL`,
    [
      rate,
      isActive,
      effectiveTo || null,
      body.note !== undefined ? body.note || null : row.note,
      now,
      jobSource,
      companyIncomeCommissionUniqueId,
    ],
  );
  const [updatedRows] = await db().query(
    `SELECT companyIncomeCommissionUniqueId, companyUniqueId, jobSource,
            commissionRatePercent, effectiveFrom, effectiveTo, isActive,
            note, createdBy, createdAt, updatedAt
       FROM companyIncomeCommission
      WHERE companyIncomeCommissionUniqueId = ? LIMIT 1`,
    [companyIncomeCommissionUniqueId],
  );
  return {
    message: "Commission rate updated",
    data: updatedRows?.[0] || null,
  };
};

module.exports = {
  assertCompanyAccessForUser,
  resolveCompanyUniqueIdForUser,
  ensureCompanyFinanceLookups,
  listExpenseTypes,
  listIncomeTypes,
  createExpense,
  listExpenses,
  updateExpense,
  deleteExpense,
  createManualIncome,
  updateManualIncome,
  listIncomes,
  getCompanyLedgerBalance,
  getCompanyBalanceHistory,
  rebuildCompanyBalancePostings,
  settleCompanyIncome,
  markSupporterPayoutPaid,
  reverseCompanyIncome,
  recordJourneyCompanyIncome,
  computeCompanyIncome,
  resolveCommissionRatePercent,
  listCommissionRates,
  createCommissionRate,
  updateCommissionRate,
};
