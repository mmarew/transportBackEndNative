"use strict";

jest.mock("../Middleware/Database.config", () => ({
  pool: { query: jest.fn() },
  config: {},
}));

const {
  companyExpenseTypeList,
  companyIncomeTypeList,
  usersRoles,
  companyRoles,
} = require("../Utils/ListOfSeedData");
const ddl = require("../Database/schema/25_company_finance");
const schemaIndex = require("../Database/schema/index");
const {
  computeCompanyIncome,
  settleCompanyIncome,
  reverseCompanyIncome,
} = require("../Services/CompanyFinance/companyFinance.service");
const { pool } = require("../Middleware/Database.config");
const validation = require("../Validations/CompanyFinanceLedger.schema");
const { COMPANY_FINANCE_LEDGER_ENDPOINTS } = require("../Routes/EndPoints/companyFinanceLedger.endpoints");
const routesSource = require("fs").readFileSync(
  require("path").join(__dirname, "..", "Routes", "index.js"),
  "utf8",
);
const tableManageSource = require("fs").readFileSync(
  require("path").join(__dirname, "..", "Services", "Database", "tableManage.service.js"),
  "utf8",
);

describe("company finance seed data", () => {
  test("expense types have stable unique IDs and keys", () => {
    expect(companyExpenseTypeList.length).toBeGreaterThanOrEqual(20);
    expect(new Set(companyExpenseTypeList.map((t) => t.expenseTypeKey)).size).toBe(
      companyExpenseTypeList.length,
    );
    expect(new Set(companyExpenseTypeList.map((t) => t.companyExpenseTypeUniqueId)).size).toBe(
      companyExpenseTypeList.length,
    );
    for (const type of companyExpenseTypeList) {
      expect(type).toEqual(
        expect.objectContaining({
          companyExpenseTypeUniqueId: expect.any(String),
          expenseTypeKey: expect.any(String),
          expenseTypeName: expect.any(String),
        }),
      );
    }
  });

  test("income types carry 100% / 3% / 1.5% plus fee categories", () => {
    const keys = companyIncomeTypeList.map((t) => t.incomeTypeKey);
    expect(keys).toEqual(
      expect.arrayContaining([
        "TRANSPORT_OWN_VEHICLE",
        "SUPPORTER_COMMISSION_COMPANY_ASSIGNED",
        "SUPPORTER_COMMISSION_DIRECT",
        "DJIBOUTY_ENTRANCE_FEE",
        "NEW_SUPPORTER_ENTRANCE_FEE",
        "SUPPORTER_AGREEMENT_FEE",
        "OTHER_MINOR_INCOME",
      ]),
    );
    expect(new Set(companyIncomeTypeList.map((t) => t.companyIncomeTypeUniqueId)).size).toBe(
      companyIncomeTypeList.length,
    );
  });
});

describe("company finance schema", () => {
  test("company expenses and incomes require their type FK", () => {
    expect(ddl).toContain("companyExpenseTypeUniqueId VARCHAR(36) NOT NULL");
    expect(ddl).toContain(
      "CONSTRAINT fk_company_expense_type FOREIGN KEY (companyExpenseTypeUniqueId) REFERENCES CompanyExpenseType(companyExpenseTypeUniqueId)",
    );
    expect(ddl).toContain("companyIncomeTypeUniqueId VARCHAR(36) NOT NULL");
    expect(ddl).toContain(
      "CONSTRAINT fk_company_income_type FOREIGN KEY (companyIncomeTypeUniqueId) REFERENCES CompanyIncomeType(companyIncomeTypeUniqueId)",
    );
  });

  test("company income tracks accrual/settlement and links JourneyPayments without duplicates", () => {
    expect(ddl).toContain("settlementStatus ENUM('ACCRUED','SETTLED','REVERSED') NOT NULL DEFAULT 'ACCRUED'");
    expect(ddl).toContain("paymentUniqueId VARCHAR(36) NULL");
    expect(ddl).toContain("settledAt DATETIME NULL");
    expect(ddl).toContain("settlementReference VARCHAR(120) NULL");
    expect(ddl).toContain(
      "CONSTRAINT fk_company_income_payment FOREIGN KEY (paymentUniqueId) REFERENCES JourneyPayments(paymentUniqueId)",
    );
  });

  test("schema slice is registered and migration is wired for existing deployments", () => {
    expect(schemaIndex).toContain(ddl);
    expect(tableManageSource).toContain("ensureCompanyFinanceTables(adminConnection)");
    expect(tableManageSource).toContain("ensureCompanyIncomeSettlementColumns(connection)");
    expect(routesSource).toContain(COMPANY_FINANCE_LEDGER_ENDPOINTS.MOUNT);
  });
});

