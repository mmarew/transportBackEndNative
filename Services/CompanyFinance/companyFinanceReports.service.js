"use strict";

const { pool } = require("../../Middleware/Database.config");
const { transactionStorage } = require("../../Utils/TransactionContext");
const { roundMoney } = require("./companyFinance.math");

const db = () => transactionStorage.getStore() || pool;

const lazyFinance = () => require("./companyFinance.service");

const money = (value) => roundMoney(Number(value || 0));

const formatDate = (value) => {
  if (!value) return null;
  if (typeof value === "string") return value.slice(0, 10);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
};

const buildRange = (filters, column) => {
  const conditions = [];
  const params = [];
  if (filters.fromDate) {
    conditions.push(`${column} >= ?`);
    params.push(`${formatDate(filters.fromDate)} 00:00:00`);
  }
  if (filters.toDate) {
    conditions.push(`${column} <= ?`);
    params.push(`${formatDate(filters.toDate)} 23:59:59`);
  }
  return { conditions, params };
};

const mergeProfitability = (incomeRows, expenseRows, idKey, labelKey) => {
  const map = new Map();
  const ensure = (id, label) => {
    const key = id || "__UNASSIGNED__";
    if (!map.has(key)) {
      map.set(key, {
        id: id || null,
        label: label || "Unassigned",
        income: 0,
        expenses: 0,
        profit: 0,
      });
    }
    if (label && map.get(key).label === "Unassigned") map.get(key).label = label;
    return map.get(key);
  };
  for (const row of incomeRows) {
    const entry = ensure(row[idKey], row[labelKey]);
    const amount = money(row.amount);
    entry.income = money(entry.income + amount);
    entry.profit = money(entry.income - entry.expenses);
  }
  for (const row of expenseRows) {
    const entry = ensure(row[idKey], row[labelKey]);
    const amount = money(row.amount);
    entry.expenses = money(entry.expenses + amount);
    entry.profit = money(entry.income - entry.expenses);
  }
  return [...map.values()].sort(
    (a, b) => Math.abs(b.profit) - Math.abs(a.profit) || b.income - a.income,
  );
};

const addEntityFilter = (where, params, column, id) =>
  id
    ? { where: `${where} AND ${column} = ?`, params: [...params, id] }
    : { where, params };

const addLikeFilter = (filter, column, value) =>
  value
    ? {
        where: `${filter.where} AND LOWER(${column}) LIKE ?`,
        params: [...filter.params, `%${value.trim().toLowerCase()}%`],
      }
    : filter;

const addDriverSearchFilter = (filter, value) => {
  if (!value) return filter;
  const searchPattern = `%${value.trim().toLowerCase()}%`;
  return {
    where: `${filter.where} AND (
      LOWER(COALESCE(u.fullName, '')) LIKE ?
      OR LOWER(COALESCE(u.phoneNumber, '')) LIKE ?
    )`,
    params: [...filter.params, searchPattern, searchPattern],
  };
};

