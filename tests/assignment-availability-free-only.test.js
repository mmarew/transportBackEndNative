"use strict";

jest.mock("../Services/CompanyHelper.service", () => ({
  db: jest.fn(),
  assertCompanyAccess: jest.fn(async () => undefined),
}));
jest.mock("../Utils/logger", () => ({
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
}));

const { db, assertCompanyAccess } = require("../Services/CompanyHelper.service");
const {
  getAssignmentAvailability,
} = require("../Services/CompanyAssignment/assignmentAvailability.service");

const companyUniqueId = "59542af2-0b2b-4ae5-bd1a-79f122142745";
const freeRow = {
  driverUserUniqueId: "free-driver",
  fullName: "Free Driver",
  phoneNumber: "+251911000001",
  email: "free@example.com",
  vehicleUniqueId: "free-vehicle",
  licensePlate: "FREE-1",
  vehicleTypeUniqueId: "truck-type",
  vehicleTypeName: "Heavy Truck",
  companyVehicleUniqueId: "free-company-vehicle",
  statusId: 1,
  statusName: "ON",
  statusDescription: "Driver is on duty",
  availability: "free",
  reason: null,
};
const reservedRow = {
  ...freeRow,
  driverUserUniqueId: "busy-driver",
  fullName: "Busy Driver",
  vehicleUniqueId: "busy-vehicle",
  licensePlate: "BUSY-1",
  companyVehicleUniqueId: "busy-company-vehicle",
  availability: "reserved",
  reason: "on_active_journey",
};

describe("assignment availability free-only source", () => {
  const query = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    db.mockReturnValue({ query });
    query.mockResolvedValue([[freeRow, reservedRow]]);
  });

  test("returns only backend-free rows when availability=free is requested", async () => {
    const result = await getAssignmentAvailability({
      companyUniqueId,
      availability: "free",
      user: { userUniqueId: "dispatcher" },
    });

    expect(assertCompanyAccess).toHaveBeenCalledWith(
      { userUniqueId: "dispatcher" },
      companyUniqueId,
    );
    expect(result.data.availability).toBe("free");
    expect(result.data.free).toHaveLength(1);
    expect(result.data.free[0]).toMatchObject({
      driverUserUniqueId: "free-driver",
      vehicleUniqueId: "free-vehicle",
      companyVehicleUniqueId: "free-company-vehicle",
      licensePlate: "FREE-1",
      vehicleTypeName: "Heavy Truck",
    });
    expect(result.data.free).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ driverUserUniqueId: "busy-driver" }),
      ]),
    );
    expect(result.data).not.toHaveProperty("items");
    expect(result.data).not.toHaveProperty("reserved");
    expect(result.data.counts).toEqual({
      free: 1,
      reserved: 1,
      notAssignable: 0,
      total: 2,
    });
  });

  test.each(["reserved", "notAssignable"])(
    "uses the %s array key when that availability is requested",
    async (availability) => {
      const result = await getAssignmentAvailability({
        companyUniqueId,
        availability,
        user: {},
      });

      expect(result.data).toHaveProperty(availability);
      expect(Array.isArray(result.data[availability])).toBe(true);
      expect(result.data).not.toHaveProperty("items");
    },
  );

  test("uses active DriverRequest statuses and the vehicle live-journey predicate", async () => {
    await getAssignmentAvailability({
      companyUniqueId,
      availability: "free",
      user: {},
    });

    const [sql] = query.mock.calls[0];
    expect(sql).toContain("dr.driverRequestDeletedAt IS NULL");
    const journeyStatuses = sql
      .match(/dr\.journeyStatusId IN \(([^)]+)\)/)?.[1]
      .split(",")
      .map(Number)
      .sort((a, b) => a - b);
    expect(journeyStatuses).toEqual([2, 3, 4, 5, 6, 7, 8]);
    expect(sql).toContain("COALESCE(ursc.statusId, 0) <> 1 THEN 'notAssignable'");
    expect(sql).toContain("dr2");
    expect(sql).toContain("cbaLiveVehicle");
    expect(sql).toContain("v.licensePlate");
    expect(sql).toContain("vt.vehicleTypeName");
  });

  test("includes active users whose isDeleted flag is false", async () => {
    await getAssignmentAvailability({
      companyUniqueId,
      availability: "free",
      user: {},
    });

    const [sql] = query.mock.calls[0];
    expect(sql).toContain("COALESCE(u.isDeleted, 0) = 0");
  });

  test("classifies a driver with a non-active role status as not assignable", async () => {
    query.mockResolvedValueOnce([[
      {
        ...freeRow,
        statusId: 3,
        availability: "notAssignable",
        reason: "driver_status_not_active",
      },
    ]]);

    const result = await getAssignmentAvailability({
      companyUniqueId,
      availability: "notAssignable",
      user: {},
    });

    const [sql] = query.mock.calls[0];
    expect(sql).toContain("ursc.statusId");
    expect(result.data.notAssignable).toMatchObject([
      {
        driverUserUniqueId: "free-driver",
        statusId: 3,
        reason: "driver_status_not_active",
      },
    ]);
  });

  test("rejects an unknown availability bucket", async () => {
    await expect(
      getAssignmentAvailability({
        companyUniqueId,
        availability: "busy",
        user: {},
      }),
    ).rejects.toMatchObject({ message: "Invalid availability filter" });
    expect(query).not.toHaveBeenCalled();
  });
});
