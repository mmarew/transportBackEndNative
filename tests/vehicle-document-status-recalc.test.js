"use strict";

jest.mock("../CRUD/Create/CreateData", () => ({
  insertData: jest.fn(),
}));
jest.mock("../CRUD/Read/ReadData", () => ({
  getData: jest.fn(),
}));
jest.mock("../Middleware/Database.config", () => ({
  pool: { query: jest.fn() },
}));
jest.mock("../Utils/TransactionContext", () => {
  const executor = { query: jest.fn() };
  return {
    transactionStorage: {
      getStore: jest.fn(() => executor),
      run: jest.fn((_value, callback) => callback()),
    },
    __executor: executor,
  };
});
jest.mock("../Utils/logger", () => ({
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
}));
jest.mock("../Services/Account", () => ({
  accountStatus: jest.fn(async () => ({ status: 5 })),
}));
jest.mock("../Services/VehicleStatus.service", () => ({
  recalculateVehicleStatus: jest.fn(async () => ({ statusId: 7 })),
}));
jest.mock("../Services/AttachedDocuments/update.service", () => ({
  resolveRecalcTargets: jest.fn(),
  enqueueRecalc: jest.fn((_key, fn) => fn()),
}));

const { insertData } = require("../CRUD/Create/CreateData");
const { getData } = require("../CRUD/Read/ReadData");
const { transactionStorage } = require("../Utils/TransactionContext");
const { accountStatus } = require("../Services/Account");
const { recalculateVehicleStatus } = require("../Services/VehicleStatus.service");
const {
  resolveRecalcTargets,
  enqueueRecalc,
} = require("../Services/AttachedDocuments/update.service");
const {
  createAttachedDocument,
} = require("../Services/AttachedDocuments/create.service");

const flushRecalc = async () => {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
};

describe("vehicle document upload recalculates driver status", () => {
  beforeEach(() => {
    getData.mockResolvedValue([]);
    insertData.mockResolvedValue({ affectedRows: 1 });
    transactionStorage.run.mockImplementation((_value, callback) => callback());
    enqueueRecalc.mockImplementation((_key, fn) => fn());
    resolveRecalcTargets.mockResolvedValue([
      { ownerUserUniqueId: "driver-1", roleId: 2 },
    ]);
  });

  test("recalculates the active driver after uploading a vehicle document", async () => {
    await createAttachedDocument({
      ownerType: "vehicle",
      ownerUniqueId: "vehicle-1",
      documentTypeId: 3,
      roleId: 9,
      uploadedByUserId: "company-admin-1",
    });
    await flushRecalc();

    expect(recalculateVehicleStatus).toHaveBeenCalledWith("vehicle-1", {
      actorUserUniqueId: "company-admin-1",
    });
    expect(resolveRecalcTargets).toHaveBeenCalledWith({
      ownerType: "vehicle",
      ownerUniqueId: "vehicle-1",
      roleId: 9,
      documentTypeId: 3,
    });
    expect(enqueueRecalc).toHaveBeenCalledWith(
      "driver-1",
      expect.any(Function),
    );
    expect(accountStatus).toHaveBeenCalledWith({
      ownerUserUniqueId: "driver-1",
      body: { roleId: 2 },
    });
  });

  test("also recalculates when the vehicle document already exists", async () => {
    getData.mockResolvedValue([{ attachedDocumentUniqueId: 75 }]);

    await createAttachedDocument({
      ownerType: "vehicle",
      ownerUniqueId: "vehicle-1",
      documentTypeId: 3,
      roleId: 9,
    });
    await flushRecalc();

    expect(insertData).not.toHaveBeenCalled();
    expect(accountStatus).toHaveBeenCalledWith({
      ownerUserUniqueId: "driver-1",
      body: { roleId: 2 },
    });
  });
});
