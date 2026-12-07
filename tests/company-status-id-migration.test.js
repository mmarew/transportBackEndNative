"use strict";

const {
  ensureStableCompanyStatusIds,
  resolveLegacyStatusId,
} = require("../Services/Database/companyStatusIdMigration.service");

describe("company status ID migration", () => {
  test.each([
    ["active", "Active subscription", "approved", 1],
    ["inactive", "Company is currently suspended", "approved", 2],
    ["inactive", "No active subscription or balance", "approved", 3],
    ["inactive", "Required documents are missing", "approved", 4],
    ["inactive", "Company registration is pending approval", "pending", 5],
    ["inactive", "Required document rejected", "approved", 6],
    ["inactive", "Required documents expired", "approved", 7],
  ])(
    "maps legacy %s status with reason '%s' and approval %s to stable ID %i",
    (statusName, reason, approvalStatus, expectedStatusId) => {
      expect(
        resolveLegacyStatusId({
          statusId: 2,
          statusName,
          reason,
          approvalStatus,
          offset: 10,
        }),
      ).toBe(expectedStatusId);
    },
  );

  test("preserves custom status references when legacy IDs are shifted", () => {
    expect(
      resolveLegacyStatusId({
        statusId: 4,
        statusName: "custom_review",
        reason: "Manual review",
        approvalStatus: "approved",
        offset: 10,
      }),
    ).toBe(14);
  });

  test("migrates catalog, current, and history rows together", async () => {
    const connection = {
      beginTransaction: jest.fn(),
      commit: jest.fn(),
      rollback: jest.fn(),
      query: jest.fn(async (sql) => {
        if (sql.includes("FROM CompanyStatuses")) {
          return [[
            {
              statusId: 1,
              statusUniqueId: "active-uuid",
              statusName: "active",
              statusDeletedAt: null,
            },
            {
              statusId: 2,
              statusUniqueId: "inactive-uuid",
              statusName: "inactive",
              statusDeletedAt: null,
            },
          ], []];
        }
        if (sql.includes("FROM CompanyStatusCurrent")) {
          return [[
            {
              companyStatusId: 1,
              statusId: 2,
              reason: "No active subscription or balance",
              statusName: "inactive",
              approvalStatus: "approved",
            },
          ], []];
        }
        if (sql.includes("FROM CompanyStatusHistory")) {
          return [[
            {
              companyStatusHistoryId: 1,
              companyUniqueId: "company-uuid",
              statusId: 2,
              oldStatusId: 1,
              reason: "No active subscription or balance",
              statusName: "inactive",
              approvalStatus: "approved",
              changedAt: "2026-01-01",
            },
          ], []];
        }
        return [{ affectedRows: 1 }, []];
      }),
    };

    await ensureStableCompanyStatusIds(connection, "admin-uuid");

    expect(connection.beginTransaction).toHaveBeenCalledTimes(1);
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(connection.rollback).not.toHaveBeenCalled();
    expect(connection.query).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE CompanyStatusCurrent"),
      [3, 1],
    );
    expect(connection.query).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE CompanyStatusHistory"),
      [3, 1, 1],
    );
    expect(connection.query).toHaveBeenLastCalledWith(
      "SET FOREIGN_KEY_CHECKS = 1",
    );
  });
});
