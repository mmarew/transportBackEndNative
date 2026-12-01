"use strict";

jest.mock("../Services/CompanyHelper.service", () => ({
  db: jest.fn(),
}));

const { db } = require("../Services/CompanyHelper.service");
const {
  assertDriverOnDuty,
} = require("../Services/CompanyAssignment/assignmentHelper/driverOnDuty.service");

describe("company assignment driver on-duty validation", () => {
  const query = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    db.mockReturnValue({ query });
  });

  test("accepts a driver whose current role status is active", async () => {
    const role = { userRoleId: 48, statusId: 1 };
    query.mockResolvedValueOnce([[role]]);

    await expect(
      assertDriverOnDuty({ driverUserUniqueId: "driver-1" }),
    ).resolves.toEqual(role);

    const [sql] = query.mock.calls[0];
    expect(sql).toContain("FROM UserRole ur");
    expect(sql).toContain("UserRoleStatusCurrent");
  });

  test("rejects a driver whose current role status is not active", async () => {
    query.mockResolvedValueOnce([[
      { userRoleId: 48, statusId: 3 },
    ]]);

    await expect(
      assertDriverOnDuty({ driverUserUniqueId: "driver-1" }),
    ).rejects.toMatchObject({
      message: "Driver is not ON duty. Only drivers with status ON can be assigned.",
    });
  });

  test("rejects a user without a driver role", async () => {
    query.mockResolvedValueOnce([[]]);

    await expect(
      assertDriverOnDuty({ driverUserUniqueId: "user-1" }),
    ).rejects.toMatchObject({ message: "Driver role not found for this user" });
  });
});
