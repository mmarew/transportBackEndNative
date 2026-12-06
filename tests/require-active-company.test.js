"use strict";

jest.mock("../Services/CompanyStatus.service", () => ({
  syncCompanyStatus: jest.fn(),
}));

const { syncCompanyStatus } = require("../Services/CompanyStatus.service");
const { requireActiveCompany } = require("../Middleware/RequireActiveCompany");

describe("requireActiveCompany", () => {
  beforeEach(() => {
    syncCompanyStatus.mockReset();
  });

  test("allows an active company and attaches its resolved status", async () => {
    const status = {
      status: "active",
      reason: "Active subscription",
    };
    syncCompanyStatus.mockResolvedValue(status);
    const req = {
      body: { companyUniqueId: "company-1" },
      params: {},
      user: { userUniqueId: "user-1" },
    };
    const next = jest.fn();

    await requireActiveCompany(req, {}, next);

    expect(syncCompanyStatus).toHaveBeenCalledWith("company-1", "user-1");
    expect(req.companyStatus).toBe(status);
    expect(next).toHaveBeenCalledWith();
  });

  test("blocks an inactive company with a forbidden error", async () => {
    syncCompanyStatus.mockResolvedValue({
      status: "inactive",
      reason: "Company is currently suspended",
    });
    const next = jest.fn();

    await requireActiveCompany(
      { body: { companyUniqueId: "company-1" }, params: {}, user: {} },
      {},
      next,
    );

    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Company is currently suspended",
        statusCode: 403,
      }),
    );
  });

  test("rejects requests without a company id", async () => {
    const next = jest.fn();

    await requireActiveCompany({ body: {}, params: {}, user: {} }, {}, next);

    expect(syncCompanyStatus).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Company ID is required",
        statusCode: 400,
      }),
    );
  });
});
