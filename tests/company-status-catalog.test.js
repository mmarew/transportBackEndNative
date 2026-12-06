"use strict";

jest.mock("../Middleware/Database.config", () => ({
  pool: { query: jest.fn() },
}));

const { pool } = require("../Middleware/Database.config");
const {
  updateCompanyStatus,
  deleteCompanyStatus,
} = require("../Services/CompanyStatuses.service");

describe("CompanyStatuses catalog", () => {
  beforeEach(() => {
    pool.query.mockReset();
  });

  test("does not allow renaming the active operational status", async () => {
    pool.query.mockResolvedValueOnce([
      [{ statusId: 1, statusName: "active" }],
      [],
    ]);

    await expect(
      updateCompanyStatus("status-uuid", {
        statusName: "enabled",
        user: { userUniqueId: "admin-uuid" },
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(pool.query).toHaveBeenCalledTimes(1);
  });

  test("does not allow deleting the inactive operational status", async () => {
    pool.query.mockResolvedValueOnce([
      [{ statusId: 2, statusName: "inactive" }],
      [],
    ]);

    await expect(
      deleteCompanyStatus("status-uuid", { userUniqueId: "admin-uuid" }),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(pool.query).toHaveBeenCalledTimes(1);
  });
});
