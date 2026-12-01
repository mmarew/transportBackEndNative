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
    expect(result.data.items).toHaveLength(1);
    expect(result.data.items[0]).toMatchObject({
      driverUserUniqueId: "free-driver",
      vehicleUniqueId: "free-vehicle",
      companyVehicleUniqueId: "free-company-vehicle",
      licensePlate: "FREE-1",
      vehicleTypeName: "Heavy Truck",
    });
    expect(result.data.items).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ driverUserUniqueId: "busy-driver" }),
      ]),
    );
    expect(result.data.counts).toEqual({ free: 1, total: 2 });
  });

  test("uses the same live journey predicate as the double-booking guard", async () => {
    await getAssignmentAvailability({
      companyUniqueId,
      availability: "free",
      user: {},
    });

    const [sql] = query.mock.calls[0];
    expect(sql).toContain("dr.driverRequestDeletedAt IS NULL");
    expect(sql).toContain("cbaLiveDriver");
    expect(sql).toContain("dr2");
    expect(sql).toContain("cbaLiveVehicle");
    expect(sql).toContain("v.licensePlate");
    expect(sql).toContain("vt.vehicleTypeName");
  });

  test("classifies a driver with no active journey as free regardless of role status", async () => {
    query.mockResolvedValueOnce([[
      { ...freeRow, statusId: 5, availability: "free" },
    ]]);

    const result = await getAssignmentAvailability({
      companyUniqueId,
      availability: "free",
      user: {},
    });

    const [sql] = query.mock.calls[0];
    expect(sql).not.toContain("ursc.statusId = 1");
    expect(result.data.items).toMatchObject([
      { driverUserUniqueId: "free-driver", statusId: 5 },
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
