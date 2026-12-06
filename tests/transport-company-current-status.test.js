"use strict";

const mockQuery = jest.fn();
const mockResolveOwnerUserUniqueIds = jest.fn();

jest.mock("../Services/CompanyHelper.service", () => ({
  db: () => ({ query: mockQuery }),
  paginate: () => ({ page: 1, limit: 10, offset: 0 }),
  resolveOwnerUserUniqueIds: mockResolveOwnerUserUniqueIds,
}));

jest.mock("../CRUD/Read/ReadData", () => ({ getData: jest.fn() }));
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
  syncCompanyStatus: jest.fn(),
}));

const { getCompanies } = require("../Services/TransportCompany.service");

describe("TransportCompany list current status", () => {
  beforeEach(() => {
    mockQuery.mockReset();
    mockResolveOwnerUserUniqueIds.mockResolvedValue({});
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
});
