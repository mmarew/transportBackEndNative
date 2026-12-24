"use strict";

const mockQuery = jest.fn();
const mockGetData = jest.fn();
const mockInsertData = jest.fn();

jest.mock("../Middleware/Database.config", () => ({
  pool: { query: (...args) => mockQuery(...args) },
}));
jest.mock("../Utils/TransactionContext", () => ({
  transactionStorage: { getStore: () => ({ query: (...args) => mockQuery(...args) }) },
}));
jest.mock("../Services/DriverCompanyAssociation.service", () => ({
  assertDriverHasNoOtherActiveCompanyAssociation: jest.fn(),
}));
jest.mock("../CRUD/Read/ReadData", () => ({
  getData: (...args) => mockGetData(...args),
  performJoinSelect: jest.fn().mockResolvedValue([]),
}));
jest.mock("../CRUD/Create/CreateData", () => ({
  insertData: (...args) => mockInsertData(...args),
}));
jest.mock("../Services/VehicleOwnership.service", () => ({
  createVehicleOwnership: jest.fn(),
}));
jest.mock("../Services/VehicleStatus.service", () => ({
  recalculateVehicleStatus: jest.fn(),
}));

const { createVehicleDriver } = require("../Services/VehicleDriver.service");
const { createVehicle } = require("../Services/Vehicle.service");
const {
  assertDriverHasNoOtherActiveCompanyAssociation,
} = require("../Services/DriverCompanyAssociation.service");

describe("createVehicleDriver company fleet check", () => {
  const basePayload = {
    vehicleUniqueId: "vehicle-1",
    driverUserUniqueId: "driver-1",
    companyUniqueId: "company-1",
    vehicleDriverCreatedBy: "driver-1",
  };

  beforeEach(() => {
    jest.clearAllMocks();
    assertDriverHasNoOtherActiveCompanyAssociation.mockResolvedValue();
  });

  test("skips CompanyVehicle check when internal options.skipCompanyFleetCheck=true", async () => {
    mockQuery
      .mockResolvedValueOnce([[{ vehicleUniqueId: "vehicle-1", vehicleDeletedAt: null }]])
      .mockResolvedValueOnce([[{ userUniqueId: "driver-1", statusId: 1 }]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);

    const result = await createVehicleDriver(basePayload, {
      skipCompanyFleetCheck: true,
    });

    expect(result.message).toBe("Vehicle driver assigned");
    expect(result.data.vehicleUniqueId).toBe("vehicle-1");
    expect(
      assertDriverHasNoOtherActiveCompanyAssociation,
    ).toHaveBeenCalledWith("driver-1", {
      allowedCompanyUniqueIds: ["company-1"],
      executor: expect.any(Object),
    });
  });

  test("still rejects when CompanyVehicle link is missing and skipCompanyFleetCheck is passed in body data", async () => {
    mockQuery
      .mockResolvedValueOnce([[{ vehicleUniqueId: "vehicle-1", vehicleDeletedAt: null }]])
      .mockResolvedValueOnce([[{ userUniqueId: "driver-1", statusId: 1 }]])
      .mockResolvedValueOnce([[]]);

    await expect(
      createVehicleDriver({ ...basePayload, skipCompanyFleetCheck: true }),
    ).rejects.toMatchObject({
      message: "Vehicle does not belong to this company",
      statusCode: 403,
    });
  });
});

describe("createVehicle active driver vehicle guard", () => {
  const user = { userUniqueId: "driver-1", roleId: 2 };
  const payload = {
    vehicleTypeUniqueId: "type-1",
    licensePlate: "3-1123",
    color: "White",
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  test("rejects registering a new vehicle when driver already has an active vehicle", async () => {
    mockGetData
      // VehicleTypes lookup
      .mockResolvedValueOnce([{ vehicleTypeUniqueId: "type-1" }])
      // Vehicle by licensePlate lookup (not found)
      .mockResolvedValueOnce([])
      // Active VehicleDriver lookup for driver
      .mockResolvedValueOnce([
        { vehicleUniqueId: "existing-vehicle-1", driverUserUniqueId: "driver-1" },
      ]);

    await expect(
      createVehicle(payload, user, "driver-1", { companyUniqueId: "company-1" }),
    ).rejects.toMatchObject({
      message: "Driver already has an active vehicle",
      statusCode: 409,
    });

    expect(mockInsertData).not.toHaveBeenCalled();
  });

  test("keeps same-plate re-submission idempotent without inserting a new vehicle", async () => {
    mockGetData
      .mockResolvedValueOnce([{ vehicleTypeUniqueId: "type-1" }])
      .mockResolvedValueOnce([{ vehicleUniqueId: "existing-vehicle-1" }])
      .mockResolvedValueOnce([
        { vehicleUniqueId: "existing-vehicle-1", driverUserUniqueId: "driver-1" },
      ]);

    const result = await createVehicle(payload, user, "driver-1");

    expect(result).toEqual({
      message: "Vehicle created successfully",
      data: {
        message: "Driver already has an active vehicle",
        vehicleUniqueId: "existing-vehicle-1",
      },
    });
    expect(mockInsertData).not.toHaveBeenCalled();
  });
});
