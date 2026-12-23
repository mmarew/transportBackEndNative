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
