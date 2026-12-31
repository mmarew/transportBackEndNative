"use strict";

const mockQuery = jest.fn();
const mockAssertCompanyManageAccess = jest.fn();
const mockInsertHistoryRecord = jest.fn();

jest.mock("../Services/CompanyHelper.service", () => ({
  db: () => ({ query: (...args) => mockQuery(...args) }),
  assertCompanyManageAccess: (...args) => mockAssertCompanyManageAccess(...args),
}));
jest.mock("../Services/History/History.service", () => ({
  insertHistoryRecord: (...args) => mockInsertHistoryRecord(...args),
}));

const { replaceFleetDriver } = require("../Services/CompanyFleetDriverReplace.service");

const manager = { userUniqueId: "manager-1", roleId: 2 };

const fleetRows = [
  [
    {
      companyVehicleUniqueId: "cv-1",
      companyUniqueId: "company-1",
      vehicleUniqueId: "veh-1",
      approvalStatus: "approved",
      fleetAvailabilityStatus: "active",
    },
  ],
];
const driverRows = [[{ userUniqueId: "driver-2", statusId: 1 }]];
const activeLinkRows = [
  [
    {
      vehicleDriverUniqueId: "link-1",
      driverUserUniqueId: "driver-1",
    },
  ],
];

describe("replaceFleetDriver", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAssertCompanyManageAccess.mockResolvedValue("company-1");
    mockInsertHistoryRecord.mockResolvedValue();
  });

  test("closes the old link and inserts a new active link", async () => {
    mockQuery
      .mockResolvedValueOnce(fleetRows)
      .mockResolvedValueOnce([[]]) // no live job
      .mockResolvedValueOnce(driverRows)
      .mockResolvedValueOnce(activeLinkRows)
      .mockResolvedValueOnce([[]]) // no other fleet link
      .mockResolvedValueOnce([{ affectedRows: 1 }]) // UPDATE old link
      .mockResolvedValueOnce([{ affectedRows: 1 }]); // INSERT new link

    const result = await replaceFleetDriver({
      companyVehicleUniqueId: "cv-1",
      driverUserUniqueId: "driver-2",
      user: manager,
      changedByUserUniqueId: "manager-1",
    });

    expect(result.data.previousVehicleDriverUniqueId).toBe("link-1");
    expect(result.data.previousDriverUserUniqueId).toBe("driver-1");
    expect(result.data.driverUserUniqueId).toBe("driver-2");
    expect(result.data.driverLinkStatus).toBe("active");
    expect(mockInsertHistoryRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceTable: "VehicleDriver",
        changeType: "UPDATE",
      }),
    );
    const updateSql = mockQuery.mock.calls[5][0];
    expect(updateSql).toContain("driverLinkStatus = 'inactive'");
    const insertSql = mockQuery.mock.calls[6][0];
    expect(insertSql).toContain("INSERT INTO VehicleDriver");
  });

  test("blocks a vehicle that is on a live job", async () => {
    mockQuery
      .mockResolvedValueOnce(fleetRows)
      .mockResolvedValueOnce([[{ assignmentUniqueId: "a-1", assignmentStatus: "assigned" }]]);

    await expect(
      replaceFleetDriver({
        companyVehicleUniqueId: "cv-1",
        driverUserUniqueId: "driver-2",
        user: manager,
        changedByUserUniqueId: "manager-1",
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  test("blocks the driver who is already linked", async () => {
    mockQuery
      .mockResolvedValueOnce(fleetRows)
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce(driverRows)
      .mockResolvedValueOnce([
        [{ vehicleDriverUniqueId: "link-1", driverUserUniqueId: "driver-2" }],
      ]);

    await expect(
      replaceFleetDriver({
        companyVehicleUniqueId: "cv-1",
        driverUserUniqueId: "driver-2",
        user: manager,
        changedByUserUniqueId: "manager-1",
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  test("blocks a driver with another active fleet link", async () => {
    mockQuery
      .mockResolvedValueOnce(fleetRows)
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce(driverRows)
      .mockResolvedValueOnce(activeLinkRows)
      .mockResolvedValueOnce([[{ vehicleDriverUniqueId: "link-9" }]]);

    await expect(
      replaceFleetDriver({
        companyVehicleUniqueId: "cv-1",
        driverUserUniqueId: "driver-2",
        user: manager,
        changedByUserUniqueId: "manager-1",
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });
});
