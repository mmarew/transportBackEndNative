"use strict";

jest.mock("../Services/Vehicle.service", () => ({
  createVehicle: jest.fn(),
  updateVehicle: jest.fn(),
  deleteVehicle: jest.fn(),
  getVehicles: jest.fn(),
  ensureVehicleOwnerUser: jest.fn(),
}));
jest.mock("../Utils/ServerResponder", () => jest.fn());
jest.mock("../Utils/DatabaseTransaction", () => ({
  executeInTransaction: jest.fn(async (callback) => callback()),
}));
jest.mock("../Services/CompanyVehicle.service", () => ({
  assignVehicle: jest.fn(),
}));
jest.mock("../Services/CompanyHelper.service", () => ({
  assertCompanyAccess: jest.fn(),
}));
jest.mock("../Services/DriverCompanyAssociation.service", () => ({
  assertDriverHasNoOtherActiveCompanyAssociation: jest.fn(),
}));

const {
  createVehicle,
  ensureVehicleOwnerUser,
} = require("../Services/Vehicle.service");
const ServerResponder = require("../Utils/ServerResponder");
const { executeInTransaction } = require("../Utils/DatabaseTransaction");
const { assignVehicle } = require("../Services/CompanyVehicle.service");
const { assertCompanyAccess } = require("../Services/CompanyHelper.service");
const {
  assertDriverHasNoOtherActiveCompanyAssociation,
} = require("../Services/DriverCompanyAssociation.service");
const {
  createVehicleController,
} = require("../Controllers/Vehicle.controller");

describe("driver company vehicle registration", () => {
  const user = { userUniqueId: "driver-1", roleId: 2 };
  const body = {
    companyUniqueId: "company-1",
    vehicleTypeUniqueId: "type-1",
    licensePlate: "TEST-1",
    color: "White",
  };
  const res = {};

  beforeEach(() => {
    jest.clearAllMocks();
    executeInTransaction.mockImplementation(async (callback) => callback());
    createVehicle.mockResolvedValue({
      message: "Vehicle created successfully",
      data: { vehicleUniqueId: "vehicle-1" },
    });
    assignVehicle.mockResolvedValue({ message: "Vehicle assigned" });
    ensureVehicleOwnerUser.mockResolvedValue("owner-1");
  });

  test("allows a driver to register their own vehicle into a company fleet", async () => {
    const next = jest.fn();

    await createVehicleController(
      { params: { driverUserUniqueId: "self" }, user, body },
      res,
      next,
    );

    expect(next).not.toHaveBeenCalled();
    expect(executeInTransaction).toHaveBeenCalled();
    expect(createVehicle).toHaveBeenCalledWith(body, user, user.userUniqueId, {
      vehicleOnly: false,
      companyUniqueId: body.companyUniqueId,
      isDriverOwnerOfVehicle: true,
    });
    expect(assignVehicle).toHaveBeenCalledWith({
      companyUniqueId: body.companyUniqueId,
      vehicleUniqueId: "vehicle-1",
      assignmentStartDate: expect.any(String),
      createdByUserUniqueId: user.userUniqueId,
      pendingApproval: true,
    });
    expect(assertCompanyAccess).not.toHaveBeenCalled();
    expect(
      assertDriverHasNoOtherActiveCompanyAssociation,
    ).not.toHaveBeenCalled();
    expect(ServerResponder).toHaveBeenCalled();
  });

  test("keeps driver ownership (isDriverOwnerOfVehicle=true) and pendingApproval=true when driver sends isDriverOwnerOfVehicle=false", async () => {
    const next = jest.fn();
    const companyOwnedBody = { ...body, isDriverOwnerOfVehicle: false };

    await createVehicleController(
      { params: { driverUserUniqueId: "self" }, user, body: companyOwnedBody },
      res,
      next,
    );

    expect(next).not.toHaveBeenCalled();
    expect(createVehicle).toHaveBeenCalledWith(
      companyOwnedBody,
      user,
      user.userUniqueId,
      {
        vehicleOnly: false,
        companyUniqueId: companyOwnedBody.companyUniqueId,
        isDriverOwnerOfVehicle: true,
      },
    );
    expect(assignVehicle).toHaveBeenCalledWith({
      companyUniqueId: companyOwnedBody.companyUniqueId,
      vehicleUniqueId: "vehicle-1",
      assignmentStartDate: expect.any(String),
      createdByUserUniqueId: user.userUniqueId,
      pendingApproval: true,
    });
  });

  test("registers another person as vehicle owner from name and phone", async () => {
    const next = jest.fn();
    const adminUser = { userUniqueId: "company-admin-1", roleId: 7 };
    const ownerBody = {
      ...body,
      isDriverOwnerOfVehicle: false,
      ownerFullName: "Dawit",
      ownerPhoneNumber: "+251911000222",
    };

    await createVehicleController(
      {
        params: { driverUserUniqueId: "driver-1" },
        user: adminUser,
        body: ownerBody,
      },
      res,
      next,
    );

    expect(next).not.toHaveBeenCalled();
    expect(ensureVehicleOwnerUser).toHaveBeenCalledWith({
      fullName: "Dawit",
      phoneNumber: "+251911000222",
      actorUserUniqueId: "company-admin-1",
    });
    expect(createVehicle).toHaveBeenCalledWith(
      ownerBody,
      adminUser,
      "driver-1",
      {
        vehicleOnly: false,
        companyUniqueId: body.companyUniqueId,
        isDriverOwnerOfVehicle: false,
        ownerUserUniqueId: "owner-1",
      },
    );
  });

  test("still rejects a driver trying to register for another driver", async () => {
    const next = jest.fn();

    await createVehicleController(
      {
        params: { driverUserUniqueId: "another-driver" },
        user,
        body,
      },
      res,
      next,
    );

    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Drivers can register vehicles only for themselves",
      }),
    );
    expect(createVehicle).not.toHaveBeenCalled();
    expect(assignVehicle).not.toHaveBeenCalled();
  });
});
