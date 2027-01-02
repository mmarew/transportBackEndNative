"use strict";

// CWE-862 regression coverage for the central /api/admin authorization gate.
//
// The gate is mounted once in Config/Express.config.js before the router, so a
// newly added admin route is protected by default. These tests exercise the
// decision logic directly (with the token/admin verifiers mocked) plus a couple
// of static assertions that the mount/guard wiring cannot silently disappear.

const fs = require("fs");
const path = require("path");

jest.mock("../Utils/Config", () => ({
  ...jest.requireActual("../Utils/Config"),
  NODE_ENV: "development",
  API_KEY: "unit-test-admin-key",
}));

jest.mock("../Middleware/VerifyToken", () => ({
  verifyTokenOfAxios: jest.fn(),
}));

jest.mock("../Middleware/VerifyUsersIdentity", () => ({
  verifyAdminsIdentity: jest.fn(),
}));

jest.mock("../Services/Database", () => ({
  createTable: jest.fn(),
}));

const Config = require("../Utils/Config");
const AppError = require("../Utils/AppError");
const {
  verifyPlatformAdminAccess,
  _internals,
} = require("../Middleware/VerifyPlatformAdminAccess");
const { verifyTokenOfAxios } = require("../Middleware/VerifyToken");
const { verifyAdminsIdentity } = require("../Middleware/VerifyUsersIdentity");
const databaseService = require("../Services/Database");
const { createTableController } = require("../Controllers/Database.controller");

const ROOT = path.join(__dirname, "..");

const buildReq = ({
  method = "GET",
  baseUrl = "/api/admin",
  urlPath = "/",
  headers = {},
  query = {},
} = {}) => ({
  method,
  baseUrl,
  path: urlPath,
  originalUrl: `${baseUrl}${urlPath}`,
  headers,
  query,
});

const runGuard = (req) => {
  const res = {};
  const next = jest.fn();
  verifyPlatformAdminAccess(req, res, next);
  return next;
};

describe("central /api/admin authorization gate (CWE-862)", () => {
  let originalNodeEnv;

  beforeEach(() => {
    jest.clearAllMocks();
    originalNodeEnv = Config.NODE_ENV;
    Config.NODE_ENV = "development";
    // Default happy path: valid token, active admin.
    verifyTokenOfAxios.mockImplementation((req, res, next) => {
      req.user = { userUniqueId: "admin-1" };
      next();
    });
    verifyAdminsIdentity.mockImplementation((req, res, next) => next());
  });

  afterEach(() => {
    Config.NODE_ENV = originalNodeEnv;
  });

  it("requires a token + DB-backed admin for ordinary admin paths", () => {
    const next = runGuard(buildReq({ method: "POST", urlPath: "/statuses" }));

    expect(verifyTokenOfAxios).toHaveBeenCalledTimes(1);
    expect(verifyAdminsIdentity).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith();
  });

  it("allows a company admin to search users for fleet and vehicle owner selection", () => {
    verifyTokenOfAxios.mockImplementation((req, res, next) => {
      req.user = { userUniqueId: "company-admin-1", roleId: 7 };
      next();
    });

    const next = runGuard(
      buildReq({
        method: "GET",
        urlPath: "/getUserByFilterDetailed",
        query: { search: "+251911" },
      }),
    );

    expect(verifyTokenOfAxios).toHaveBeenCalledTimes(1);
    expect(verifyAdminsIdentity).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith();
  });

  it("routes a company admin role-filtered user search through the admin check", () => {
    verifyTokenOfAxios.mockImplementation((req, res, next) => {
      req.user = { userUniqueId: "company-admin-1", roleId: 7 };
      next();
    });

    const next = runGuard(
      buildReq({
        method: "GET",
        urlPath: "/getUserByFilterDetailed",
        query: { search: "+251911", roleId: "2" },
      }),
    );

    expect(verifyAdminsIdentity).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith();
  });

  it("propagates a token failure without running the admin check", () => {
    const tokenError = new AppError("Authorization header missing", 401);
    verifyTokenOfAxios.mockImplementation((req, res, next) => next(tokenError));

    const next = runGuard(buildReq({ method: "DELETE", urlPath: "/statuses/1" }));

    expect(verifyAdminsIdentity).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(tokenError);
  });

  it("propagates an admin-identity failure", () => {
    const adminError = new AppError("User admin role not found", 401);
    verifyAdminsIdentity.mockImplementation((req, res, next) => next(adminError));

    const next = runGuard(buildReq({ method: "GET", urlPath: "/tables" }));

    expect(next).toHaveBeenCalledWith(adminError);
  });

  it("never performs DDL over HTTP: POST /createTable passes through to the 410 controller", async () => {
    const next = runGuard(buildReq({ method: "POST", urlPath: "/createTable" }));

    expect(next).toHaveBeenCalledWith();
    expect(verifyTokenOfAxios).not.toHaveBeenCalled();

    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    await createTableController({}, res, jest.fn());

    expect(databaseService.createTable).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(410);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        error: expect.stringContaining("npm run db:migrate"),
      }),
    );
  });

  it("hides destructive database-maintenance routes in production", () => {
    Config.NODE_ENV = "production";
    const next = runGuard(
      buildReq({
        method: "DELETE",
        urlPath: "/dropTables",
        headers: { "x-api-key": "unit-test-admin-key" },
      }),
    );

    expect(next).toHaveBeenCalledTimes(1);
    const error = next.mock.calls[0][0];
    expect(error).toBeInstanceOf(AppError);
    expect(error.statusCode).toBe(404);
    expect(verifyTokenOfAxios).not.toHaveBeenCalled();
  });

  it("allows the dev API key for database bootstrap outside production", () => {
    const next = runGuard(
      buildReq({
        method: "DELETE",
        urlPath: "/dropTables",
        headers: { "x-api-key": "unit-test-admin-key" },
      }),
    );

    expect(next).toHaveBeenCalledWith();
    expect(verifyTokenOfAxios).not.toHaveBeenCalled();
  });

  it("falls back to an admin session when the dev API key is wrong", () => {
    const next = runGuard(
      buildReq({
        method: "PUT",
        urlPath: "/updateTable/User",
        headers: { "x-api-key": "wrong-key" },
      }),
    );

    expect(verifyTokenOfAxios).toHaveBeenCalledTimes(1);
    expect(verifyAdminsIdentity).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith();
  });

  it("hides /api/admin/dev/* in production even if it were mounted", () => {
    Config.NODE_ENV = "production";
    const next = runGuard(
      buildReq({ method: "GET", urlPath: "/dev/getUserOtp" }),
    );

    expect(next.mock.calls[0][0]?.statusCode).toBe(404);
    expect(verifyTokenOfAxios).not.toHaveBeenCalled();
  });

  it("allows /api/admin/dev/* outside production (route checks its own API key)", () => {
    const next = runGuard(
      buildReq({ method: "GET", urlPath: "/dev/getUserOtp" }),
    );

    expect(next).toHaveBeenCalledWith();
    expect(verifyTokenOfAxios).not.toHaveBeenCalled();
  });

  it("allows any authenticated user to read vehicle-type reference data", () => {
    const allowedRoleIds = [1, 2, 7, 11];
    let roleId;
    verifyTokenOfAxios.mockImplementation((req, res, next) => {
      req.user = { roleId };
      next();
    });

    for (roleId of allowedRoleIds) {
      const next = runGuard(
        buildReq({ method: "GET", urlPath: "/vehicleTypes" }),
      );
      expect(next).toHaveBeenCalledWith();
    }

    expect(verifyTokenOfAxios).toHaveBeenCalledTimes(allowedRoleIds.length);
    expect(verifyAdminsIdentity).not.toHaveBeenCalled();
  });

  it("still requires an admin to write vehicle-type reference data", () => {
    const next = runGuard(
      buildReq({ method: "POST", urlPath: "/vehicleTypes" }),
    );

    expect(verifyTokenOfAxios).toHaveBeenCalledTimes(1);
    expect(verifyAdminsIdentity).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith();
  });

  it("does not treat read-only database listings as maintenance", () => {
    expect(_internals.isDatabaseMaintenance("GET", "/tables")).toBe(false);
    expect(_internals.isDatabaseMaintenance("POST", "/dropTables")).toBe(true);
    expect(_internals.isDatabaseMaintenance("PUT", "/updateTable/User")).toBe(
      true,
    );
  });

  it("normalizes trailing slashes and mount prefixes", () => {
    expect(_internals.normalizePath("/statuses/")).toBe("/statuses");
    expect(_internals.normalizePath("/")).toBe("/");
    expect(
      _internals.mountedPath(
        buildReq({ method: "POST", urlPath: "/statuses/" }),
      ),
    ).toBe("/statuses/");
  });
});