describe("computeCompanyIncome — internal settlement only", () => {
  const companyId = "company-1";

  test("company-owned vehicle yields 100% to the company", () => {
    expect(
      computeCompanyIncome({
        grossAmount: 1000,
        companyUniqueId: companyId,
        ownership: { roleId: usersRoles.companyRoleId, ownerUniqueId: companyId },
        fleetCompanyUniqueId: companyId,
        assignmentCompanyUniqueId: null,
      }),
    ).toMatchObject({
      vehicleRelation: "OWN",
      commissionRatePercent: 100,
      companyIncomeAmount: 1000,
      supporterPayoutAmount: 0,
      incomeTypeKey: "TRANSPORT_OWN_VEHICLE",
    });
  });

  test("supporter vehicle on company-assigned job yields 3% / 97%", () => {
    expect(
      computeCompanyIncome({
        grossAmount: 1000,
        companyUniqueId: companyId,
        ownership: { roleId: usersRoles.vehicleOwnerRoleId, ownerUniqueId: "driver-1" },
        fleetCompanyUniqueId: companyId,
        assignmentCompanyUniqueId: companyId,
      }),
    ).toMatchObject({
      vehicleRelation: "SUPPORTER",
      jobSource: "COMPANY_ASSIGNED",
      commissionRatePercent: 3,
      companyIncomeAmount: 30,
      supporterPayoutAmount: 970,
      incomeTypeKey: "SUPPORTER_COMMISSION_COMPANY_ASSIGNED",
    });
  });

  test("supporter direct job yields 1.5% / 98.5%", () => {
    expect(
      computeCompanyIncome({
        grossAmount: 1000,
        companyUniqueId: companyId,
        ownership: { roleId: usersRoles.driverRoleId, ownerUniqueId: "driver-1" },
        fleetCompanyUniqueId: companyId,
        assignmentCompanyUniqueId: null,
      }),
    ).toMatchObject({
      vehicleRelation: "SUPPORTER",
      jobSource: "SUPPORTER_DIRECT",
      commissionRatePercent: 1.5,
      companyIncomeAmount: 15,
      supporterPayoutAmount: 985,
      incomeTypeKey: "SUPPORTER_COMMISSION_DIRECT",
    });
  });

  test("vehicle outside this company's fleet yields no company income", () => {
    expect(
      computeCompanyIncome({
        grossAmount: 1000,
        companyUniqueId: companyId,
        ownership: { roleId: usersRoles.driverRoleId, ownerUniqueId: "driver-1" },
        fleetCompanyUniqueId: null,
        assignmentCompanyUniqueId: null,
      }),
    ).toBeNull();
  });
});

describe("company finance ledger validation", () => {
  test("expense type is mandatory", () => {
    expect(validation.createExpense.validate({ amount: 250 }).error).toBeDefined();
    expect(
      validation.createExpense.validate({ amount: 250, expenseTypeKey: "FUEL_OWN_VEHICLE" })
        .error,
    ).toBeUndefined();
  });

  test("income type and gross amount are mandatory", () => {
    expect(validation.createIncome.validate({ grossAmount: 100 }).error).toBeDefined();
    expect(
      validation.createIncome.validate({
        grossAmount: 100,
        incomeTypeKey: "OTHER_MINOR_INCOME",
      }).error,
    ).toBeUndefined();
  });

  test("manual income defaults to SETTLED and supports accrual/payment linkage fields", () => {
    const { error, value } = validation.createIncome.validate({
      grossAmount: 100,
      incomeTypeKey: "OTHER_MINOR_INCOME",
      paymentUniqueId: "11111111-1111-4111-8111-111111111111",
    });
    expect(error).toBeUndefined();
    expect(value.settlementStatus).toBe("SETTLED");
    expect(value.paymentUniqueId).toBe("11111111-1111-4111-8111-111111111111");
  });

  test("settle/reverse schemas enforce ids and reason", () => {
    expect(validation.incomeParams.validate({}).error).toBeDefined();
    expect(
      validation.settleIncome.validate({
        paymentUniqueId: "11111111-1111-4111-8111-111111111111",
      }).error,
    ).toBeUndefined();
    expect(validation.reverseIncome.validate({}).error).toBeDefined();
    expect(
      validation.reverseIncome.validate({ reason: "Journey voided" }).error,
    ).toBeUndefined();
  });
});

