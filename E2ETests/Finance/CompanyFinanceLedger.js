"use strict";

const axios = require("axios");
const { v4: uuidv4 } = require("uuid");
const { pool } = require("../../Middleware/Database.config");
const { backendURL, usersData } = require("../constants");
const { authConfig } = require("../Utils");
const { report } = require("../Reporter");
const { ensureUser } = require("../Auth/ensureUser");

const BASE = backendURL + "/api/company-finance";

const errMsg = (err) => {
  const data = err?.response?.data;
  const e = data?.error;
  if (typeof e === "object") return JSON.stringify(e).slice(0, 300);
  if (typeof e === "string") return e;
  if (data?.message) {
    return typeof data.message === "string"
      ? data.message
      : JSON.stringify(data.message).slice(0, 200);
  }
  return err?.message || "unknown error";
};
const statusOf = (err) => err?.response?.status;

const companyContext = () => {
  const token = usersData?.companyAdmin?.token;
  const companyUniqueId =
    usersData?.companyAdmin?.companies?.[0]?.companyUniqueId;
  return { token, companyUniqueId };
};

const ensureCompanyContext = async () => {
  let { token, companyUniqueId } = companyContext();
  if (!token) {
    await ensureUser({ userType: "companyAdmin", options: { fetchAccount: false } });
    ({ token, companyUniqueId } = companyContext());
  }
  if (token && !companyUniqueId) {
    try {
      const res = await axios.get(backendURL + "/api/company/companies", authConfig(token));
      const companies = res?.data?.data || [];
      if (companies[0]?.companyUniqueId) {
        usersData.companyAdmin.companies = companies;
        companyUniqueId = companies[0].companyUniqueId;
      }
    } catch (lookupError) {
      // handled by skip below
      void lookupError;
    }
  }
  return { token, companyUniqueId };
};

const testCompanyFinanceLedgerAccessControl = async () => {
  const label = "Company finance ledger — authz";
  const { token, companyUniqueId } = await ensureCompanyContext();
  const driverToken = usersData?.driver?.token;
  if (!token || !companyUniqueId) return report.skip(label, "no company admin context");
  if (!driverToken) return report.skip(label, "no driver token");

  try {
    await axios.post(
      BASE + "/expenses",
      { companyUniqueId, expenseTypeKey: "FUEL_OWN_VEHICLE", amount: 10 },
      authConfig(driverToken),
    );
    report.fail(label, "driver should not create company expense");
  } catch (err) {
    if (statusOf(err) === 403) report.guard(label + " (driver blocked)", 403);
    else report.fail(label, "expected 403, got " + statusOf(err) + " " + errMsg(err));
  }
};