const getProfitabilityBreakdowns = async (
  filters,
  incomeWhere,
  incomeParams,
  expenseWhere,
  expenseParams,
) => {
  const requested = filters.breakdown;
  const result = {};

  if (!requested || requested === "byVehicle") {
    const incomeFilter = addLikeFilter(
      addEntityFilter(
        incomeWhere,
        incomeParams,
        "i.vehicleUniqueId",
        filters.vehicleUniqueId,
      ),
      "v.licensePlate",
      filters.licensePlate,
    );
    const expenseFilter = addLikeFilter(
      addEntityFilter(
        expenseWhere,
        expenseParams,
        "e.vehicleUniqueId",
        filters.vehicleUniqueId,
      ),
      "v.licensePlate",
      filters.licensePlate,
    );
    const [incomeRows] = await db().query(
      `SELECT i.vehicleUniqueId AS id, v.licensePlate AS label,
              COALESCE(SUM(i.companyIncomeAmount), 0) AS amount
         FROM CompanyIncome i
         LEFT JOIN Vehicle v ON v.vehicleUniqueId = i.vehicleUniqueId
        WHERE ${incomeFilter.where} AND i.settlementStatus = 'SETTLED'
        GROUP BY i.vehicleUniqueId, v.licensePlate`,
      incomeFilter.params,
    );
    const [expenseRows] = await db().query(
      `SELECT e.vehicleUniqueId AS id, v.licensePlate AS label,
              COALESCE(SUM(e.amount), 0) AS amount
         FROM CompanyExpense e
         LEFT JOIN Vehicle v ON v.vehicleUniqueId = e.vehicleUniqueId
        WHERE ${expenseFilter.where}
        GROUP BY e.vehicleUniqueId, v.licensePlate`,
      expenseFilter.params,
    );
    result.byVehicle = mergeProfitability(
      incomeRows,
      expenseRows,
      "id",
      "label",
    );
  }

  if (!requested || requested === "byDriver") {
    const incomeFilter = addDriverSearchFilter(
      addEntityFilter(
        incomeWhere,
        incomeParams,
        "i.driverUserUniqueId",
        filters.driverUserUniqueId,
      ),
      filters.driverSearch,
    );
    const expenseFilter = addDriverSearchFilter(
      addEntityFilter(
        expenseWhere,
        expenseParams,
        "e.driverUserUniqueId",
        filters.driverUserUniqueId,
      ),
      filters.driverSearch,
    );
    const [incomeRows] = await db().query(
      `SELECT i.driverUserUniqueId AS id,
              COALESCE(NULLIF(u.fullName, ''), u.phoneNumber) AS label,
              COALESCE(SUM(i.companyIncomeAmount), 0) AS amount
         FROM CompanyIncome i
         LEFT JOIN Users u ON u.userUniqueId = i.driverUserUniqueId
        WHERE ${incomeFilter.where} AND i.settlementStatus = 'SETTLED'
        GROUP BY i.driverUserUniqueId, u.fullName, u.phoneNumber`,
      incomeFilter.params,
    );
    const [expenseRows] = await db().query(
      `SELECT e.driverUserUniqueId AS id,
              COALESCE(NULLIF(u.fullName, ''), u.phoneNumber) AS label,
              COALESCE(SUM(e.amount), 0) AS amount
         FROM CompanyExpense e
         LEFT JOIN Users u ON u.userUniqueId = e.driverUserUniqueId
        WHERE ${expenseFilter.where}
        GROUP BY e.driverUserUniqueId, u.fullName, u.phoneNumber`,
      expenseFilter.params,
    );
    result.byDriver = mergeProfitability(
      incomeRows,
      expenseRows,
      "id",
      "label",
    );
  }

  if (!requested || requested === "byJourney") {
    const incomeFilter = addEntityFilter(
      incomeWhere,
      incomeParams,
      "i.journeyUniqueId",
      filters.journeyUniqueId,
    );
    const expenseFilter = addEntityFilter(
      expenseWhere,
      expenseParams,
      "e.journeyUniqueId",
      filters.journeyUniqueId,
    );
    const [incomeRows] = await db().query(
      `SELECT i.journeyUniqueId AS id,
              CASE
                WHEN srb.batchId IS NOT NULL AND sr.shipperRequestId IS NOT NULL
                  THEN CONCAT(srb.batchId, '/', sr.shipperRequestId)
                WHEN srb.batchId IS NOT NULL THEN CAST(srb.batchId AS CHAR)
                WHEN sr.shipperRequestId IS NOT NULL THEN CAST(sr.shipperRequestId AS CHAR)
                ELSE CONCAT(i.journeyUniqueId, '')
              END AS label,
              COALESCE(SUM(i.companyIncomeAmount), 0) AS amount
         FROM CompanyIncome i
         LEFT JOIN Journey j ON j.journeyUniqueId = i.journeyUniqueId
           AND j.journeyDeletedAt IS NULL
         LEFT JOIN JourneyDecisions jd
           ON jd.journeyDecisionUniqueId = j.journeyDecisionUniqueId
         LEFT JOIN ShipperRequest sr
           ON sr.shipperRequestId = jd.shipperRequestId
         LEFT JOIN ShipperRequestBatch srb
           ON srb.batchUniqueId = sr.shipperRequestBatchUniqueId
        WHERE ${incomeFilter.where} AND i.settlementStatus = 'SETTLED'
          AND i.journeyUniqueId IS NOT NULL
        GROUP BY i.journeyUniqueId, srb.batchId, sr.shipperRequestId`,
      incomeFilter.params,
    );
    const [expenseRows] = await db().query(
      `SELECT e.journeyUniqueId AS id,
              CASE
                WHEN srb.batchId IS NOT NULL AND sr.shipperRequestId IS NOT NULL
                  THEN CONCAT(srb.batchId, '/', sr.shipperRequestId)
                WHEN srb.batchId IS NOT NULL THEN CAST(srb.batchId AS CHAR)
                WHEN sr.shipperRequestId IS NOT NULL THEN CAST(sr.shipperRequestId AS CHAR)
                ELSE CONCAT(e.journeyUniqueId, '')
              END AS label,
              COALESCE(SUM(e.amount), 0) AS amount
         FROM CompanyExpense e
         LEFT JOIN Journey j ON j.journeyUniqueId = e.journeyUniqueId
           AND j.journeyDeletedAt IS NULL
         LEFT JOIN JourneyDecisions jd
           ON jd.journeyDecisionUniqueId = j.journeyDecisionUniqueId
         LEFT JOIN ShipperRequest sr
           ON sr.shipperRequestId = jd.shipperRequestId
         LEFT JOIN ShipperRequestBatch srb
           ON srb.batchUniqueId = sr.shipperRequestBatchUniqueId
        WHERE ${expenseFilter.where} AND e.journeyUniqueId IS NOT NULL
        GROUP BY e.journeyUniqueId, srb.batchId, sr.shipperRequestId`,
      expenseFilter.params,
    );
    result.byJourney = mergeProfitability(
      incomeRows,
      expenseRows,
      "id",
      "label",
    );
  }

  return result;
};

