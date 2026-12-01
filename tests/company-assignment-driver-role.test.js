"use strict";

jest.mock("../Services/CompanyHelper.service", () => ({
  db: jest.fn(),
}));

const { db } = require("../Services/CompanyHelper.service");
const {
  assertDriverRole,
} = require("../Services/CompanyAssignment/assignmentHelper/driverRole.service");

describe("company assignment driver role validation", () => {
  const query = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    db.mockReturnValue({ query });
  });

  test("accepts a driver role without checking role status", async () => {
    const role = { userRoleId: 48 };
    query.mockResolvedValueOnce([[role]]);

    await expect(
      assertDriverRole({ driverUserUniqueId: "driver-1" }),
    ).resolves.toEqual(role);

    const [sql] = query.mock.calls[0];
    expect(sql).toContain("FROM UserRole ur");
    expect(sql).not.toContain("UserRoleStatusCurrent");
  });

  test("rejects a user without a driver role", async () => {
    query.mockResolvedValueOnce([[]]);

    await expect(
      assertDriverRole({ driverUserUniqueId: "user-1" }),
    ).rejects.toMatchObject({ message: "Driver role not found for this user" });
  });
});