const runCompanyFinanceLedgerTests = async () => {
  console.log("\n── Company finance ledger (income/expense) ──");
  await testCompanyFinanceLedgerAccessControl();

  const { token, companyUniqueId } = await ensureCompanyContext();
  if (!token || !companyUniqueId) {
    return report.skip("Company finance ledger", "no company admin context");
  }

  const createdExpenseIds = [];
  const createdIncomeIds = [];

  try {
    const [typesRes, incomeTypesRes] = await Promise.all([
      axios.get(BASE + "/expense-types", authConfig(token)),
      axios.get(BASE + "/income-types", authConfig(token)),
    ]);
    const expenseTypes = typesRes.data?.data || [];
    const incomeTypes = incomeTypesRes.data?.data || [];
    if (expenseTypes.some((t) => t.expenseTypeKey === "FUEL_OWN_VEHICLE")) {
      report.pass("GET /company-finance/expense-types returns seeded types");
    } else {
      report.fail("GET /company-finance/expense-types returns seeded types", "FUEL_OWN_VEHICLE missing");
    }
    if (incomeTypes.some((t) => t.incomeTypeKey === "TRANSPORT_OWN_VEHICLE")) {
      report.pass("GET /company-finance/income-types returns seeded types");
    } else {
      report.fail("GET /company-finance/income-types returns seeded types", "TRANSPORT_OWN_VEHICLE missing");
    }

    // Missing expense type must be rejected.
    try {
      await axios.post(
        BASE + "/expenses",
        { companyUniqueId, amount: 50 },
        authConfig(token),
      );
      report.fail("POST expense requires type", "expected 400");
    } catch (err) {
      if (statusOf(err) === 400) report.guard("POST expense requires type", 400);
      else report.fail("POST expense requires type", "expected 400, got " + statusOf(err));
    }

    const expenseRes = await axios.post(
      BASE + "/expenses",
      {
        companyUniqueId,
        expenseTypeKey: "FUEL_OWN_VEHICLE",
        amount: 123.45,
        reference: "E2E-FUEL-" + Date.now(),
        note: "E2E company finance ledger",
      },
      authConfig(token),
    );
    const expense = expenseRes.data?.data;
    if (expense?.companyExpenseUniqueId && expense?.expenseTypeKey === "FUEL_OWN_VEHICLE") {
      createdExpenseIds.push(expense.companyExpenseUniqueId);
      report.pass("POST /company-finance/expenses creates typed expense");
    } else {
      report.fail("POST /company-finance/expenses creates typed expense", errMsg({ response: expenseRes }));
    }

    const listRes = await axios.get(BASE + "/expenses", {
      ...authConfig(token),
      params: { companyUniqueId, companyExpenseTypeUniqueId: "FUEL_OWN_VEHICLE", limit: 10 },
    });
    const rows = listRes.data?.data || [];
    if (rows.some((r) => r.companyExpenseUniqueId === expense?.companyExpenseUniqueId)) {
      report.pass("GET /company-finance/expenses lists created expense");
    } else {
      report.fail("GET /company-finance/expenses lists created expense", "created row not found");
    }

    // Manual income (default SETTLED)
    const incomeRes = await axios.post(
      BASE + "/incomes",
      {
        companyUniqueId,
        incomeTypeKey: "OTHER_MINOR_INCOME",
        grossAmount: 500,
        reference: "E2E-INCOME-" + Date.now(),
        idempotencyKey: "e2e-income-" + uuidv4(),
      },
      authConfig(token),
    );
    const income = incomeRes.data?.data;
    if (income?.companyIncomeUniqueId && income?.settlementStatus === "SETTLED") {
      createdIncomeIds.push(income.companyIncomeUniqueId);
      report.pass("POST /company-finance/incomes creates manual SETTLED income");
    } else {
      report.fail("POST /company-finance/incomes creates manual SETTLED income", JSON.stringify(income || {}));
    }

    // Accrued income -> settle (no duplicate, payment link nullable)
    const accruedRes = await axios.post(
      BASE + "/incomes",
      {
        companyUniqueId,
        incomeTypeKey: "SUPPORTER_COMMISSION_DIRECT",
        grossAmount: 1000,
        companyIncomeAmount: 15,
        supporterPayoutAmount: 985,
        commissionRatePercent: 1.5,
        vehicleRelation: "SUPPORTER",
        jobSource: "SUPPORTER_DIRECT",
        settlementStatus: "ACCRUED",
        reference: "E2E-ACCRUED-" + Date.now(),
        idempotencyKey: "e2e-accrued-" + uuidv4(),
      },
      authConfig(token),
    );
    const accrued = accruedRes.data?.data;
    createdIncomeIds.push(accrued?.companyIncomeUniqueId);
    if (accrued?.settlementStatus !== "ACCRUED") {
      report.fail("POST accrued income", "expected ACCRUED, got " + accrued?.settlementStatus);
    } else {
      const settleRes = await axios.post(
        BASE + "/incomes/" + accrued.companyIncomeUniqueId + "/settle",
        { settlementReference: "E2E-BANK-REF" },
        authConfig(token),
      );
      const settled = settleRes.data?.data;
      if (settled?.settlementStatus === "SETTLED" && settled?.settlementReference === "E2E-BANK-REF") {
        report.pass("POST /company-finance/incomes/:id/settle settles accrued row");
      } else {
        report.fail("POST /company-finance/incomes/:id/settle settles accrued row", JSON.stringify(settled || {}));
      }

      // idempotent settle
      const settleAgain = await axios.post(
        BASE + "/incomes/" + accrued.companyIncomeUniqueId + "/settle",
        {},
        authConfig(token),
      );
      if ((settleAgain.data?.message || "").toLowerCase().includes("already settled")) {
        report.pass("settle is idempotent (no duplicate income row)");
      } else {
        report.fail("settle is idempotent (no duplicate income row)", settleAgain.data?.message);
      }
    }

    // reverse
    const reverseTarget = income;
    if (reverseTarget?.companyIncomeUniqueId) {
      const revRes = await axios.post(
        BASE + "/incomes/" + reverseTarget.companyIncomeUniqueId + "/reverse",
        { reason: "E2E reversal test" },
        authConfig(token),
      );
      if (revRes.data?.data?.settlementStatus === "REVERSED") {
        report.pass("POST /company-finance/incomes/:id/reverse marks row REVERSED");
      } else {
        report.fail("POST /company-finance/incomes/:id/reverse marks row REVERSED", JSON.stringify(revRes.data || {}));
      }
    }

    const incomeList = await axios.get(BASE + "/incomes", {
      ...authConfig(token),
      params: { companyUniqueId, sourceType: "MANUAL", limit: 20 },
    });
    const incomes = incomeList.data?.data || [];
    if (incomes.some((r) => r.companyIncomeUniqueId === accrued?.companyIncomeUniqueId)) {
      report.pass("GET /company-finance/incomes lists created income rows");
    } else {
      report.fail("GET /company-finance/incomes lists created income rows", "accrued row not found");
    }
  } catch (err) {
    report.fail("Company finance ledger flow", errMsg(err));
  } finally {
    // best-effort cleanup
    for (const id of createdIncomeIds.filter(Boolean)) {
      try { await pool.query("DELETE FROM CompanyIncome WHERE companyIncomeUniqueId = ?", [id]); } catch (cleanupError) { void cleanupError; }
    }
    for (const id of createdExpenseIds.filter(Boolean)) {
      try { await pool.query("DELETE FROM CompanyExpense WHERE companyExpenseUniqueId = ?", [id]); } catch (cleanupError) { void cleanupError; }
    }
  }
};

module.exports = {
  runCompanyFinanceLedgerTests,
  testCompanyFinanceLedgerAccessControl,
};