const getFinanceReports = async (filters = {}, user) => {
  const finance = lazyFinance();
  const companyUniqueId = await finance.resolveCompanyUniqueIdForUser(
    user,
    filters.companyUniqueId,
  );

  const incomeRange = buildRange(filters, "i.incomeDate");
  const incomeWhere = [
    "i.companyUniqueId = ?",
    "i.deletedAt IS NULL",
    ...incomeRange.conditions,
  ].join(" AND ");
  const incomeParams = [companyUniqueId, ...incomeRange.params];

  const expenseRange = buildRange(filters, "e.expenseDate");
  const expenseWhere = [
    "e.companyUniqueId = ?",
    "e.deletedAt IS NULL",
    ...expenseRange.conditions,
  ].join(" AND ");
  const expenseParams = [companyUniqueId, ...expenseRange.params];

  const profitability = await getProfitabilityBreakdowns(
    filters,
    incomeWhere,
    incomeParams,
    expenseWhere,
    expenseParams,
  );
  if (filters.breakdown) {
    return {
      message: "success",
      data: {
        companyUniqueId,
        fromDate: formatDate(filters.fromDate),
        toDate: formatDate(filters.toDate),
        currency: "ETB",
        breakdown: filters.breakdown,
        profitability,
      },
    };
  }

  const receiptRange = buildRange(filters, "COALESCE(jr.issuedAt, jr.createdAt)");
  const receiptWhere = [
    "jr.companyUniqueId = ?",
    "jr.receiptStatus <> 'voided'",
    ...receiptRange.conditions,
  ].join(" AND ");
  const receiptParams = [companyUniqueId, ...receiptRange.params];

  const [incomeTotalsRows] = await db().query(
    `SELECT COUNT(*) AS count,
            COALESCE(SUM(i.grossAmount), 0) AS grossAmount,
            COALESCE(SUM(i.companyIncomeAmount), 0) AS companyIncomeAmount,
            COALESCE(SUM(i.supporterPayoutAmount), 0) AS supporterPayoutAmount
       FROM CompanyIncome i
      WHERE ${incomeWhere} AND i.settlementStatus = 'SETTLED'`,
    incomeParams,
  );
  const [accruedRows] = await db().query(
    `SELECT COUNT(*) AS count,
            COALESCE(SUM(i.companyIncomeAmount), 0) AS amount,
            COALESCE(SUM((
              SELECT COALESCE(SUM(c.amount), 0) FROM CompanyIncomeCollection c
               WHERE c.companyIncomeUniqueId = i.companyIncomeUniqueId
            )), 0) AS collected
       FROM CompanyIncome i
      WHERE ${incomeWhere} AND i.settlementStatus = 'ACCRUED'`,
    incomeParams,
  );
  const [expenseTotalsRows] = await db().query(
    `SELECT COUNT(*) AS count, COALESCE(SUM(e.amount), 0) AS amount
       FROM CompanyExpense e
      WHERE ${expenseWhere}`,
    expenseParams,
  );
  const [vatRows] = await db().query(
    `SELECT COUNT(*) AS count,
            COALESCE(SUM(jr.netAmount), 0) AS netAmount,
            COALESCE(SUM(jr.vatAmount), 0) AS vatAmount,
            COALESCE(SUM(jr.totalAmount), 0) AS totalAmount
       FROM JobRecite jr
      WHERE ${receiptWhere}`,
    receiptParams,
  );
  const [incomeTypeRows] = await db().query(
    `SELECT t.companyIncomeTypeUniqueId AS id, t.incomeTypeKey AS typeKey,
            t.incomeTypeName AS name,
            COUNT(*) AS count,
            COALESCE(SUM(i.grossAmount), 0) AS grossAmount,
            COALESCE(SUM(i.companyIncomeAmount), 0) AS companyIncomeAmount,
            COALESCE(SUM(i.supporterPayoutAmount), 0) AS supporterPayoutAmount
       FROM CompanyIncome i
       JOIN CompanyIncomeType t ON t.companyIncomeTypeUniqueId = i.companyIncomeTypeUniqueId
      WHERE ${incomeWhere} AND i.settlementStatus = 'SETTLED'
      GROUP BY t.companyIncomeTypeUniqueId, t.incomeTypeKey, t.incomeTypeName
      ORDER BY companyIncomeAmount DESC`,
    incomeParams,
  );
  const [expenseTypeRows] = await db().query(
    `SELECT t.companyExpenseTypeUniqueId AS id, t.expenseTypeKey AS typeKey,
            t.expenseTypeName AS name,
            COUNT(*) AS count, COALESCE(SUM(e.amount), 0) AS amount
       FROM CompanyExpense e
       JOIN CompanyExpenseType t ON t.companyExpenseTypeUniqueId = e.companyExpenseTypeUniqueId
      WHERE ${expenseWhere}
      GROUP BY t.companyExpenseTypeUniqueId, t.expenseTypeKey, t.expenseTypeName
      ORDER BY amount DESC`,
    expenseParams,
  );
  const [payoutRows] = await db().query(
    `SELECT
        COALESCE(SUM(CASE WHEN i.supporterPayoutStatus = 'PAID'
                          THEN i.supporterPayoutAmount ELSE 0 END), 0) AS paid,
        COALESCE(SUM(CASE WHEN i.supporterPayoutStatus <> 'PAID'
                          THEN i.supporterPayoutAmount ELSE 0 END), 0) AS pending,
        COUNT(CASE WHEN i.supporterPayoutStatus <> 'PAID'
                    AND i.supporterPayoutAmount > 0 THEN 1 END) AS pendingCount
       FROM CompanyIncome i
      WHERE i.companyUniqueId = ? AND i.deletedAt IS NULL
        AND i.settlementStatus <> 'REVERSED'`,
    [companyUniqueId],
  );

  const incomeTotals = incomeTotalsRows?.[0] || {};
  const accrued = accruedRows?.[0] || {};
  const expenseTotals = expenseTotalsRows?.[0] || {};
  const vat = vatRows?.[0] || {};
  const payout = payoutRows?.[0] || {};

  const incomeSum = money(incomeTotals.companyIncomeAmount);
  const expenseSum = money(expenseTotals.amount);
  const accruedAmount = money(accrued.amount);
  const accruedCollected = money(accrued.collected);

  const report = {
    companyUniqueId,
    fromDate: formatDate(filters.fromDate),
    toDate: formatDate(filters.toDate),
    currency: "ETB",
    summary: {
      income: {
        count: Number(incomeTotals.count || 0),
        grossAmount: money(incomeTotals.grossAmount),
        companyIncomeAmount: incomeSum,
        supporterPayoutAmount: money(incomeTotals.supporterPayoutAmount),
      },
      expenses: {
        count: Number(expenseTotals.count || 0),
        amount: expenseSum,
      },
      netProfit: money(incomeSum - expenseSum),
      accruedIncome: {
        count: Number(accrued.count || 0),
        amount: accruedAmount,
        collected: accruedCollected,
        remaining: money(Math.max(accruedAmount - accruedCollected, 0)),
      },
      vat: {
        count: Number(vat.count || 0),
        netAmount: money(vat.netAmount),
        vatAmount: money(vat.vatAmount),
        totalAmount: money(vat.totalAmount),
      },
      supporterPayouts: {
        paid: money(payout.paid),
        pending: money(payout.pending),
        pendingCount: Number(payout.pendingCount || 0),
      },
    },
    incomeByType: incomeTypeRows.map((row) => ({
      id: row.id,
      typeKey: row.typeKey,
      name: row.name,
      count: Number(row.count || 0),
      grossAmount: money(row.grossAmount),
      companyIncomeAmount: money(row.companyIncomeAmount),
      supporterPayoutAmount: money(row.supporterPayoutAmount),
    })),
    expenseByType: expenseTypeRows.map((row) => ({
      id: row.id,
      typeKey: row.typeKey,
      name: row.name,
      count: Number(row.count || 0),
      amount: money(row.amount),
    })),
    profitability,
  };

  return { message: "success", data: report };
};

