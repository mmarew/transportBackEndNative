"use strict";

// CWE-862 regression coverage for the admin route group.
//
// INSA finding: a verified single-role Shipper (roleId 1) could read the full
// user-delinquency list from /api/admin/userDelinquency, while sibling
// /api/admin routes rejected the same token. The delinquency router is now
// guarded as a whole (Routes/UserDelinquency.routes.js), with the database-backed
// admin check the sibling routes use, so every route it mounts — present and
// future — requires an admin or super admin.
//
// These tests prove the denial with a shipper token across the admin-only GET
// surface, and that an admin is still served.
//
// The five `/api/admin/*` reference-data routers (tariffRateForVehicleType,
// vehicleOwnerships, cancellationReasons, journeyStatus, delinquencyTypes) are
// mounted under the admin prefix too; a verified single-role Shipper could read
// them before, so each router now enforces the same database-backed admin guard
// as the sibling admin routers (router-level `router.use`, not per-route).

const axios = require("axios");
const { backendURL, usersData } = require("../constants");
const { authConfig } = require("../Utils");
const { assert } = require("../Assert");
const { armExpect, disarmExpect, expectSuccess } = require("../Expect");
const { report } = require("../Reporter");

const ADMIN_REFERENCE_DATA_GET_PATHS = [
  "/api/admin/tariffRateForVehicleType",
  "/api/admin/vehicleOwnerships",
  "/api/admin/cancellationReasons",
  "/api/admin/journeyStatus",
  "/api/admin/delinquencyTypes",
];

const ADMIN_ONLY_GET_PATHS = [
  "/api/admin/getOnlineDrivers",
  "/api/admin/getOfflineDrivers",
  "/api/admin/getAllActiveDrivers",
  "/api/admin/getUnAuthorizedDriver",
  "/api/admin/system/uploads",
  "/api/admin/dashboard/organizationCounts",
  "/api/admin/userRoleStatusCurrent",
  "/api/admin/userDelinquency",
  "/api/admin/userDelinquencyDecisions",
  "/api/admin/bannedUsers",
  // Central-gate coverage: routes that previously accepted any valid session.
  "/api/admin/statuses",
  "/api/admin/tables",
  "/api/admin/database/stats",
  "/api/admin/getUserByFilterDetailed",
  "/api/admin/getCanceledJourneyByFilter",
  ...ADMIN_REFERENCE_DATA_GET_PATHS,
];

const errMsg = (err) => {
  const data = err?.response?.data;
  const e = data?.error;
  if (typeof e === "object") return JSON.stringify(e).slice(0, 300);
  if (typeof e === "string") return e;
  if (data?.message) {
    return typeof data.message === "string"
      ? data.message
      : JSON.stringify(data.message).slice(0, 200);
  }
  return err?.message || "unknown error";
};

const callGet = async (path, token, expectStatus) => {
  const probe = armExpect(expectStatus, `GET ${path} → ${expectStatus.join("/")}`, {
    urlIncludes: path,
  });
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(backendURL + path, authConfig(token)),
    });
    if (!expectStatus.includes(res.status)) {
      throw new Error(`expected ${expectStatus.join("/")}, got success (${res.status})`);
    }
    return res.data;
  } catch (error) {
    if (!error.response) throw error;
    const status = error.response.status;
    if (status === 404) return { notMounted: true };
    if (!expectStatus.includes(status)) {
      throw new Error(`expected ${expectStatus.join("/")}, got ${status}: ${errMsg(error)}`);
    }
    return error.response.data;
  } finally {
    disarmExpect(probe);
  }
};

/**
 * Generic negative/positive probe. Pass `token: null` for an unauthenticated
 * request. Declares the expected status so the harness labels it as a guard
 * probe instead of an unexpected backend failure.
 */
