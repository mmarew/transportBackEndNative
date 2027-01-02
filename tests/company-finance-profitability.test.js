"use strict";

const mockQuery = jest.fn();
const mockResolveCompanyUniqueIdForUser = jest.fn();

jest.mock("../Middleware/Database.config", () => ({
  pool: { query: (...args) => mockQuery(...args) },
}));
jest.mock("../Utils/TransactionContext", () => ({
  transactionStorage: { getStore: () => null },
}));
jest.mock("../Services/CompanyFinance/companyFinance.service", () => ({
  resolveCompanyUniqueIdForUser: (...args) =>
    mockResolveCompanyUniqueIdForUser(...args),
}));

const schema = require("../Validations/CompanyFinanceLedger.schema");
const { getFinanceReports } = require("../Services/CompanyFinance/companyFinanceReports.service");

const companyUniqueId = "d6f85a48-0386-4bbf-a267-a2b96535d8bc";
const entityUniqueId = "a83f0b87-ae60-4c50-8b29-78569a9a0de1";
const user = { userUniqueId: "company-user" };

describe("company finance profitability report filtering", () => {
  beforeEach(() => {
    mockQuery.mockReset();
    mockResolveCompanyUniqueIdForUser.mockReset();
    mockResolveCompanyUniqueIdForUser.mockResolvedValue(companyUniqueId);
  });

  test.each([
    ["byVehicle", "vehicleUniqueId", "i.vehicleUniqueId", "e.vehicleUniqueId"],
    ["byDriver", "driverUserUniqueId", "i.driverUserUniqueId", "e.driverUserUniqueId"],
    ["byJourney", "journeyUniqueId", "i.journeyUniqueId", "e.journeyUniqueId"],
  ])(
    "returns only %s profitability and filters by its UUID",
    async (breakdown, idParam, incomeColumn, expenseColumn) => {
      mockQuery
        .mockResolvedValueOnce([[{ id: entityUniqueId, label: "Entity", amount: 125 }], []])
        .mockResolvedValueOnce([[], []]);

      const result = await getFinanceReports(
        {
          companyUniqueId,
          breakdown,
          [idParam]: entityUniqueId,
        },
        user,
      );

      expect(mockQuery).toHaveBeenCalledTimes(2);
      expect(mockQuery.mock.calls[0][0]).toContain(`${incomeColumn} = ?`);
      expect(mockQuery.mock.calls[0][1]).toEqual([companyUniqueId, entityUniqueId]);
      expect(mockQuery.mock.calls[1][0]).toContain(`${expenseColumn} = ?`);
      expect(mockQuery.mock.calls[1][1]).toEqual([companyUniqueId, entityUniqueId]);
      expect(result.data.breakdown).toBe(breakdown);
      expect(Object.keys(result.data.profitability)).toEqual([breakdown]);
      expect(result.data.profitability[breakdown]).toEqual([
        {
          id: entityUniqueId,
          label: "Entity",
          income: 125,
          expenses: 0,
          profit: 125,
        },
      ]);
      expect(result.data.summary).toBeUndefined();
    },
  );

  test("returns all rows for the selected breakdown when no UUID is provided", async () => {
    mockQuery
      .mockResolvedValueOnce([[{ id: entityUniqueId, label: "Entity", amount: 125 }], []])
      .mockResolvedValueOnce([[], []]);

    const result = await getFinanceReports(
      { companyUniqueId, breakdown: "byVehicle" },
      user,
    );

    expect(mockQuery).toHaveBeenCalledTimes(2);
    expect(mockQuery.mock.calls[0][0]).not.toContain("i.vehicleUniqueId = ?");
    expect(mockQuery.mock.calls[0][1]).toEqual([companyUniqueId]);
    expect(result.data.profitability.byVehicle).toHaveLength(1);
  });

  test("filters vehicle profitability by a case-insensitive partial license plate", async () => {
    mockQuery
      .mockResolvedValueOnce([[{ id: entityUniqueId, label: "TRK-0030", amount: 125 }], []])
      .mockResolvedValueOnce([[], []]);

    const result = await getFinanceReports(
      {
        companyUniqueId,
        breakdown: "byVehicle",
        licensePlate: "trk-0030",
      },
      user,
    );

    expect(mockQuery).toHaveBeenCalledTimes(2);
    expect(mockQuery.mock.calls[0][0]).toContain("LOWER(v.licensePlate) LIKE ?");
    expect(mockQuery.mock.calls[0][1]).toEqual([companyUniqueId, "%trk-0030%"]);
    expect(mockQuery.mock.calls[1][0]).toContain("LOWER(v.licensePlate) LIKE ?");
    expect(mockQuery.mock.calls[1][1]).toEqual([companyUniqueId, "%trk-0030%"]);
    expect(result.data.profitability.byVehicle).toHaveLength(1);
    expect(result.data.profitability.byVehicle[0].label).toBe("TRK-0030");
  });

  test("filters driver profitability by case-insensitive name or phone matches", async () => {
    mockQuery
      .mockResolvedValueOnce([[{ id: entityUniqueId, label: "Driver One", amount: 125 }], []])
      .mockResolvedValueOnce([[], []]);

    const result = await getFinanceReports(
      {
        companyUniqueId,
        breakdown: "byDriver",
        driverSearch: "Abebe",
      },
      user,
    );

    expect(mockQuery).toHaveBeenCalledTimes(2);
    expect(mockQuery.mock.calls[0][0]).toContain(
      "LOWER(COALESCE(u.fullName, '')) LIKE ?",
    );
    expect(mockQuery.mock.calls[0][0]).toContain(
      "LOWER(COALESCE(u.phoneNumber, '')) LIKE ?",
    );
    expect(mockQuery.mock.calls[0][1]).toEqual([
      companyUniqueId,
      "%abebe%",
      "%abebe%",
    ]);
    expect(mockQuery.mock.calls[1][1]).toEqual([
      companyUniqueId,
      "%abebe%",
      "%abebe%",
    ]);
    expect(result.data.profitability.byDriver[0].label).toBe("Driver One");
  });

  test.each([
    ["byVehicle", "vehicleUniqueId"],
    ["byDriver", "driverUserUniqueId"],
    ["byJourney", "journeyUniqueId"],
  ])("validates %s entity UUID filters", (breakdown, idParam) => {
    const valid = schema.listReportsQuery.validate({
      companyUniqueId,
      breakdown,
      [idParam]: entityUniqueId,
    });
    const invalid = schema.listReportsQuery.validate({
      companyUniqueId,
      breakdown,
      [idParam]: "not-a-uuid",
    });

    expect(valid.error).toBeUndefined();
    expect(invalid.error).toBeDefined();
  });

  test("accepts license plate search only for the vehicle breakdown", () => {
    const vehicleFilter = schema.listReportsQuery.validate({
      companyUniqueId,
      breakdown: "byVehicle",
      licensePlate: "TRK-0030",
    });
    const driverFilter = schema.listReportsQuery.validate({
      companyUniqueId,
      breakdown: "byDriver",
      licensePlate: "TRK-0030",
    });

    expect(vehicleFilter.error).toBeUndefined();
    expect(driverFilter.error).toBeDefined();
  });

  test("accepts driver search only for the driver breakdown", () => {
    const driverFilter = schema.listReportsQuery.validate({
      companyUniqueId,
      breakdown: "byDriver",
      driverSearch: "Abebe",
    });
    const vehicleFilter = schema.listReportsQuery.validate({
      companyUniqueId,
      breakdown: "byVehicle",
      driverSearch: "Abebe",
    });

    expect(driverFilter.error).toBeUndefined();
    expect(vehicleFilter.error).toBeDefined();
  });
});
