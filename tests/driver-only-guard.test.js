"use strict";

// Regression coverage for the driver-only role guard used by driver wallet
// top-up endpoints. `verifyIfUserIsDriver` runs after `verifyTokenOfAxios`, so
// it must make its decision from `req.user` (the DB-backed session identity),
// not from a second JWT parse.

const fs = require("fs");
const path = require("path");
const { verifyIfUserIsDriver } = require("../Middleware/VerifyToken");
const { usersRoles } = require("../Utils/ListOfSeedData");

const ROOT = path.join(__dirname, "..");

const runGuard = (user) => {
  const req = user === undefined ? {} : { user };
  const res = {};
  const next = jest.fn();
  verifyIfUserIsDriver(req, res, next);
  return next;
};

describe("verifyIfUserIsDriver", () => {
  it("allows the driver role", () => {
    const next = runGuard({ roleId: usersRoles.driverRoleId });
    expect(next).toHaveBeenCalledWith();
  });

  it("accepts a numeric string role id from a token", () => {
    const next = runGuard({ roleId: String(usersRoles.driverRoleId) });
    expect(next).toHaveBeenCalledWith();
  });

  it.each([
    ["shipper", usersRoles.shipperRoleId],
    ["admin", usersRoles.adminRoleId],
    ["super admin", usersRoles.supperAdminRoleId],
    ["company admin", usersRoles.companyAdminRoleId],
    ["dispatcher", usersRoles.dispatcherRoleId],
  ])("forbids the %s role with 403", (_label, roleId) => {
    const next = runGuard({ roleId });

    expect(next).toHaveBeenCalledTimes(1);
    const error = next.mock.calls[0][0];
    expect(error).toBeDefined();
    expect(error.statusCode).toBe(403);
  });

  it("returns 401 when identity was not established", () => {
    const next = runGuard(undefined);

    expect(next).toHaveBeenCalledTimes(1);
    const error = next.mock.calls[0][0];
    expect(error).toBeDefined();
    expect(error.statusCode).toBe(401);
  });

  it("is wired after authentication on both driver top-up initiators", () => {
    const source = fs.readFileSync(
      path.join(ROOT, "Routes/finance/UserDeposit.routes.js"),
      "utf8",
    );

    for (const endpoint of ["INITIATE_SANTIM_PAY", "INITIATE_YAGOUT_PAY"]) {
      const start = source.indexOf(`EP.ROUTER.${endpoint}`);
      expect(start).toBeGreaterThan(-1);

      const block = source.slice(start, source.indexOf(");", start) + 2);
      const tokenIndex = block.indexOf("verifyTokenOfAxios");
      const driverIndex = block.indexOf("verifyIfUserIsDriver");

      expect(tokenIndex).toBeGreaterThan(-1);
      expect(driverIndex).toBeGreaterThan(tokenIndex);
    }
  });
});
