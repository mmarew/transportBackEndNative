"use strict";

// VehicleOwnership.ownerUniqueId holds a TransportCompany.companyUniqueId for
// company-owned vehicles and a Users.userUniqueId for driver / other-individual
// owners. The owner profile must be resolved using the roleId discriminator.

jest.mock("../Middleware/Database.config", () => ({
  pool: { query: jest.fn() },
}));
jest.mock("../Utils/TransactionContext", () => ({
  transactionStorage: { getStore: jest.fn(() => null) },
}));

const { pool } = require("../Middleware/Database.config");
const { getVehicles } = require("../Services/Vehicle.service");

const baseRow = {
  vehicleUniqueId: "vehicle-1",
  licensePlate: "AA-0001",
  vehicleOwnerRoleId: null,
  ownerUserFullName: null,
  ownerUserPhoneNumber: null,
  ownerCompanyName: null,
  ownerCompanyPhone: null,
  ownerCompanyEmail: null,
  driverFullName: null,
  driverPhoneNumber: null,
  VehicleStatusTypeName: "active",
};

const runWithRows = async (rows, query = {}) => {
  pool.query.mockImplementation(async (sql) => {
    if (sql.includes("COUNT(DISTINCT v.vehicleUniqueId)")) {
      return [[{ total: rows.length }], []];
    }
    return [rows, []];
  });
  return getVehicles({ page: 1, limit: 10, ...query });
};

describe("getVehicles owner profile resolution", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("joins Users and TransportCompany by owner role in both queries", async () => {
    const sqlCalls = [];
    pool.query.mockImplementation(async (sql) => {
      sqlCalls.push(sql);
      return sql.includes("COUNT(DISTINCT v.vehicleUniqueId)")
        ? [[{ total: 0 }], []]
        : [[], []];
    });

    await getVehicles({ page: 1, limit: 10, status: "active", search: "Toyota" });
    const [mainSql, countSql] = sqlCalls;

    for (const sql of [mainSql, countSql]) {
      expect(sql).toContain("LEFT JOIN Users ownerUser");
      expect(sql).toContain("LEFT JOIN TransportCompany ownerCompany");
      expect(sql).toContain("vo.roleId = 8");
      expect(sql).toContain("LOWER(vst.VehicleStatusTypeName) = LOWER(?)");
      expect(sql).toContain("ownerCompany.companyName LIKE ?");
    }
  });

  it("shows the company profile when a transport company owns the vehicle", async () => {
    const result = await runWithRows([
      {
        ...baseRow,
        vehicleOwnerRoleId: 8,
        ownerCompanyName: "ABC Transport PLC",
        ownerCompanyPhone: "+251911223344",
        ownerCompanyEmail: "info@abctransport.et",
        driverFullName: "Assigned Driver",
        driverPhoneNumber: "+251911556677",
      },
    ]);

    const row = result.data[0];
    expect(row.ownerType).toBe("company");
    expect(row.ownerFullName).toBe("ABC Transport PLC");
    expect(row.ownerPhoneNumber).toBe("+251911223344");
    expect(row.ownerCompanyEmail).toBe("info@abctransport.et");
    expect(row.driverFullName).toBe("Assigned Driver");
    expect(row.driverPhoneNumber).toBe("+251911556677");
  });

  it("fills the driver columns from the owner when a driver owns the vehicle", async () => {
    const result = await runWithRows([
      {
        ...baseRow,
        vehicleOwnerRoleId: 2,
        ownerUserFullName: "Owner Driver",
        ownerUserPhoneNumber: "+251911111111",
      },
    ]);

    const row = result.data[0];
    expect(row.ownerType).toBe("driver");
    expect(row.ownerFullName).toBe("Owner Driver");
    expect(row.ownerPhoneNumber).toBe("+251911111111");
    expect(row.driverFullName).toBe("Owner Driver");
    expect(row.driverPhoneNumber).toBe("+251911111111");
  });

  it("prefers an active assigned driver over the owner driver fallback", async () => {
    const result = await runWithRows([
      {
        ...baseRow,
        vehicleOwnerRoleId: 2,
        ownerUserFullName: "Owner Driver",
        ownerUserPhoneNumber: "+251911111111",
        driverFullName: "Active Driver",
        driverPhoneNumber: "+251922222222",
      },
    ]);

    const row = result.data[0];
    expect(row.ownerFullName).toBe("Owner Driver");
    expect(row.driverFullName).toBe("Active Driver");
    expect(row.driverPhoneNumber).toBe("+251922222222");
  });

  it("shows the individual owner's profile for other vehicle owners", async () => {
    const result = await runWithRows([
      {
        ...baseRow,
        vehicleOwnerRoleId: 4,
        ownerUserFullName: "Private Owner",
        ownerUserPhoneNumber: "+251933333333",
      },
    ]);

    const row = result.data[0];
    expect(row.ownerType).toBe("otherindividual");
    expect(row.ownerFullName).toBe("Private Owner");
    expect(row.ownerPhoneNumber).toBe("+251933333333");
    expect(row.driverFullName).toBeNull();
    expect(row.driverPhoneNumber).toBeNull();
  });
});