describe("admin-surface wiring cannot silently regress", () => {
  it("mounts the central gate before the router", () => {
    const source = fs.readFileSync(
      path.join(ROOT, "Config/Express.config.js"),
      "utf8",
    );
    const gateIndex = source.indexOf(
      'app.use("/api/admin", verifyPlatformAdminAccess)',
    );
    const routerIndex = source.indexOf('app.use("/", Routes)');

    expect(gateIndex).toBeGreaterThan(-1);
    expect(routerIndex).toBeGreaterThan(-1);
    expect(gateIndex).toBeLessThan(routerIndex);
  });

  it("keeps database internals and cache clearing behind adminOnly", () => {
    const source = fs.readFileSync(
      path.join(ROOT, "Routes/Health.routes.js"),
      "utf8",
    );

    expect(source).toMatch(
      /HEALTH_ENDPOINTS\.DATABASE_HEALTH,\s*\.\.\.adminOnly/,
    );
    expect(source).toMatch(
      /HEALTH_ENDPOINTS\.DATABASE_STATS,\s*\.\.\.adminOnly/,
    );
    expect(source).toMatch(
      /HEALTH_ENDPOINTS\.CLEAR_CACHE,\s*\.\.\.adminOnly/,
    );
  });

  it("keeps the vehicle-type read on the token-guarded route", () => {
    const source = fs.readFileSync(
      path.join(ROOT, "Routes/VehicleType.routes.js"),
      "utf8",
    );
    const getStart = source.indexOf("VEHICLE_TYPE_ENDPOINTS.GET_VEHICLE_TYPES");
    const getBlock = source.slice(getStart, getStart + 200);

    expect(getStart).toBeGreaterThan(-1);
    expect(getBlock).toContain("verifyTokenOfAxios");
  });

  it("does not run schema migrations implicitly from createTable()", () => {
    const source = fs.readFileSync(
      path.join(ROOT, "Services/Database/tableManage.service.js"),
      "utf8",
    );
    const createTableStart = source.indexOf("const createTable = async (");
    const createTableEnd = source.indexOf("const checkTableExists", createTableStart);

    expect(createTableStart).toBeGreaterThan(-1);
    expect(createTableEnd).toBeGreaterThan(createTableStart);

    const createTableBody = source.slice(createTableStart, createTableEnd);
    expect(createTableBody).not.toContain("ensureCompanyMembershipStatusColumn");
    expect(createTableBody).not.toContain("ensureAssignmentStatusColumnRenames");
  });
});
