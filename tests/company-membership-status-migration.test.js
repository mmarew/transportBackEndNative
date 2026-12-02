"use strict";

jest.mock("../Middleware/Database.config", () => ({
  pool: {},
  config: { database: "testdb" },
}));

const {
  ensureCompanyMembershipStatusColumn,
} = require("../Services/Database/tableManage.service");

describe("CompanyMembership membershipStatus migration", () => {
  test("converts existing boolean values in membership and history tables", async () => {
    const statements = [];
    const connection = {
      query: jest.fn(async (sql) => {
        if (sql.includes("information_schema.columns")) {
          return [[{ columnName: "isActive" }], []];
        }
        statements.push(sql);
        return [{ affectedRows: 0 }, []];
      }),
    };

    await ensureCompanyMembershipStatusColumn(connection);

    expect(statements).toHaveLength(6);
    for (const tableName of ["CompanyMembership", "CompanyMembershipHistory"]) {
      const normalizedStatements = statements.map((sql) =>
        sql.replace(/\s+/g, " "),
      );
      expect(
        normalizedStatements.some((sql) =>
          sql.includes(`ALTER TABLE \`${tableName}\` ADD COLUMN membershipStatus`),
        ),
      ).toBe(true);
      expect(
        normalizedStatements.some((sql) =>
          sql.includes(
            `UPDATE \`${tableName}\` SET membershipStatus = CASE WHEN isActive = 1 THEN 'active' ELSE 'inactive' END`,
          ),
        ),
      ).toBe(true);
      expect(
        normalizedStatements.some((sql) =>
          sql.includes(`ALTER TABLE \`${tableName}\` DROP COLUMN isActive`),
        ),
      ).toBe(true);
    }
  });

  test("does not alter tables already using membershipStatus", async () => {
    const connection = {
      query: jest.fn(async (sql) =>
        sql.includes("information_schema.columns")
          ? [[{ columnName: "membershipStatus" }], []]
          : [{ affectedRows: 0 }, []],
      ),
    };

    await ensureCompanyMembershipStatusColumn(connection);

    expect(connection.query).toHaveBeenCalledTimes(2);
  });

  test("finishes a partially applied migration without adding a duplicate column", async () => {
    const statements = [];
    const connection = {
      query: jest.fn(async (sql, params) => {
        if (sql.includes("information_schema.columns")) {
          const columns =
            params[1] === "CompanyMembership"
              ? [{ columnName: "isActive" }, { columnName: "membershipStatus" }]
              : [{ columnName: "isActive" }];
          return [columns, []];
        }
        statements.push(sql.replace(/\s+/g, " "));
        return [{ affectedRows: 0 }, []];
      }),
    };

    await ensureCompanyMembershipStatusColumn(connection);

    expect(
      statements.some((sql) =>
        sql.includes("ALTER TABLE `CompanyMembership` ADD COLUMN"),
      ),
    ).toBe(false);
    expect(
      statements.some((sql) =>
        sql.includes("UPDATE `CompanyMembership` SET membershipStatus"),
      ),
    ).toBe(true);
    expect(
      statements.some((sql) =>
        sql.includes("ALTER TABLE `CompanyMembership` DROP COLUMN isActive"),
      ),
    ).toBe(true);
  });
});