describe("settle/reverse service guards", () => {
  beforeEach(() => {
    pool.query.mockReset();
  });

  test("settleCompanyIncome links payment without creating a duplicate row", async () => {
    const row = {
      companyIncomeUniqueId: "inc-1",
      companyUniqueId: "co-1",
      settlementStatus: "ACCRUED",
      paymentUniqueId: null,
      settlementReference: null,
    };
    pool.query
      .mockResolvedValueOnce([[row]]) // getCompanyIncomeRow
      .mockResolvedValueOnce([[{ companyRoleUniqueId: companyRoles.ownerUniqueId }]]) // access check
      .mockResolvedValueOnce([{ affectedRows: 1 }]) // update
      .mockResolvedValueOnce([[{ ...row, settlementStatus: "SETTLED", paymentUniqueId: "pay-1" }]]); // reload

    const result = await settleCompanyIncome(
      "inc-1",
      { paymentUniqueId: "pay-1", settlementReference: "BANK-REF" },
      { roleId: 7, userUniqueId: "admin-1" },
    );

    expect(result.message).toBe("Company income settled");
    expect(result.data.settlementStatus).toBe("SETTLED");
    const updateSql = pool.query.mock.calls[2][0];
    expect(updateSql).toContain("UPDATE CompanyIncome");
    expect(updateSql).toContain("paymentUniqueId");
  });

  test("reverseCompanyIncome marks row as REVERSED", async () => {
    const row = {
      companyIncomeUniqueId: "inc-1",
      companyUniqueId: "co-1",
      settlementStatus: "SETTLED",
    };
    pool.query
      .mockResolvedValueOnce([[row]]) // getCompanyIncomeRow
      .mockResolvedValueOnce([[{ companyRoleUniqueId: companyRoles.ownerUniqueId }]]) // access
      .mockResolvedValueOnce([{ affectedRows: 1 }]) // update
      .mockResolvedValueOnce([[{ ...row, settlementStatus: "REVERSED" }]]);

    const result = await reverseCompanyIncome(
      "inc-1",
      { reason: "Payment reversed" },
      { roleId: 7, userUniqueId: "admin-1" },
    );

    expect(result.message).toBe("Company income reversed");
    expect(result.data.settlementStatus).toBe("REVERSED");
  });
});

