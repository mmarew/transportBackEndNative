"use strict";

// Regression coverage for the consolidated deposit GET filters that are easy to
// silently drop: depositSourceLabel (joined from DepositSource) and the legacy
// fromDate/toDate date aliases.

jest.mock("../Middleware/Database.config", () => ({
  pool: { query: jest.fn() },
}));
jest.mock("../Utils/TransactionContext", () => ({
  transactionStorage: { getStore: jest.fn(() => null) },
}));

const { pool } = require("../Middleware/Database.config");
const { getUserDeposit } = require("../Services/UserDeposit/read.service");

const run = async (filters) => {
  await getUserDeposit(filters);
  const [mainCall, countCall] = pool.query.mock.calls;
  return {
    mainSql: mainCall[0],
    mainParams: mainCall[1],
    countSql: countCall[0],
    countParams: countCall[1],
  };
};

describe("getUserDeposit depositSourceLabel filter", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    pool.query.mockImplementation(async (sql) => {
      if (sql.includes("COUNT(*)")) {
        return [[{ total: 0 }], []];
      }
      return [[], []];
    });
  });

  it("filters both the page query and the COUNT by the source label", async () => {
    const { mainSql, mainParams, countSql, countParams } = await run({
      ownerType: "DRIVER",
      userUniqueId: "driver-1",
      depositStatus: "PENDING",
      depositSourceLabel: "  SantimPay Automatic Payment  ",
    });

    expect(mainSql).toContain("ds.sourceLabel = ?");
    expect(mainParams).toContain("SantimPay Automatic Payment");
    expect(mainSql).not.toContain("%SantimPay");

    // The COUNT query must join the same table, otherwise MySQL rejects the
    // ds.sourceLabel predicate with "Unknown column".
    expect(countSql).toContain("JOIN DepositSource ds");
    expect(countSql).toContain("ds.sourceLabel = ?");
    expect(countParams).toContain("SantimPay Automatic Payment");
  });

  it("maps fromDate/toDate onto depositTime", async () => {
    const { mainSql, mainParams } = await run({
      ownerType: "DRIVER",
      userUniqueId: "driver-1",
      fromDate: "2026-01-01T00:00:00.000Z",
      toDate: "2026-01-31T23:59:59.000Z",
    });

    expect(mainSql).toContain("dd.depositTime >= ?");
    expect(mainSql).toContain("dd.depositTime <= ?");
    expect(mainParams).toContain("2026-01-01T00:00:00.000Z");
    expect(mainParams).toContain("2026-01-31T23:59:59.000Z");
  });

  it("does not add a label predicate when the filter is absent", async () => {
    const { mainSql } = await run({
      ownerType: "DRIVER",
      userUniqueId: "driver-1",
    });

    expect(mainSql).not.toContain("ds.sourceLabel = ?");
  });
});
