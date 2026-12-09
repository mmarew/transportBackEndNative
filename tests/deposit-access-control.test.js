"use strict";

// CWE-862 / CWE-639 regression coverage for the deposit surface.
//
// Rules under test:
// - GET /api/finance/userDeposit: platform admins may filter across owners;
//   every other authenticated role is pinned to its own DRIVER deposits.
// - POST /api/finance/userDeposit: the owner, primary key and status are
//   server-side decisions (a driver cannot mass-assign an approved deposit).
// - Company account status is scoped to members of that company.
// - Financial-institution account writes are admin-only, because deposits
//   reference those accounts.

const fs = require("fs");
const path = require("path");

jest.mock("../Services/UserDeposit", () => ({
  createUserDeposit: jest.fn(),
  getUserDeposit: jest.fn(),
  updateUserDepositByUniqueId: jest.fn(),
  deleteUserDepositByUniqueId: jest.fn(),
  initiateSantimPayPaymentService: jest.fn(),
  initiateYagoutPayPaymentService: jest.fn(),
  handleSantimPayWebhookService: jest.fn(),
  handleYagoutPayWebhookService: jest.fn(),
  getSignedTokenService: jest.fn(),
  reconcileSantimPayDeposits: jest.fn(),
}));
jest.mock("../Utils/ServerResponder", () => jest.fn());
jest.mock("../Utils/DatabaseTransaction", () => ({
  executeInTransaction: jest.fn(async (callback) => callback()),
}));
jest.mock("../Utils/CurrentDate", () => ({
  currentDate: () => "2026-01-01T00:00:00.000Z",
}));
jest.mock("../Services/UserSubscription", () => ({}));
jest.mock("../Services/UserBalance.service/UserBalance.get.service", () => ({
  getDriverLastBalanceByUserUniqueId: jest.fn(),
  getuserBalanceByDateRange: jest.fn(),
}));
jest.mock("../Services/PaymentOwner.service", () => ({
  assertCompanyPayerAccess: jest.fn(),
  assertOwnerExists: jest.fn(),
}));
jest.mock("../Services/CompanyHelper.service", () => ({
  assertCompanyAccess: jest.fn(),
}));
jest.mock("../Services/CompanySubscription.service", () => ({
  resolveCompanyAccessStatus: jest.fn(),
}));

const depositService = require("../Services/UserDeposit");
const ServerResponder = require("../Utils/ServerResponder");
const {
  executeInTransaction,
} = require("../Utils/DatabaseTransaction");
const {
  assertCompanyAccess,
} = require("../Services/CompanyHelper.service");
const {
  assertCompanyPayerAccess,
  assertOwnerExists,
} = require("../Services/PaymentOwner.service");
const {
  resolveCompanyAccessStatus,
} = require("../Services/CompanySubscription.service");
const depositController = require("../Controllers/UserDeposit.controller");
const companyFinanceController = require("../Controllers/CompanyFinance.controller");
const { usersRoles } = require("../Utils/ListOfSeedData");
const { getDepositQuery } = require("../Validations/UserDeposit.schema");
const AppError = require("../Utils/AppError");

const ROOT = path.join(__dirname, "..");
const res = {};
const driver = { userUniqueId: "driver-1", roleId: usersRoles.driverRoleId };
const admin = { userUniqueId: "admin-1", roleId: usersRoles.adminRoleId };

const routeBlock = (source, endpoint) => {
  const start = source.indexOf(`EP.ROUTER.${endpoint}`);
  expect(start).toBeGreaterThan(-1);
  return source.slice(start, source.indexOf(");", start) + 2);
};

