"use strict";

const mockQuery = jest.fn();
const mockResolveOwnerUserUniqueIds = jest.fn();
const mockGrantCompanyTrialAtApproval = jest.fn();
const mockSyncCompanyStatus = jest.fn();
const mockGetCompanyStatus = jest.fn();
const mockGetData = jest.fn();

jest.mock("../Services/CompanyHelper.service", () => ({
  db: () => ({ query: mockQuery }),
  paginate: () => ({ page: 1, limit: 10, offset: 0 }),
  resolveOwnerUserUniqueIds: mockResolveOwnerUserUniqueIds,
}));

jest.mock("../CRUD/Read/ReadData", () => ({ getData: mockGetData }));
jest.mock("../Services/CompanyMembership.service", () => ({
  addMember: jest.fn(),
}));
jest.mock("../Utils/TelegramNotifier", () => ({
  sendCompanyCreatedAlert: jest.fn(),
}));
jest.mock("../Utils/CompanyProfileHistory", () => ({
  recordStatusChange: jest.fn(),
  recordProfileChanges: jest.fn(),
}));
jest.mock("../Services/CompanyStatus.service", () => ({
  initializeCompanyStatus: jest.fn(),
  syncCompanyStatus: mockSyncCompanyStatus,
  getCompanyStatus: mockGetCompanyStatus,
}));
jest.mock("../Services/CompanySubscription.service", () => ({
  grantCompanyTrialAtApproval: mockGrantCompanyTrialAtApproval,
}));

const {
  getCompanies,
  approveCompany,
} = require("../Services/TransportCompany.service");