const csvEscape = (value) => {
  const text = value === null || value === undefined ? "" : String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
};

const exportFinanceReportCsv = async (filters = {}, user) => {
  const { data: report } = await getFinanceReports(
    {
      companyUniqueId: filters.companyUniqueId,
      fromDate: filters.fromDate,
      toDate: filters.toDate,
    },
    user,
  );
  const rows = [];
  const push = (...cells) => rows.push(cells.map(csvEscape).join(","));

  push("Company finance report");
  push("Period", report.fromDate || "All", report.toDate || "All");
  push("Currency", report.currency);
  push("");
  push("Summary");
  push("Metric", "Amount", "Count");
  push("Total income (settled)", report.summary.income.companyIncomeAmount, report.summary.income.count);
  push("Total expenses", report.summary.expenses.amount, report.summary.expenses.count);
  push("Net profit", report.summary.netProfit);
  push("Accrued income remaining", report.summary.accruedIncome.remaining, report.summary.accruedIncome.count);
  push("Supporter payout pending", report.summary.supporterPayouts.pending, report.summary.supporterPayouts.pendingCount);
  push("Supporter payout paid", report.summary.supporterPayouts.paid);
  push("");
  push("VAT summary");
  push("Receipts", "Before VAT", "VAT", "Total");
  push(
    report.summary.vat.count,
    report.summary.vat.netAmount,
    report.summary.vat.vatAmount,
    report.summary.vat.totalAmount,
  );
  push("");
  push("Income by type");
  push("Type", "Count", "Gross", "Company share", "Supporter payout");
  for (const row of report.incomeByType) {
    push(
      row.name || row.typeKey,
      row.count,
      row.grossAmount,
      row.companyIncomeAmount,
      row.supporterPayoutAmount,
    );
  }
  push("");
  push("Expenses by type");
  push("Type", "Count", "Amount");
  for (const row of report.expenseByType) {
    push(row.name || row.typeKey, row.count, row.amount);
  }
  push("");
  for (const [key, label] of [
    ["byVehicle", "Profit by vehicle"],
    ["byDriver", "Profit by driver"],
    ["byJourney", "Profit by journey"],
  ]) {
    push(label);
    push("Name", "ID", "Income", "Expenses", "Profit");
    for (const row of report.profitability[key]) {
      push(row.label, row.id || "", row.income, row.expenses, row.profit);
    }
    push("");
  }

  const suffix = `${report.fromDate || "all"}_${report.toDate || "all"}`;
  return {
    filename: `company-finance-report-${suffix}.csv`,
    csv: rows.join("\r\n"),
  };
};

module.exports = {
  getFinanceReports,
  exportFinanceReportCsv,
};
