"use strict";

jest.mock("../Middleware/Database.config", () => ({
  pool: { query: jest.fn() },
}));
jest.mock("../Utils/TransactionContext", () => ({
  transactionStorage: { getStore: jest.fn(() => null) },
}));

const { pool } = require("../Middleware/Database.config");
const { getVehicleDrivers } = require("../Services/VehicleDriver.service");

describe("getVehicleDrivers party details", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns vehicle owner and fleet company details with the assignment", async () => {
    const row = {
      vehicleDriverUniqueId: "assignment-1",
      vehicleUniqueId: "vehicle-1",
      driverUserUniqueId: "driver-1",
      driverLinkStatus: "active",
      vehicleOwnerRoleId: 8,
      ownerCompanyName: "Owner Transport",
      ownerCompanyPhone: "+251911111111",
      ownerCompanyEmail: "owner@example.test",
      companyUniqueId: "fleet-1",
      companyName: "Fleet Transport",
      companyPhone: "+251922222222",
    };
    pool.query
      .mockResolvedValueOnce([[row], []])
      .mockResolvedValueOnce([[{ total: 1 }], []]);

    const result = await getVehicleDrivers({
      driverUserUniqueId: "driver-1",
      driverLinkStatus: "active",
    });

    expect(result.data[0]).toMatchObject({
      ownerType: "company",
      ownerFullName: "Owner Transport",
      ownerPhoneNumber: "+251911111111",
      ownerCompanyEmail: "owner@example.test",
      companyUniqueId: "fleet-1",
      companyName: "Fleet Transport",
      companyPhone: "+251922222222",
      assignmentStatus: "active",
    });
    expect(pool.query.mock.calls[0][0]).toContain(
      "LEFT JOIN VehicleOwnership vo",
    );
    expect(pool.query.mock.calls[0][0]).toContain(
      "LEFT JOIN TransportCompany fleetCompany",
    );
  });

  it("uses the individual profile for a driver-owned vehicle", async () => {
    pool.query
      .mockResolvedValueOnce([
        [
          {
            vehicleDriverUniqueId: "assignment-2",
            driverLinkStatus: "active",
            vehicleOwnerRoleId: 2,
            ownerUserFullName: "Driver Owner",
            ownerUserPhoneNumber: "+251933333333",
          },
        ],
        [],
      ])
      .mockResolvedValueOnce([[{ total: 1 }], []]);

    const result = await getVehicleDrivers({ driverUserUniqueId: "driver-2" });

    expect(result.data[0]).toMatchObject({
      ownerType: "driver",
      ownerFullName: "Driver Owner",
      ownerPhoneNumber: "+251933333333",
    });
  });
});
