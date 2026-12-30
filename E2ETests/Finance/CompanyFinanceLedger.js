"use strict";

const axios = require("axios");
const { v4: uuidv4 } = require("uuid");
const { pool } = require("../../Middleware/Database.config");
const { backendURL, usersData } = require("../constants");
const { authConfig } = require("../Utils");
const { assert } = require("../Assert");
const { expectSuccess } = require("../Expect");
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
      const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(backendURL + "/api/company/companies", authConfig(token)),
    });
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
  const createdAccountIds = [];
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1000)}`;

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

    const expenseRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
      BASE + "/expenses",
      {
        companyUniqueId,
        expenseTypeKey: "FUEL_OWN_VEHICLE",
        amount: 123.45,
        reference: "E2E-FUEL-" + Date.now(),
        note: "E2E company finance ledger",
      },
      authConfig(token),
    ),
    });
    const expense = expenseRes.data?.data;
    if (expense?.companyExpenseUniqueId && expense?.expenseTypeKey === "FUEL_OWN_VEHICLE") {
      createdExpenseIds.push(expense.companyExpenseUniqueId);
      report.pass("POST /company-finance/expenses creates typed expense");
    } else {
      report.fail("POST /company-finance/expenses creates typed expense", errMsg({ response: expenseRes }));
    }

    const listRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(BASE + "/expenses", {
      ...authConfig(token),
      params: { companyUniqueId, companyExpenseTypeUniqueId: "FUEL_OWN_VEHICLE", limit: 10 },
    }),
    });
    const rows = listRes.data?.data || [];
    if (rows.some((r) => r.companyExpenseUniqueId === expense?.companyExpenseUniqueId)) {
      report.pass("GET /company-finance/expenses lists created expense");
    } else {
      report.fail("GET /company-finance/expenses lists created expense", "created row not found");
    }

    // Manual income (default SETTLED)
    const incomeRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
      BASE + "/incomes",
      {
        companyUniqueId,
        incomeTypeKey: "OTHER_MINOR_INCOME",
        grossAmount: 500,
        receiptNumber: "E2E-" + stamp,
        reference: "E2E-INCOME-" + Date.now(),
        idempotencyKey: "e2e-income-" + uuidv4(),
      },
      authConfig(token),
    ),
    });
    const income = incomeRes.data?.data;
    if (income?.companyIncomeUniqueId && income?.settlementStatus === "SETTLED") {
      createdIncomeIds.push(income.companyIncomeUniqueId);
      report.pass("POST /company-finance/incomes creates manual SETTLED income");
    } else {
      report.fail("POST /company-finance/incomes creates manual SETTLED income", JSON.stringify(income || {}));
    }

    // Accrued income -> settle (no duplicate, payment link nullable)
    const accruedRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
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
        receiptNumber: "E2E-ACC-" + stamp,
        reference: "E2E-ACCRUED-" + Date.now(),
        idempotencyKey: "e2e-accrued-" + uuidv4(),
      },
      authConfig(token),
    ),
    });
    const accrued = accruedRes.data?.data;
    createdIncomeIds.push(accrued?.companyIncomeUniqueId);
    if (accrued?.settlementStatus !== "ACCRUED") {
      report.fail("POST accrued income", "expected ACCRUED, got " + accrued?.settlementStatus);
    } else {
      const settleRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
        BASE + "/incomes/" + accrued.companyIncomeUniqueId + "/settle",
        { settlementReference: "E2E-BANK-REF" },
        authConfig(token),
      ),
    });
      const settled = settleRes.data?.data;
      if (settled?.settlementStatus === "SETTLED" && settled?.settlementReference === "E2E-BANK-REF") {
        report.pass("POST /company-finance/incomes/:id/settle settles accrued row");
      } else {
        report.fail("POST /company-finance/incomes/:id/settle settles accrued row", JSON.stringify(settled || {}));
      }

      // idempotent settle
      const settleAgain = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
        BASE + "/incomes/" + accrued.companyIncomeUniqueId + "/settle",
        {},
        authConfig(token),
      ),
    });
      if ((settleAgain.data?.message || "").toLowerCase().includes("already settled")) {
        report.pass("settle is idempotent (no duplicate income row)");
      } else {
        report.fail("settle is idempotent (no duplicate income row)", settleAgain.data?.message);
      }
    }

    // reverse
    const reverseTarget = income;
    if (reverseTarget?.companyIncomeUniqueId) {
      const revRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
        BASE + "/incomes/" + reverseTarget.companyIncomeUniqueId + "/reverse",
        { reason: "E2E reversal test" },
        authConfig(token),
      ),
    });
      if (revRes.data?.data?.settlementStatus === "REVERSED") {
        report.pass("POST /company-finance/incomes/:id/reverse marks row REVERSED");
      } else {
        report.fail("POST /company-finance/incomes/:id/reverse marks row REVERSED", JSON.stringify(revRes.data || {}));
      }
    }

    const incomeList = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(BASE + "/incomes", {
      ...authConfig(token),
      params: { companyUniqueId, sourceType: "MANUAL", limit: 20 },
    }),
    });
    const incomes = incomeList.data?.data || [];
    if (incomes.some((r) => r.companyIncomeUniqueId === accrued?.companyIncomeUniqueId)) {
      report.pass("GET /company-finance/incomes lists created income rows");
    } else {
      report.fail("GET /company-finance/incomes lists created income rows", "accrued row not found");
    }

    // ── Expense update + attachment link ────────────────────────────────────
    if (expense?.companyExpenseUniqueId) {
      const updatedExpenseRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.patch(
        BASE + "/expenses/" + expense.companyExpenseUniqueId,
        {
          amount: 150,
          attachmentUrl: "https://example.com/e2e-receipt.pdf",
        },
        authConfig(token),
      ),
    });
      const updatedExpense = updatedExpenseRes.data?.data;
      if (
        Number(updatedExpense?.amount) === 150 &&
        String(updatedExpense?.attachmentUrl || "").includes("e2e-receipt.pdf")
      ) {
        report.pass("PATCH /company-finance/expenses/:id updates amount and attachment");
      } else {
        report.fail("PATCH /company-finance/expenses/:id updates amount and attachment", JSON.stringify(updatedExpense || {}));
      }
    }

    // ── Expense delete ──────────────────────────────────────────────────────
    const deleteExpenseRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
      BASE + "/expenses",
      {
        companyUniqueId,
        expenseTypeKey: "OTHER",
        amount: 5,
        reference: "E2E-DELETE-" + stamp,
      },
      authConfig(token),
    ),
    });
    const deleteExpense = deleteExpenseRes.data?.data;
    if (deleteExpense?.companyExpenseUniqueId) {
      await axios.delete(
        BASE + "/expenses/" + deleteExpense.companyExpenseUniqueId,
        authConfig(token),
      );
      const afterDelete = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(BASE + "/expenses", {
        ...authConfig(token),
        params: { companyUniqueId, limit: 100 },
      }),
    });
      const stillThere = (afterDelete.data?.data || []).some(
        (row) => row.companyExpenseUniqueId === deleteExpense.companyExpenseUniqueId,
      );
      if (!stillThere) report.pass("DELETE /company-finance/expenses/:id hides the row");
      else report.fail("DELETE /company-finance/expenses/:id hides the row", "row still listed");
    } else {
      report.fail("DELETE /company-finance/expenses/:id hides the row", "could not create temp expense");
    }

    // ── Balance + posting history ────────────────────────────────────────────
    const balanceRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(BASE + "/balance", {
      ...authConfig(token),
      params: { companyUniqueId },
    }),
    });
    if (balanceRes.data?.data?.currency === "ETB") {
      report.pass("GET /company-finance/balance returns the company ledger balance");
    } else {
      report.fail("GET /company-finance/balance returns the company ledger balance", JSON.stringify(balanceRes.data || {}));
    }
    const postingsRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(BASE + "/balance/postings", {
      ...authConfig(token),
      params: { companyUniqueId, limit: 5 },
    }),
    });
    if (Array.isArray(postingsRes.data?.data)) {
      report.pass("GET /company-finance/balance/postings returns posting rows");
    } else {
      report.fail("GET /company-finance/balance/postings returns posting rows", "data is not an array");
    }
    const legacyPostingsRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(BASE + "/balance/daily", {
      ...authConfig(token),
      params: { companyUniqueId, limit: 5 },
    }),
    });
    if (Array.isArray(legacyPostingsRes.data?.data)) {
      report.pass("GET /company-finance/balance/daily legacy alias returns posting rows");
    } else {
      report.fail("GET /company-finance/balance/daily legacy alias returns posting rows", "data is not an array");
    }

    // ── Reports + CSV export ─────────────────────────────────────────────────
    const reportRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(BASE + "/reports/summary", {
      ...authConfig(token),
      params: { companyUniqueId },
    }),
    });
    const summary = reportRes.data?.data?.summary;
    if (summary?.income && summary?.expenses && summary?.vat) {
      report.pass("GET /company-finance/reports/summary returns income/expense/VAT summary");
    } else {
      report.fail("GET /company-finance/reports/summary returns income/expense/VAT summary", JSON.stringify(reportRes.data || {}));
    }
    const csvRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(BASE + "/reports/export", {
      ...authConfig(token),
      params: { companyUniqueId },
      responseType: "text",
    }),
    });
    if (typeof csvRes.data === "string" && csvRes.data.includes("Company finance report")) {
      report.pass("GET /company-finance/reports/export returns CSV");
    } else {
      report.fail("GET /company-finance/reports/export returns CSV", "CSV header missing");
    }

    // ── Audit log + period lock ──────────────────────────────────────────────
    const auditRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(BASE + "/audit-logs", {
      ...authConfig(token),
      params: { companyUniqueId, limit: 5 },
    }),
    });
    if (Array.isArray(auditRes.data?.data)) {
      report.pass("GET /company-finance/audit-logs returns audit rows");
    } else {
      report.fail("GET /company-finance/audit-logs returns audit rows", "data is not an array");
    }
    const lockRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.put(
      BASE + "/period-lock",
      { companyUniqueId, lockedThroughDate: "2000-01-01" },
      authConfig(token),
    ),
    });
    if (String(lockRes.data?.data?.lockedThroughDate || "").startsWith("2000-01-01")) {
      report.pass("PUT /company-finance/period-lock sets a locked-through date");
    } else {
      report.fail("PUT /company-finance/period-lock sets a locked-through date", JSON.stringify(lockRes.data || {}));
    }
    const lockGetRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(BASE + "/period-lock", {
      ...authConfig(token),
      params: { companyUniqueId },
    }),
    });
    const lockedValue = lockGetRes.data?.data?.lockedThroughDate;
    const lockedDay = lockedValue
      ? new Date(lockedValue).toLocaleDateString("en-CA", {
          timeZone: "Africa/Addis_Ababa",
        })
      : "";
    if (lockedDay === "2000-01-01") {
      report.pass("GET /company-finance/period-lock reads the locked-through date");
    } else {
      report.fail("GET /company-finance/period-lock reads the locked-through date", JSON.stringify(lockGetRes.data || {}));
    }
    const unlockRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.put(
      BASE + "/period-lock",
      { companyUniqueId, lockedThroughDate: null },
      authConfig(token),
    ),
    });
    if (!unlockRes.data?.data?.lockedThroughDate) {
      report.pass("PUT /company-finance/period-lock unlocks the period");
    } else {
      report.fail("PUT /company-finance/period-lock unlocks the period", JSON.stringify(unlockRes.data || {}));
    }

    // ── Cash/bank accounts + transfers ───────────────────────────────────────
    const accountsRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(BASE + "/accounts", {
      ...authConfig(token),
      params: { companyUniqueId },
    }),
    });
    const accountRows = accountsRes.data?.data || [];
    if (Array.isArray(accountRows)) {
      report.pass("GET /company-finance/accounts returns an account list");
    } else {
      report.fail("GET /company-finance/accounts returns an account list", "data is not an array");
    }
    const accountRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
      BASE + "/accounts",
      {
        companyUniqueId,
        accountName: "E2E Cash " + stamp,
        accountType: "CASH",
      },
      authConfig(token),
    ),
    });
    const account = accountRes.data?.data;
    if (account?.accountUniqueId) {
      createdAccountIds.push(account.accountUniqueId);
      report.pass("POST /company-finance/accounts creates a cash account");
    } else {
      report.fail("POST /company-finance/accounts creates a cash account", JSON.stringify(accountRes.data || {}));
    }
    // ── Institutions list + per-institution account number rule ─────────────
    const institutionsRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      BASE + "/institutions",
      authConfig(token),
    ),
    });
    const institutions = institutionsRes.data?.data || [];
    const banks = institutions.filter((item) => item.institutionType === "BANK");
    const mobileProviders = institutions.filter(
      (item) => item.institutionType === "MOBILE_MONEY",
    );
    if (banks.length >= 2 && mobileProviders.length >= 1) {
      report.pass(
        "GET /company-finance/institutions returns seeded banks and mobile money providers",
      );
    } else {
      report.fail(
        "GET /company-finance/institutions returns seeded banks and mobile money providers",
        `banks=${banks.length} mobile=${mobileProviders.length} (run schema migrations)`,
      );
    }
    const bankOnlyRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(BASE + "/institutions", {
      ...authConfig(token),
      params: { type: "BANK" },
    }),
    });
    const bankOnly = bankOnlyRes.data?.data || [];
    if (
      bankOnly.length > 0 &&
      bankOnly.every((item) => item.institutionType === "BANK")
    ) {
      report.pass("GET /company-finance/institutions?type=BANK filters banks only");
    } else {
      report.fail(
        "GET /company-finance/institutions?type=BANK filters banks only",
        `got ${bankOnly.length} row(s)`,
      );
    }

    const institutionNumber = "E2E-" + stamp;
    try {
      await axios.post(
        BASE + "/accounts",
        {
          companyUniqueId,
          accountName: "E2E No Bank " + stamp,
          accountNumber: institutionNumber,
          accountType: "BANK",
        },
        authConfig(token),
      );
      report.fail("POST bank account without a bank is rejected", "expected 400");
    } catch (err) {
      if (statusOf(err) === 400) {
        report.guard("POST bank account without a bank is rejected", 400);
      } else {
        report.fail(
          "POST bank account without a bank is rejected",
          "expected 400, got " + statusOf(err) + " " + errMsg(err),
        );
      }
    }
    try {
      await axios.post(
        BASE + "/accounts",
        {
          companyUniqueId,
          accountName: "E2E No Number " + stamp,
          institutionUniqueId: banks[0]?.institutionUniqueId,
          accountType: "BANK",
        },
        authConfig(token),
      );
      report.fail("POST bank account without a number is rejected", "expected 400");
    } catch (err) {
      if (statusOf(err) === 400) {
        report.guard("POST bank account without a number is rejected", 400);
      } else {
        report.fail(
          "POST bank account without a number is rejected",
          "expected 400, got " + statusOf(err) + " " + errMsg(err),
        );
      }
    }

    if (banks.length >= 1) {
      const firstBankRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
        BASE + "/accounts",
        {
          companyUniqueId,
          accountName: "E2E Bank A " + stamp,
          accountNumber: institutionNumber,
          institutionUniqueId: banks[0].institutionUniqueId,
          accountType: "BANK",
        },
        authConfig(token),
      ),
    });
      const firstBank = firstBankRes.data?.data;
      if (firstBank?.accountUniqueId) {
        createdAccountIds.push(firstBank.accountUniqueId);
        if (
          firstBank.institutionUniqueId === banks[0].institutionUniqueId &&
          firstBank.institutionName === banks[0].institutionName
        ) {
          report.pass("POST /company-finance/accounts stores the bank on a BANK account");
        } else {
          report.fail(
            "POST /company-finance/accounts stores the bank on a BANK account",
            JSON.stringify(firstBank),
          );
        }
      } else {
        report.fail(
          "POST /company-finance/accounts stores the bank on a BANK account",
          JSON.stringify(firstBankRes.data || {}),
        );
      }

      // Same account number in the same bank must be rejected.
      try {
        await axios.post(
          BASE + "/accounts",
          {
            companyUniqueId,
            accountName: "E2E Bank Dup " + stamp,
            accountNumber: institutionNumber,
            institutionUniqueId: banks[0].institutionUniqueId,
            accountType: "BANK",
          },
          authConfig(token),
        );
        report.fail(
          "POST duplicate account number in the same bank is rejected",
          "expected 400",
        );
      } catch (err) {
        if (
          statusOf(err) === 400 &&
          errMsg(err).toLowerCase().includes("already exists")
        ) {
          report.pass("POST duplicate account number in the same bank is rejected");
        } else {
          report.fail(
            "POST duplicate account number in the same bank is rejected",
            "expected 400 already exists, got " +
              statusOf(err) +
              " " +
              errMsg(err),
          );
        }
      }

      // Same number in another bank is allowed.
      if (banks.length >= 2) {
        const secondBankRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
          BASE + "/accounts",
          {
            companyUniqueId,
            accountName: "E2E Bank B " + stamp,
            accountNumber: institutionNumber,
            institutionUniqueId: banks[1].institutionUniqueId,
            accountType: "BANK",
          },
          authConfig(token),
        ),
    });
        const secondBank = secondBankRes.data?.data;
        if (secondBank?.accountUniqueId) {
          createdAccountIds.push(secondBank.accountUniqueId);
          report.pass("POST the same account number in another bank is allowed");
        } else {
          report.fail(
            "POST the same account number in another bank is allowed",
            JSON.stringify(secondBankRes.data || {}),
          );
        }
      }

      // A mobile money provider cannot be used for a BANK account.
      if (mobileProviders[0]) {
        try {
          await axios.post(
            BASE + "/accounts",
            {
              companyUniqueId,
              accountName: "E2E Wrong Type " + stamp,
              accountNumber: "E2E-W-" + stamp,
              institutionUniqueId: mobileProviders[0].institutionUniqueId,
              accountType: "BANK",
            },
            authConfig(token),
          );
          report.fail(
            "POST bank account with a mobile money provider is rejected",
            "expected 400",
          );
        } catch (err) {
          if (statusOf(err) === 400) {
            report.guard(
              "POST bank account with a mobile money provider is rejected",
              400,
            );
          } else {
            report.fail(
              "POST bank account with a mobile money provider is rejected",
              "expected 400, got " + statusOf(err) + " " + errMsg(err),
            );
          }
        }

        // Same number as a mobile money account is allowed.
        const mobileRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
          BASE + "/accounts",
          {
            companyUniqueId,
            accountName: "E2E Mobile " + stamp,
            accountNumber: institutionNumber,
            institutionUniqueId: mobileProviders[0].institutionUniqueId,
            accountType: "MOBILE_MONEY",
          },
          authConfig(token),
        ),
    });
        const mobileAccount = mobileRes.data?.data;
        if (mobileAccount?.accountUniqueId) {
          createdAccountIds.push(mobileAccount.accountUniqueId);
          report.pass(
            "POST the same number as a mobile money account is allowed",
          );
        } else {
          report.fail(
            "POST the same number as a mobile money account is allowed",
            JSON.stringify(mobileRes.data || {}),
          );
        }
      }
    }

    const transfersRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(BASE + "/transfers", {
      ...authConfig(token),
      params: { companyUniqueId, limit: 5 },
    }),
    });
    if (Array.isArray(transfersRes.data?.data)) {
      report.pass("GET /company-finance/transfers returns transfer rows");
    } else {
      report.fail("GET /company-finance/transfers returns transfer rows", "data is not an array");
    }
    if (account?.accountUniqueId) {
      try {
        await axios.post(
          BASE + "/transfers",
          {
            companyUniqueId,
            fromAccountUniqueId: account.accountUniqueId,
            toAccountUniqueId: account.accountUniqueId,
            amount: 1,
          },
          authConfig(token),
        );
        report.fail("POST /company-finance/transfers rejects the same source and destination", "expected 400");
      } catch (transferError) {
        if (statusOf(transferError) === 400) {
          report.guard("POST /company-finance/transfers rejects the same source and destination", 400);
        } else {
          report.fail("POST /company-finance/transfers rejects the same source and destination", "expected 400, got " + statusOf(transferError));
        }
      }
    }

    // ── Partial income collection ────────────────────────────────────────────
    const partialRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
      BASE + "/incomes",
      {
        companyUniqueId,
        incomeTypeKey: "OTHER_MINOR_INCOME",
        grossAmount: 200,
        settlementStatus: "ACCRUED",
        receiptNumber: "E2E-PART-" + stamp,
        reference: "E2E-PARTIAL-" + stamp,
        idempotencyKey: "e2e-partial-" + uuidv4(),
      },
      authConfig(token),
    ),
    });
    const partial = partialRes.data?.data;
    if (partial?.companyIncomeUniqueId) {
      createdIncomeIds.push(partial.companyIncomeUniqueId);
      const firstPay = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
        BASE + "/incomes/" + partial.companyIncomeUniqueId + "/settle",
        { amount: 50, settlementReference: "E2E-PART-1" },
        authConfig(token),
      ),
    });
      if (
        Number(firstPay.data?.data?.collectedAmount) === 50 &&
        firstPay.data?.data?.settlementStatus === "ACCRUED"
      ) {
        report.pass("POST /company-finance/incomes/:id/settle records a partial payment");
      } else {
        report.fail("POST /company-finance/incomes/:id/settle records a partial payment", JSON.stringify(firstPay.data || {}));
      }
      const secondPay = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
        BASE + "/incomes/" + partial.companyIncomeUniqueId + "/settle",
        { amount: 150, settlementReference: "E2E-PART-2" },
        authConfig(token),
      ),
    });
      if (secondPay.data?.data?.settlementStatus === "SETTLED") {
        report.pass("POST /company-finance/incomes/:id/settle closes the balance");
      } else {
        report.fail("POST /company-finance/incomes/:id/settle closes the balance", JSON.stringify(secondPay.data || {}));
      }
    } else {
      report.fail("POST /company-finance/incomes/:id/settle records a partial payment", "could not create accrued income");
    }

    // ── Supporter payout status ──────────────────────────────────────────────
    const payoutIncomeRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
      BASE + "/incomes",
      {
        companyUniqueId,
        incomeTypeKey: "SUPPORTER_COMMISSION_DIRECT",
        grossAmount: 1000,
        commissionRatePercent: 1.5,
        vehicleRelation: "SUPPORTER",
        jobSource: "SUPPORTER_DIRECT",
        settlementStatus: "ACCRUED",
        receiptNumber: "E2E-PAYOUT-" + stamp,
        idempotencyKey: "e2e-payout-" + uuidv4(),
      },
      authConfig(token),
    ),
    });
    const payoutIncome = payoutIncomeRes.data?.data;
    if (payoutIncome?.companyIncomeUniqueId) {
      createdIncomeIds.push(payoutIncome.companyIncomeUniqueId);
      const payoutRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
        BASE + "/incomes/" + payoutIncome.companyIncomeUniqueId + "/supporter-payout",
        { reference: "E2E-PAYOUT-" + stamp },
        authConfig(token),
      ),
    });
      if (payoutRes.data?.data?.supporterPayoutStatus === "PAID") {
        report.pass("POST /company-finance/incomes/:id/supporter-payout marks payout PAID");
      } else {
        report.fail("POST /company-finance/incomes/:id/supporter-payout marks payout PAID", JSON.stringify(payoutRes.data || {}));
      }
    } else {
      report.fail("POST /company-finance/incomes/:id/supporter-payout marks payout PAID", "could not create supporter income");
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
    for (const id of createdAccountIds.filter(Boolean)) {
      try { await pool.query("DELETE FROM CompanyFinanceAccount WHERE accountUniqueId = ?", [id]); } catch (cleanupError) { void cleanupError; }
    }
  }
};

module.exports = {
  runCompanyFinanceLedgerTests,
  testCompanyFinanceLedgerAccessControl,
};