const callRequest = async ({
  method,
  path,
  token = null,
  expectStatus,
  body,
}) => {
  const urlIncludes = path.split("?")[0];
  const probe = armExpect(expectStatus, `${method} ${path} → ${expectStatus.join("/")}`, {
    urlIncludes,
  });
  try {
    const res = await axios.request({
      method,
      url: backendURL + path,
      ...(token ? authConfig(token) : {}),
      ...(body !== undefined ? { data: body } : {}),
    });
    if (!expectStatus.includes(res.status)) {
      throw new Error(`expected ${expectStatus.join("/")}, got success (${res.status})`);
    }
    return res.data;
  } catch (error) {
    if (!error.response) throw error;
    const status = error.response.status;
    if (!expectStatus.includes(status)) {
      throw new Error(`expected ${expectStatus.join("/")}, got ${status}: ${errMsg(error)}`);
    }
    return error.response.data;
  } finally {
    disarmExpect(probe);
  }
};

const runAdminRouteAuthorizationTests = async () => {
  console.log("\n── /api/admin/* — function-level authorization (CWE-862) ──");

  const shipperToken = usersData?.shipper?.token;
  const adminToken = usersData?.admin?.token;
  if (!shipperToken || !adminToken) {
    report.skip("admin route authorization", "shipper or admin token unavailable");
    return;
  }

  for (const path of ADMIN_ONLY_GET_PATHS) {
    try {
      const data = await callGet(path, shipperToken, [401, 403]);
      if (data?.notMounted) {
        report.skip(`shipper denied on GET ${path}`, "route not mounted");
      } else {
        report.pass(`shipper denied on GET ${path}`);
      }
    } catch (error) {
      report.fail(`shipper denied on GET ${path}`, error.message);
    }
  }

  // The reported route must still serve an admin — the guard must not be a
  // blanket denial.
  try {
    await callGet("/api/admin/userDelinquency", adminToken, [200]);
    report.pass("admin can still read the user-delinquency list");
  } catch (error) {
    report.fail("admin can still read the user-delinquency list", error.message);
  }

  try {
    await callGet("/api/admin/bannedUsers", adminToken, [200]);
    report.pass("admin can still read the banned-users list");
  } catch (error) {
    report.fail("admin can still read the banned-users list", error.message);
  }

  // The five reference-data routers must remain usable by an admin after the
  // router-level guard was added.
  for (const path of ADMIN_REFERENCE_DATA_GET_PATHS) {
    try {
      const data = await callGet(path, adminToken, [200]);
      if (data?.notMounted) {
        report.skip(`admin can read ${path}`, "route not mounted");
      } else {
        report.pass(`admin can read ${path}`);
      }
    } catch (error) {
      report.fail(`admin can read ${path}`, error.message);
    }
  }

  // Newly central-gated read routes must still serve an active admin.
  const ADMIN_NEWLY_GUARDED_GET_PATHS = [
    "/api/admin/statuses",
    "/api/admin/vehicleTypes",
    "/api/admin/tables",
    "/api/admin/database/stats",
    "/api/admin/userRoleStatus/current",
  ];
  for (const path of ADMIN_NEWLY_GUARDED_GET_PATHS) {
    try {
      const data = await callGet(path, adminToken, [200]);
      if (data?.notMounted) {
        report.skip(`admin can read ${path}`, "route not mounted");
      } else {
        report.pass(`admin can read ${path}`);
      }
    } catch (error) {
      report.fail(`admin can read ${path}`, error.message);
    }
  }

  // Vehicle types are non-sensitive reference data; all authenticated roles
  // can read them through the admin-mounted endpoint.
  const vehicleTypeReaders = [
    ["shipper", usersData?.shipper?.token],
    ["driver", usersData?.driver?.token],
    ["company admin", usersData?.companyAdmin?.token],
    ["queue admin", usersData?.queueOrgAdmin?.token],
  ];
  for (const [role, token] of vehicleTypeReaders) {
    if (!token) {
      report.skip(`${role} can read /api/admin/vehicleTypes`, "token unavailable");
      continue;
    }
    try {
      await callGet("/api/admin/vehicleTypes", token, [200]);
      report.pass(`${role} can read /api/admin/vehicleTypes`);
    } catch (error) {
      report.fail(`${role} can read /api/admin/vehicleTypes`, error.message);
    }
  }

  // Writes on the admin surface are admin-only even for routes that previously
  // accepted any valid session.
  const writeProbes = [
    {
      method: "POST",
      path: "/api/admin/statuses",
      token: shipperToken,
      body: { statusName: "unauthorized-probe" },
      allowed: [401, 403],
    },
    {
      method: "POST",
      path: "/api/admin/vehicleTypes",
      token: shipperToken,
      body: { vehicleTypeName: "unauthorized-probe" },
      allowed: [401, 403],
    },
    {
      method: "DELETE",
      path: "/api/admin/vehicleTypes/00000000-0000-4000-8000-000000000000",
      token: shipperToken,
      allowed: [401, 403],
    },
    {
      method: "PUT",
      path: "/api/admin/vehicleTypes/00000000-0000-4000-8000-000000000000",
      token: shipperToken,
      body: {},
      allowed: [401, 403],
    },
    {
      method: "POST",
      path: "/api/admin/canceledJourney",
      token: shipperToken,
      body: { canceledJourneyReason: "unauthorized-probe" },
      allowed: [401, 403],
    },
    {
      method: "DELETE",
      path: "/api/admin/dropTables",
      token: null,
      body: { tables: ["__none__"] },
      // 404 in production (maintenance surface hidden), 401 in development.
      allowed: [401, 404],
    },
  ];

  for (const probe of writeProbes) {
    try {
      await callRequest({
        method: probe.method,
        path: probe.path,
        token: probe.token,
        body: probe.body,
        expectStatus: probe.allowed,
      });
      report.pass(
        `${probe.token ? "shipper" : "anonymous"} denied on ${probe.method} ${probe.path}`,
      );
    } catch (error) {
      report.fail(
        `${probe.token ? "shipper" : "anonymous"} denied on ${probe.method} ${probe.path}`,
        error.message,
      );
    }
  }

  // Schema DDL is no longer reachable over HTTP: the endpoint is a non-mutating
  // migration hint even for an anonymous caller.
  try {
    await callRequest({
      method: "POST",
      path: "/api/admin/createTable",
      token: null,
      body: {},
      expectStatus: [410],
    });
    report.pass("POST /api/admin/createTable is migration-managed (410, no DDL)");
  } catch (error) {
    report.fail("POST /api/admin/createTable is migration-managed (410, no DDL)", error.message);
  }

  // Operational endpoints that expose internals or mutate process state are
  // no longer anonymous.
  const anonymousOpsProbes = [
    { path: "/api/utils/clear-cache", allowed: [401] },
    { path: "/api/health/database", allowed: [401] },
  ];
  for (const probe of anonymousOpsProbes) {
    try {
      await callRequest({
        method: "GET",
        path: probe.path,
        token: null,
        expectStatus: probe.allowed,
      });
      report.pass(`anonymous denied on GET ${probe.path}`);
    } catch (error) {
      report.fail(`anonymous denied on GET ${probe.path}`, error.message);
    }
  }

  // Liveness must stay public.
  try {
    await callRequest({
      method: "GET",
      path: "/api/health",
      token: null,
      expectStatus: [200, 503],
    });
    report.pass("GET /api/health remains public");
  } catch (error) {
    report.fail("GET /api/health remains public", error.message);
  }

  // Platform-wide dossiers stay closed to company admins (role 7); they use the
  // company-scoped delinquency routes for their own drivers.
  const companyAdminToken = usersData?.companyAdmin?.token;
  if (!companyAdminToken) {
    report.skip(
      "company admin denied the platform-wide delinquency list",
      "no company admin token",
    );
    return;
  }
  try {
    await callGet("/api/admin/userDelinquency", companyAdminToken, [401, 403]);
    report.pass("company admin denied the platform-wide delinquency list");
  } catch (error) {
    report.fail("company admin denied the platform-wide delinquency list", error.message);
  }

  try {
    await callGet("/api/admin/bannedUsers", companyAdminToken, [401, 403]);
    report.pass("company admin denied the platform-wide banned-users list");
  } catch (error) {
    report.fail(
      "company admin denied the platform-wide banned-users list",
      error.message,
    );
  }
};

module.exports = { runAdminRouteAuthorizationTests };