describe("GET /api/finance/userDeposit owner isolation", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    depositService.getUserDeposit.mockResolvedValue({
      message: "Deposits fetched successfully",
      data: [],
    });
  });

  it("pins a driver to its own DRIVER deposits even when it asks for a company", async () => {
    const next = jest.fn();

    await depositController.getUserDeposit(
      {
        user: driver,
        query: {
          depositStatus: "PENDING",
          ownerType: "COMPANY",
          userUniqueId: "company-1",
          driverUniqueId: "another-driver",
        },
      },
      res,
      next,
    );

    expect(next).not.toHaveBeenCalled();
    expect(depositService.getUserDeposit).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerType: "DRIVER",
        userUniqueId: driver.userUniqueId,
        driverUniqueId: undefined,
        depositStatus: "PENDING",
      }),
    );
    expect(ServerResponder).toHaveBeenCalled();
  });

  it("resolves ?userUniqueId=self to the authenticated driver", async () => {
    await depositController.getUserDeposit(
      { user: driver, query: { userUniqueId: "self" } },
      res,
      jest.fn(),
    );

    expect(depositService.getUserDeposit).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerType: "DRIVER",
        userUniqueId: driver.userUniqueId,
      }),
    );
  });

  it("lets a platform admin read another owner", async () => {
    await depositController.getUserDeposit(
      {
        user: admin,
        query: { ownerType: "COMPANY", userUniqueId: "company-1" },
      },
      res,
      jest.fn(),
    );

    expect(depositService.getUserDeposit).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerType: "COMPANY",
        userUniqueId: "company-1",
      }),
    );
  });

  it("keeps the GET route authenticated but role-open so shippers/companies read only their own rows", () => {
    const source = fs.readFileSync(
      path.join(ROOT, "Routes/finance/UserDeposit.routes.js"),
      "utf8",
    );
    const block = routeBlock(source, "GET_ALL_USER_DEPOSITS");

    expect(block).toContain("verifyTokenOfAxios");
    expect(block).not.toContain("verifyIfUserIsDriver");
  });
});

describe("POST /api/finance/userDeposit mass-assignment guard", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    executeInTransaction.mockImplementation(async (callback) => callback());
    depositService.createUserDeposit.mockResolvedValue({
      message: "Deposit created successfully",
      data: { userDepositUniqueId: "server-generated" },
    });
  });

  it("forces owner + requested status and drops client-chosen id/status", async () => {
    const next = jest.fn();

    await depositController.createUserDeposit(
      {
        user: driver,
        body: {
          depositAmount: 100,
          accountUniqueId: "account-1",
          depositSourceUniqueId: "source-1",
          depositURL: "https://example.test/receipt",
          externalTransactionId: "bank-ref-1",
          // All of the following are attacker-controlled mass assignment.
          depositStatus: "approved",
          userDepositUniqueId: "attacker-chosen-id",
          ownerType: "COMPANY",
          userUniqueId: "victim-company",
          driverUniqueId: "victim-driver",
          depositTime: "1999-01-01T00:00:00.000Z",
        },
      },
      res,
      next,
    );

    expect(next).not.toHaveBeenCalled();
    const payload = depositService.createUserDeposit.mock.calls[0][0];

    expect(payload).not.toHaveProperty("userDepositUniqueId");
    expect(payload).toMatchObject({
      ownerType: "DRIVER",
      userUniqueId: driver.userUniqueId,
      driverUniqueId: driver.userUniqueId,
      userDepositCreatedBy: driver.userUniqueId,
      depositStatus: "requested",
      depositAmount: 100,
      accountUniqueId: "account-1",
      depositSourceUniqueId: "source-1",
      depositURL: "https://example.test/receipt",
      externalTransactionId: "bank-ref-1",
      depositTime: "2026-01-01T00:00:00.000Z",
    });
  });
});

describe("company deposit reconciliation scoping", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    assertCompanyPayerAccess.mockResolvedValue(undefined);
    assertOwnerExists.mockResolvedValue(undefined);
    depositService.reconcileSantimPayDeposits.mockResolvedValue({
      checked: 1,
      updated: 1,
      results: [],
    });
  });

  it("scopes the refresh to the company in the URL", async () => {
    const next = jest.fn();

    await companyFinanceController.reconcileCompanyDeposits(
      {
        user: driver,
        params: { companyUniqueId: "company-1" },
        body: { userDepositUniqueId: "deposit-1" },
      },
      res,
      next,
    );

    expect(next).not.toHaveBeenCalled();
    expect(assertCompanyPayerAccess).toHaveBeenCalledWith(driver, "company-1");
    expect(depositService.reconcileSantimPayDeposits).toHaveBeenCalledWith({
      ownerType: "COMPANY",
      userUniqueId: "company-1",
      userDepositUniqueId: "deposit-1",
    });
    expect(ServerResponder).toHaveBeenCalled();
  });

  it("does not touch a company the caller cannot access", async () => {
    const forbidden = new AppError("Access denied", AppError.FORBIDDEN);
    assertCompanyPayerAccess.mockRejectedValue(forbidden);
    const next = jest.fn();

    await companyFinanceController.reconcileCompanyDeposits(
      { user: driver, params: { companyUniqueId: "company-2" }, body: {} },
      res,
      next,
    );

    expect(next).toHaveBeenCalledWith(forbidden);
    expect(depositService.reconcileSantimPayDeposits).not.toHaveBeenCalled();
  });
});