describe("TransportCompany list current status", () => {
  beforeEach(() => {
    mockQuery.mockReset();
    mockResolveOwnerUserUniqueIds.mockResolvedValue({});
    mockGrantCompanyTrialAtApproval.mockReset();
    mockSyncCompanyStatus.mockReset();
    mockGetCompanyStatus.mockReset();
    mockGetData.mockReset();
  });

  test("includes CompanyStatusCurrent while retaining approvalStatus filtering", async () => {
    const company = {
      companyUniqueId: "company-uuid",
      companyCreatedBy: "owner-uuid",
      approvalStatus: "approved",
      currentStatusUniqueId: "current-status-uuid",
      currentStatusId: 1,
      currentStatusName: "active",
      currentStatusDescription: "Active subscription",
      currentStatusVersion: 3,
      currentStatusChangedAt: "2026-12-01T10:00:00.000Z",
    };
    mockQuery.mockImplementation(async (sql) => {
      if (sql.includes("SELECT TransportCompany.*")) {
        return [[company], []];
      }
      if (sql.includes("COUNT(*) AS total")) {
        return [[{ total: 1 }], []];
      }
      if (sql.includes("FROM Users")) {
        return [[], []];
      }
      throw new Error(`Unexpected query: ${sql}`);
    });

    const result = await getCompanies(
      { approvalStatus: "approved" },
      { roleId: 2 },
    );

    expect(mockQuery).toHaveBeenCalledWith(
      expect.stringContaining("LEFT JOIN CompanyStatusCurrent csc"),
      expect.arrayContaining(["approved"]),
    );
    expect(result.data[0].companyStatusCurrent).toEqual({
      companyStatusUniqueId: "current-status-uuid",
      statusId: 1,
      statusName: "active",
      description: "Active subscription",
      currentVersion: 3,
      changedAt: "2026-12-01T10:00:00.000Z",
    });
    expect(result.data[0]).not.toHaveProperty("currentStatusName");
  });

  test("returns null current status for companies with no current row", async () => {
    mockQuery.mockImplementation(async (sql) => {
      if (sql.includes("SELECT TransportCompany.*")) {
        return [[
          {
            companyUniqueId: "company-uuid",
            companyCreatedBy: "owner-uuid",
            currentStatusUniqueId: null,
          },
        ], []];
      }
      if (sql.includes("COUNT(*) AS total")) {
        return [[{ total: 1 }], []];
      }
      if (sql.includes("FROM Users")) {
        return [[], []];
      }
      throw new Error(`Unexpected query: ${sql}`);
    });

    const result = await getCompanies({}, { roleId: 2 });

    expect(result.data[0].companyStatusCurrent).toBeNull();
  });

  test("refreshes stale document statuses when listing companies", async () => {
    mockQuery.mockImplementation(async (sql) => {
      if (sql.includes("SELECT TransportCompany.*")) {
        return [[
          {
            companyUniqueId: "company-uuid",
            companyCreatedBy: "owner-uuid",
            isDeleted: 0,
            approvalStatus: "pending",
            currentStatusUniqueId: "status-current-uuid",
            currentStatusId: 4,
            currentStatusName: "inactive_required_documents_missing",
            currentStatusVersion: 1,
          },
        ], []];
      }
      if (sql.includes("COUNT(*) AS total")) {
        return [[{ total: 1 }], []];
      }
      if (sql.includes("FROM Users")) {
        return [[], []];
      }
      throw new Error(`Unexpected query: ${sql}`);
    });
    mockSyncCompanyStatus.mockResolvedValue({
      status: "inactive_pending_approval",
      reason: "Required company documents are awaiting admin review",
    });
    mockGetCompanyStatus.mockResolvedValue({
      companyStatusUniqueId: "status-current-uuid",
      statusId: 5,
      status: "inactive_pending_approval",
      reason: "Required company documents are awaiting admin review",
      version: 2,
      changedAt: "2026-12-07T00:00:00.000Z",
    });

    const result = await getCompanies({}, { roleId: 2 });

    expect(mockSyncCompanyStatus).toHaveBeenCalledWith(
      "company-uuid",
      "owner-uuid",
    );
    expect(result.data[0].companyStatusCurrent).toMatchObject({
      statusId: 5,
      statusName: "inactive_pending_approval",
    });
  });

  test("grants the free company plan when inactive for lack of subscription or balance", async () => {
    mockQuery.mockImplementation(async (sql) => {
      if (sql.includes("SELECT TransportCompany.*")) {
        return [[
          {
            companyUniqueId: "company-uuid",
            approvalStatus: "approved",
            currentStatusUniqueId: "status-current-uuid",
            currentStatusId: 3,
            currentStatusName: "inactive_no_subscription",
            currentStatusDescription: "No active subscription or balance",
            currentStatusVersion: 1,
          },
        ], []];
      }
      if (sql.includes("COUNT(*) AS total")) {
        return [[{ total: 1 }], []];
      }
      throw new Error(`Unexpected query: ${sql}`);
    });
    mockGrantCompanyTrialAtApproval.mockResolvedValue({ granted: true });
    mockSyncCompanyStatus.mockResolvedValue({ status: "active" });
    mockGetCompanyStatus.mockResolvedValue({
      companyStatusUniqueId: "updated-status-uuid",
      statusId: 1,
      status: "active",
      reason: "Active subscription",
      version: 2,
      changedAt: "2026-12-06T10:00:00.000Z",
    });

    const result = await getCompanies(
      { approvalStatus: "approved" },
      { roleId: 2, userUniqueId: "actor-uuid" },
    );

    expect(mockGrantCompanyTrialAtApproval).toHaveBeenCalledWith(
      "company-uuid",
      "actor-uuid",
    );
    expect(result.data[0].companyStatusCurrent).toMatchObject({
      statusId: 1,
      statusName: "active",
      currentVersion: 2,
    });
  });

  test("does not grant a free plan to an active company because of its numeric status id", async () => {
    mockQuery.mockImplementation(async (sql) => {
      if (sql.includes("SELECT TransportCompany.*")) {
        return [[
          {
            companyUniqueId: "company-uuid",
            approvalStatus: "approved",
            currentStatusUniqueId: "status-current-uuid",
            currentStatusId: 2,
            currentStatusName: "active",
            currentStatusDescription: "Active subscription",
            currentStatusVersion: 2,
          },
        ], []];
      }
      if (sql.includes("COUNT(*) AS total")) {
        return [[{ total: 1 }], []];
      }
      throw new Error(`Unexpected query: ${sql}`);
    });

    await getCompanies(
      { approvalStatus: "approved" },
      { roleId: 2, userUniqueId: "actor-uuid" },
    );

    expect(mockGrantCompanyTrialAtApproval).not.toHaveBeenCalled();
  });

  test("grants the free company plan when approval succeeds", async () => {
    mockGetData.mockResolvedValueOnce([
      { companyUniqueId: "company-uuid", approvalStatus: "pending" },
    ]);
    mockQuery
      .mockResolvedValueOnce([[{ userUniqueId: "owner-uuid" }], []])
      .mockResolvedValueOnce([[], []])
      .mockResolvedValueOnce([[{ memberCount: 1 }], []])
      .mockResolvedValueOnce([{ affectedRows: 1 }, []]);

    await approveCompany(
      "company-uuid",
      "approved",
      undefined,
      "admin-uuid",
    );

    expect(mockGrantCompanyTrialAtApproval).toHaveBeenCalledWith(
      "company-uuid",
      "admin-uuid",
    );
    expect(mockSyncCompanyStatus).toHaveBeenCalledWith(
      "company-uuid",
      "admin-uuid",
    );
  });
});