describe("expense/income CRUD additions", () => {
  const {
    updateExpense,
    deleteExpense,
    updateManualIncome,
  } = require("../Services/CompanyFinance/companyFinance.service");
  const expenseRoutesSource = require("fs").readFileSync(
    require("path").join(__dirname, "..", "Routes", "CompanyFinanceLedger.routes.js"),
    "utf8",
  );

  beforeEach(() => {
    pool.query.mockReset();
  });

  test("new endpoints are registered and use strict schemas", () => {
    expect(COMPANY_FINANCE_LEDGER_ENDPOINTS.ROUTER.UPDATE_EXPENSE).toBe(
      "/expenses/:companyExpenseUniqueId",
    );
    expect(COMPANY_FINANCE_LEDGER_ENDPOINTS.ROUTER.DELETE_EXPENSE).toBe(
      "/expenses/:companyExpenseUniqueId",
    );
    expect(COMPANY_FINANCE_LEDGER_ENDPOINTS.ROUTER.UPDATE_INCOME).toBe(
      "/incomes/:companyIncomeUniqueId",
    );
    expect(expenseRoutesSource).toContain("EP.ROUTER.UPDATE_EXPENSE");
    expect(expenseRoutesSource).toContain("EP.ROUTER.DELETE_EXPENSE");
    expect(expenseRoutesSource).toContain("EP.ROUTER.UPDATE_INCOME");

    expect(validation.expenseParams.validate({}).error).toBeDefined();
    expect(
      validation.expenseParams.validate({
        companyExpenseUniqueId: "11111111-1111-4111-8111-111111111111",
      }).error,
    ).toBeUndefined();
    expect(validation.updateExpense.validate({}).error).toBeDefined();
    expect(
      validation.updateExpense.validate({ amount: 50, extra: true }).error,
    ).toBeDefined();
    expect(validation.updateExpense.validate({ amount: 50 }).error).toBeUndefined();
    expect(validation.updateManualIncome.validate({}).error).toBeDefined();
    expect(
      validation.updateManualIncome.validate({ grossAmount: 200 }).error,
    ).toBeUndefined();
    expect(
      validation.updateManualIncome.validate({ settlementStatus: "SETTLED" }).error,
    ).toBeDefined();
  });

  test("deleteExpense soft-deletes and reverses the balance posting", async () => {
    const row = {
      companyExpenseUniqueId: "exp-1",
      companyUniqueId: "co-1",
      amount: "100.00",
    };
    pool.query
      .mockResolvedValueOnce([[row]]) // getExpenseRow
      .mockResolvedValueOnce([[{ companyRoleUniqueId: companyRoles.ownerUniqueId }]]) // access
      .mockResolvedValueOnce([
        [
          {
            amount: "-100.00",
            balanceDate: "2026-12-01",
            sourceDate: "2026-12-01",
          },
        ],
      ]) // original posting
      .mockResolvedValueOnce([{ affectedRows: 1 }]) // soft delete update
      .mockResolvedValueOnce([[]]) // FOR UPDATE lock
      .mockResolvedValueOnce([[]]) // existing reversal lookup
      .mockResolvedValueOnce([[{ closingBalance: "200.00" }]]) // latest closing
      .mockResolvedValueOnce([{ affectedRows: 1 }]); // insert reversal

    const result = await deleteExpense("exp-1", {
      roleId: 7,
      userUniqueId: "user-1",
    });

    expect(result.message).toBe("Company expense deleted");
    const updateSql = pool.query.mock.calls[3][0];
    expect(updateSql).toContain("UPDATE CompanyExpense");
    expect(updateSql).toContain("deletedAt");
    const insertSql = pool.query.mock.calls[7][0];
    expect(insertSql).toContain("INSERT IGNORE INTO CompanyBalancePosting");
    const insertParams = pool.query.mock.calls[7][1];
    expect(insertParams[2]).toBe("REVERSAL"); // sourceType
    expect(insertParams[3]).toBe("exp-1:reversal"); // sourceUniqueId
    expect(insertParams[5]).toBe(100); // reversal amount
  });

  test("updateExpense posts a correction pair when amount changes", async () => {
    const row = {
      companyExpenseUniqueId: "exp-1",
      companyUniqueId: "co-1",
      companyExpenseTypeUniqueId: "type-1",
      amount: "100.00",
      currency: "ETB",
      expenseDate: "2026-12-01 10:00:00",
      vehicleUniqueId: null,
      driverUserUniqueId: null,
      journeyUniqueId: null,
      reference: null,
      note: null,
    };
    pool.query
      .mockResolvedValueOnce([[row]]) // getExpenseRow
      .mockResolvedValueOnce([[{ companyRoleUniqueId: companyRoles.managerUniqueId }]]) // access
      .mockResolvedValueOnce([{ affectedRows: 1 }]) // UPDATE CompanyExpense
      .mockResolvedValueOnce([
        [
          {
            amount: "-100.00",
            balanceDate: "2026-12-01",
            sourceDate: "2026-12-01",
          },
        ],
      ]) // original posting
      .mockResolvedValueOnce([[{ total: 0 }]]) // adjustment sequence
      .mockResolvedValueOnce([[]]) // FOR UPDATE reversal
      .mockResolvedValueOnce([[]]) // existing reversal
      .mockResolvedValueOnce([[{ closingBalance: "500.00" }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }]) // insert reversal
      .mockResolvedValueOnce([[]]) // FOR UPDATE new expense
      .mockResolvedValueOnce([[]]) // existing new
      .mockResolvedValueOnce([[{ closingBalance: "400.00" }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }]) // insert new expense
      .mockResolvedValueOnce([[{ ...row, amount: "150.00" }]]); // reload select

    const result = await updateExpense(
      "exp-1",
      { amount: 150 },
      { roleId: 7, userUniqueId: "user-1" },
    );

    expect(result.message).toBe("Company expense updated");
    const reversalCall = pool.query.mock.calls.find(
      (call) =>
        String(call[0]).includes("INSERT IGNORE INTO CompanyBalancePosting") &&
        call[1][2] === "REVERSAL",
    );
    const newCall = pool.query.mock.calls.find(
      (call) =>
        String(call[0]).includes("INSERT IGNORE INTO CompanyBalancePosting") &&
        call[1][2] === "EXPENSE",
    );
    expect(reversalCall[1][3]).toBe("exp-1:adjust:1:reversal");
    expect(reversalCall[1][5]).toBe(100);
    expect(newCall[1][3]).toBe("exp-1:adjust:1:new");
    expect(newCall[1][5]).toBe(-150);
  });

  test("updateExpense rejects a non-manager company member", async () => {
    const row = {
      companyExpenseUniqueId: "exp-1",
      companyUniqueId: "co-1",
      amount: "100.00",
    };
    pool.query
      .mockResolvedValueOnce([[row]])
      .mockResolvedValueOnce([[{ companyRoleUniqueId: companyRoles.dispatcherUniqueId }]]);

    await expect(
      updateExpense("exp-1", { amount: 150 }, { roleId: 7, userUniqueId: "user-1" }),
    ).rejects.toThrow("Access denied for this company");
  });

  test("updateManualIncome rejects journey and settled rows", async () => {
    pool.query
      .mockResolvedValueOnce([
        [
          {
            companyIncomeUniqueId: "inc-1",
            companyUniqueId: "co-1",
            sourceType: "JOURNEY_SETTLEMENT",
            settlementStatus: "ACCRUED",
          },
        ],
      ])
      .mockResolvedValueOnce([[{ companyRoleUniqueId: companyRoles.ownerUniqueId }]]);

    await expect(
      updateManualIncome("inc-1", { grossAmount: 50 }, { roleId: 7, userUniqueId: "u-1" }),
    ).rejects.toThrow("Only manual company income can be edited");

    pool.query
      .mockResolvedValueOnce([
        [
          {
            companyIncomeUniqueId: "inc-2",
            companyUniqueId: "co-1",
            sourceType: "MANUAL",
            settlementStatus: "SETTLED",
          },
        ],
      ])
      .mockResolvedValueOnce([[{ companyRoleUniqueId: companyRoles.ownerUniqueId }]]);

    await expect(
      updateManualIncome("inc-2", { grossAmount: 50 }, { roleId: 7, userUniqueId: "u-1" }),
    ).rejects.toThrow("Only ACCRUED company income can be edited");
  });

  test("updateManualIncome updates an ACCRUED manual row and follows gross amount", async () => {
    const row = {
      companyIncomeUniqueId: "inc-3",
      companyUniqueId: "co-1",
      companyIncomeTypeUniqueId: "type-1",
      sourceType: "MANUAL",
      settlementStatus: "ACCRUED",
      grossAmount: "100.00",
      companyIncomeAmount: "100.00",
      supporterPayoutAmount: null,
      commissionRatePercent: null,
      vehicleRelation: "UNKNOWN",
      jobSource: "MANUAL",
      currency: "ETB",
      incomeDate: "2026-12-01 10:00:00",
      vehicleUniqueId: null,
      driverUserUniqueId: null,
      journeyUniqueId: null,
      reference: null,
      note: null,
    };
    pool.query
      .mockResolvedValueOnce([[row]])
      .mockResolvedValueOnce([[{ companyRoleUniqueId: companyRoles.ownerUniqueId }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([[{ ...row, grossAmount: "250.00", companyIncomeAmount: "250.00" }]]);

    const result = await updateManualIncome(
      "inc-3",
      { grossAmount: 250, reference: "INV-2" },
      { roleId: 7, userUniqueId: "u-1" },
    );

    expect(result.message).toBe("Company income updated");
    const updateSql = pool.query.mock.calls[2][0];
    expect(updateSql).toContain("UPDATE CompanyIncome");
    expect(updateSql).toContain("settlementStatus = 'ACCRUED'");
    const params = pool.query.mock.calls[2][1];
    expect(params[1]).toBe(250); // grossAmount
    expect(params[2]).toBe(250); // companyIncomeAmount follows gross
    expect(params[12]).toBe("INV-2"); // reference
  });

  test("receipt list query accepts fromDate/toDate and rejects unknown keys", () => {
    const receiptSchema = require("../Validations/Receipts.schema");
    const ok = receiptSchema.listReceiptsQuery.validate({
      fromDate: "2026-12-01",
      toDate: "2026-12-31T23:59:59Z",
      receiptStatus: "issued",
    });
    expect(ok.error).toBeUndefined();
    const bad = receiptSchema.listReceiptsQuery.validate({ createdFrom: "2026-12-01" });
    expect(bad.error).toBeDefined();
  });
});