describe("company account status scoping", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resolveCompanyAccessStatus.mockResolvedValue({
      status: "active",
      canOperate: true,
    });
  });

  it("checks membership before returning balance/subscription", async () => {
    const next = jest.fn();

    await companyFinanceController.getCompanyAccountStatus(
      { user: driver, params: { companyUniqueId: "company-1" } },
      res,
      next,
    );

    expect(assertCompanyAccess).toHaveBeenCalledWith(driver, "company-1");
    expect(resolveCompanyAccessStatus).toHaveBeenCalledWith("company-1");
    expect(next).not.toHaveBeenCalled();
  });

  it("stops when the caller is not a member", async () => {
    const forbidden = new AppError("Access denied", AppError.FORBIDDEN);
    assertCompanyAccess.mockRejectedValue(forbidden);
    const next = jest.fn();

    await companyFinanceController.getCompanyAccountStatus(
      { user: driver, params: { companyUniqueId: "company-2" } },
      res,
      next,
    );

    expect(next).toHaveBeenCalledWith(forbidden);
    expect(resolveCompanyAccessStatus).not.toHaveBeenCalled();
  });
});

describe("GET /api/finance/userDeposit query validation", () => {
  // Mirrors Middleware/Validator.js options.
  const validate = (query) =>
    getDepositQuery.validate(query, {
      abortEarly: false,
      allowUnknown: true,
      stripUnknown: true,
    });

  it("accepts depositSourceLabel and keeps it in the validated query", () => {
    const { error, value } = validate({
      depositStatus: "PENDING",
      depositSourceLabel: "000",
    });

    expect(error).toBeUndefined();
    expect(value.depositSourceLabel).toBe("000");
  });

  it("rejects unknown query keys instead of silently ignoring them", () => {
    const { error } = validate({ depositSourceLabel: "000", notAFilter: "x" });

    expect(error).toBeDefined();
    expect(error.message).toContain("notAFilter");
  });

  it("accepts a comma-separated status list", () => {
    const { error } = validate({ depositStatus: "requested,approved" });
    expect(error).toBeUndefined();
  });

  it.each(["refunded", "requested,refunded", ""])(
    "rejects an invalid depositStatus (%s)",
    (depositStatus) => {
      const { error } = validate({ depositStatus });
      expect(error).toBeDefined();
    },
  );

  it("rejects an unknown sortBy and accepts an allow-listed one", () => {
    expect(validate({ sortBy: "netBalance" }).error).toBeDefined();
    expect(validate({ sortBy: "depositAmount" }).error).toBeUndefined();
  });

  it("accepts the documented date aliases", () => {
    const { error } = validate({
      fromDate: "2026-01-01T00:00:00.000Z",
      toDate: "2026-01-31T00:00:00.000Z",
      createdStart: "2026-01-01T00:00:00.000Z",
    });

    expect(error).toBeUndefined();
  });
});

describe("deposit-adjacent route hardening", () => {
  it("admin-locks financial institution account writes", () => {
    const source = fs.readFileSync(
      path.join(ROOT, "Routes/finance/FinancialInstitutionAccount.routes.js"),
      "utf8",
    );

    for (const endpoint of [
      "CREATE_FINANCIAL_INSTITUTION_ACCOUNT",
      "UPDATE_FINANCIAL_INSTITUTION_ACCOUNT",
      "DELETE_FINANCIAL_INSTITUTION_ACCOUNT",
    ]) {
      const block = routeBlock(source, endpoint);
      expect(block).toContain("verifyIfUserIsAdminOrSupperAdmin");
    }
  });

  it("keeps deposit update/delete admin-only because they move wallet balances", () => {
    const source = fs.readFileSync(
      path.join(ROOT, "Routes/finance/UserDeposit.routes.js"),
      "utf8",
    );

    for (const endpoint of ["UPDATE_USER_DEPOSIT", "DELETE_USER_DEPOSIT"]) {
      const block = routeBlock(source, endpoint);
      expect(block).toContain("verifyIfUserIsAdminOrSupperAdmin");
    }
  });
});
