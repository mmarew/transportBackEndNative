"use strict";

jest.mock("../Middleware/Database.config", () => ({
  pool: { query: jest.fn() },
}));

jest.mock("../Services/CompanyStatus.service", () => ({
  getCompanyStatus: jest.fn(),
  syncCompanyStatus: jest.fn(),
}));

const companyStatusManager = require("../Services/CompanyStatus.service");
const {
  getCompanyStatusCurrent,
  refreshCompanyStatus,
} = require("../Services/CompanyStatusCurrent.service");

describe("CompanyStatusCurrent service", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test("returns the current company status", async () => {
    const status = {
      companyUniqueId: "company-uuid",
      status: "active",
      version: 2,
    };
    companyStatusManager.getCompanyStatus.mockResolvedValue(status);

    await expect(getCompanyStatusCurrent("company-uuid")).resolves.toEqual({
      message: "Current company status retrieved",
      data: status,
    });
  });

  test("returns not found when a company has no current status", async () => {
    companyStatusManager.getCompanyStatus.mockResolvedValue(null);

    await expect(getCompanyStatusCurrent("company-uuid")).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  test("refreshes status through the operational eligibility manager", async () => {
    const result = { status: "inactive", reason: "Company is not approved" };
    companyStatusManager.syncCompanyStatus.mockResolvedValue(result);

    await expect(
      refreshCompanyStatus("company-uuid", "admin-uuid"),
    ).resolves.toBe(result);
    expect(companyStatusManager.syncCompanyStatus).toHaveBeenCalledWith(
      "company-uuid",
      "admin-uuid",
    );
  });
});
