"use strict";

const mockConnection = { query: jest.fn() };
const mockResolveCompanyAccessStatus = jest.fn();

jest.mock("../Middleware/Database.config", () => ({
  pool: { query: jest.fn() },
}));
jest.mock("../Utils/DatabaseTransaction", () => ({
  executeInTransaction: (callback) => callback(mockConnection),
}));
jest.mock("../Utils/TransactionContext", () => ({
  transactionStorage: { getStore: () => mockConnection },
}));
jest.mock("../Services/CompanySubscription.service", () => ({
  resolveCompanyAccessStatus: mockResolveCompanyAccessStatus,
}));

const { syncCompanyStatus } = require("../Services/CompanyStatus.service");

describe("company status persistence", () => {
  beforeEach(() => {
    mockConnection.query.mockReset();
    mockResolveCompanyAccessStatus.mockReset();
  });

  test("persists document rejection using the stable built-in status ID", async () => {
    mockResolveCompanyAccessStatus.mockResolvedValue({
      status: "documents_rejected",
      canOperate: false,
      reason: "Required company documents were rejected: Business License",
    });
    mockConnection.query.mockImplementation(async (sql, values) => {
      if (sql.includes("SELECT companyUniqueId")) {
        return [[{ companyUniqueId: "company-uuid" }], []];
      }
      if (sql.includes("SELECT statusId FROM CompanyStatuses")) {
        expect(values).toEqual(["inactive_documents_rejected"]);
        return [[{ statusId: 6 }], []];
      }
      if (sql.includes("SELECT companyStatusId, statusId")) {
        return [[], []];
      }
      return [{ affectedRows: 1 }, []];
    });

    await expect(
      syncCompanyStatus("company-uuid", "admin-uuid"),
    ).resolves.toMatchObject({
      status: "inactive_documents_rejected",
      reason: "Required company documents were rejected: Business License",
      changed: true,
    });

    const insertCurrentCall = mockConnection.query.mock.calls.find(([sql]) =>
      sql.includes("INSERT INTO CompanyStatusCurrent"),
    );
    expect(insertCurrentCall[1][2]).toBe(6);
  });

  test("persists documents awaiting review as pending approval status ID 5", async () => {
    mockResolveCompanyAccessStatus.mockResolvedValue({
      status: "documents_pending",
      canOperate: false,
      reason: "Required company documents are awaiting admin review: Business License",
    });
    mockConnection.query.mockImplementation(async (sql, values) => {
      if (sql.includes("SELECT companyUniqueId")) {
        return [[{ companyUniqueId: "company-uuid" }], []];
      }
      if (sql.includes("SELECT statusId FROM CompanyStatuses")) {
        expect(values).toEqual(["inactive_pending_approval"]);
        return [[{ statusId: 5 }], []];
      }
      if (sql.includes("SELECT companyStatusId, statusId")) {
        return [[], []];
      }
      return [{ affectedRows: 1 }, []];
    });

    await expect(
      syncCompanyStatus("company-uuid", "admin-uuid"),
    ).resolves.toMatchObject({
      status: "inactive_pending_approval",
      reason:
        "Required company documents are awaiting admin review: Business License",
      changed: true,
    });

    const insertCurrentCall = mockConnection.query.mock.calls.find(([sql]) =>
      sql.includes("INSERT INTO CompanyStatusCurrent"),
    );
    expect(insertCurrentCall[1][2]).toBe(5);
  });
});
