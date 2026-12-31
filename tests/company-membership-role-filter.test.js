"use strict";

jest.mock("../Services/CompanyHelper.service", () => {
  const queries = [];
  const executor = {
    // Plain function so Jest's resetMocks does not strip the implementation.
    query: async (sql, params) => {
      queries.push({ sql: sql.replace(/\s+/g, " "), params });
      return sql.includes("COUNT(*)") ? [[{ total: 0 }], []] : [[], []];
    },
  };
  return {
    paginate: () => ({ page: 1, limit: 10, offset: 0 }),
    paginatedQuery: async (baseSql, countSql, params, page, limit, offset) => {
      await executor.query(`${baseSql} LIMIT ? OFFSET ?`, [
        ...params,
        limit,
        offset,
      ]);
      await executor.query(countSql, params);
      return { message: "Query results fetched", data: [], pagination: {} };
    },
    __queries: queries,
  };
});

const {
  getMembers,
} = require("../Services/CompanyMembership.service");
const {
  __queries: queries,
} = require("../Services/CompanyHelper.service");

const COMPANY_ID = "afc51cbd-d5dc-4f8e-b9aa-0010d0d16ae1";
const DRIVER_ROLE_ID = "b7ab7faa-0c76-45e2-a973-ecf4478e9ece";
const OWNER_ROLE_ID = "57898801-e280-4020-9178-f5122fe6bec9";

describe("CompanyMembership.getMembers role filtering", () => {
  beforeEach(() => {
    queries.length = 0;
  });

  test("filters by companyRoleUniqueId in both data and count queries", async () => {
    await getMembers(
      { companyUniqueId: COMPANY_ID, companyRoleUniqueId: DRIVER_ROLE_ID },
      { roleId: 3 },
    );

    expect(queries).toHaveLength(2);
    for (const q of queries) {
      expect(q.sql).toContain("cm.companyRoleUniqueId = ?");
      expect(q.params).toContain(DRIVER_ROLE_ID);
      expect(q.params).toContain(COMPANY_ID);
      expect(q.params).not.toContain(OWNER_ROLE_ID);
    }
  });

  test("filters by companyRoleName and joins CompanyRoles in the count query", async () => {
    await getMembers(
      { companyUniqueId: COMPANY_ID, companyRoleName: "driver" },
      { roleId: 3 },
    );

    expect(queries).toHaveLength(2);
    for (const q of queries) {
      expect(q.sql).toContain("LOWER(cr.companyRoleName) = LOWER(?)");
      expect(q.params).toContain("driver");
    }
    expect(queries[1].sql).toContain(
      "JOIN CompanyRoles cr ON cm.companyRoleUniqueId = cr.companyRoleUniqueId",
    );
  });

  test("keeps legacy membershipRole alias working", async () => {
    await getMembers(
      { companyUniqueId: COMPANY_ID, membershipRole: DRIVER_ROLE_ID },
      { roleId: 3 },
    );

    expect(queries[0].sql).toContain("cm.companyRoleUniqueId = ?");
    expect(queries[0].params).toContain(DRIVER_ROLE_ID);
  });

  test("filters members by search over name, phone and email in both queries", async () => {
    await getMembers(
      { companyUniqueId: COMPANY_ID, companyRoleName: "driver", search: "+251922" },
      { roleId: 7, userUniqueId: "company-admin-1" },
    );

    expect(queries).toHaveLength(2);
    for (const q of queries) {
      expect(q.sql).toContain(
        "(u.fullName LIKE ? OR u.phoneNumber LIKE ? OR u.email LIKE ?)",
      );
      expect(q.params.filter((p) => p === "%+251922%")).toHaveLength(3);
    }
    expect(queries[1].sql).toContain(
      "JOIN Users u ON cm.userUniqueId = u.userUniqueId",
    );
  });
});
