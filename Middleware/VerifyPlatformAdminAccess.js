"use strict";

// CWE-862: one authorization gate for the entire /api/admin/* surface.
//
// Admin routers used to be guarded one route at a time (or not at all), so a
// verified single-role Shipper could read or mutate admin data whenever a new
// route forgot its guard. This middleware is mounted at `/api/admin` in
// Config/Express.config.js, before the router, so every current and future
// `/api/admin/*` path is covered by default.
//
// Rules:
//   * POST /api/admin/createTable is a no-op that returns migration guidance.
//     It is intentionally allowed through without auth because a fresh database
//     has no admin yet — and it no longer changes schema.
//   * /api/admin/dev/* is non-production only and is still gated by its own
//     x-api-key middleware.
//   * Destructive database-maintenance routes are not reachable in production.
//     Outside production they accept the dev API key (bootstrap tooling) or an
//     active admin session.
//   * GET /api/admin/vehicleTypes is non-sensitive reference data that every
//     authenticated client needs (drivers and shippers must pick a vehicle type
//     when registering a vehicle or creating a request). It requires a session
//     but not an admin role; every write on the same router stays admin-only.
//   * Everything else requires a valid session and an active platform admin
//     (role 3) or super admin (role 6), checked against the database.

const crypto = require("crypto");
const Config = require("../Utils/Config");
const AppError = require("../Utils/AppError");
const { verifyTokenOfAxios } = require("./VerifyToken");
const { verifyAdminsIdentity } = require("./VerifyUsersIdentity");

const ADMIN_MOUNT = "/api/admin";
const SAFE_MIGRATION_PATH = "/createTable";
const DEV_TOOL_PREFIX = "/dev";
// No path under /api/admin is readable by a non-admin session. Reference data
// that every client needs is served from its own non-admin router (e.g.
// /api/users/vehicleTypes), so the admin surface stays admin-only (CWE-862).
const AUTHENTICATED_READ_PATHS = new Set([]);

const DATABASE_MAINTENANCE_PREFIXES = [
  "/dropTables",
  "/dropAllTables",
  "/updateTable",
  "/alterColumn",
  "/dropColumn",
  "/addIndex",
  "/dropIndex",
  "/dropForeignKey",
  "/addForeignKey",
];

/**
 * Path relative to the `/api/admin` mount (always starts with `/`).
 *
 * When mounted with `app.use("/api/admin", ...)` Express strips the mount from
 * `req.path` and exposes it as `req.baseUrl`. Putting the prefix back keeps the
 * helper usable from unit tests that build a bare request object.
 */
const mountedPath = (req) => {
  const base = req.baseUrl || "";
  const rawPath = req.path || "";
  const path = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
  if (base.endsWith(ADMIN_MOUNT)) return path || "/";
  // Fallback: derive from the absolute URL when the middleware is invoked
  // outside a mount (defensive, also keeps tests honest).
  const original = req.originalUrl || "";
  const queryIndex = original.indexOf("?");
  const absolute = queryIndex === -1 ? original : original.slice(0, queryIndex);
  if (absolute.startsWith(`${ADMIN_MOUNT}/`)) {
    return absolute.slice(ADMIN_MOUNT.length);
  }
  if (absolute === ADMIN_MOUNT) return "/";
  return path || "/";
};

const normalizePath = (path) =>
  path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;

const matchesPrefix = (path, prefix) =>
  path === prefix || path.startsWith(`${prefix}/`);

const isDatabaseMaintenance = (method, path) => {
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return false;
  }
  return DATABASE_MAINTENANCE_PREFIXES.some((prefix) =>
    matchesPrefix(path, prefix),
  );
};

const isDevTool = (path) => matchesPrefix(path, DEV_TOOL_PREFIX);

const isSafeMigrationEndpoint = (method, path) =>
  method === "POST" && path === SAFE_MIGRATION_PATH;

const isAuthenticatedRead = (method, path) =>
  method === "GET" && AUTHENTICATED_READ_PATHS.has(path);

/** Constant-time dev API-key check. Never compares unequal-length buffers. */
const hasValidDevApiKey = (req) => {
  const configured = Config.API_KEY;
  if (!configured) return false;

  const supplied = req.headers?.["x-api-key"] || req.query?.apiKey;
  if (typeof supplied !== "string" || supplied.length === 0) return false;

  const expectedBuffer = Buffer.from(configured, "utf8");
  const suppliedBuffer = Buffer.from(supplied, "utf8");
  if (expectedBuffer.length !== suppliedBuffer.length) return false;
  return crypto.timingSafeEqual(expectedBuffer, suppliedBuffer);
};

const requireAdminSession = (req, res, next) => {
  verifyTokenOfAxios(req, res, (tokenError) => {
    if (tokenError) return next(tokenError);
    return verifyAdminsIdentity(req, res, next);
  });
};

// Company admins may use the detailed user filter only for the vehicle owner
// picker (no roleId filter). Role-filtered searches, including drivers, are
// admin-only. Company-side driver search uses GET /api/company/memberships so
// it stays scoped to the caller's company.
const isCompanyAdminUserSearch = (method, path, query) => {
  if (method !== "GET" || path !== "/getUserByFilterDetailed") return false;
  const roleId = query?.roleId;
  return roleId === undefined || roleId === "";
};

const requireCompanyAdminSearchAccess = (req, res, next) => {
  verifyTokenOfAxios(req, res, (tokenError) => {
    if (tokenError) return next(tokenError);
    const roleId = Number(req?.user?.roleId);
    if (roleId === 3 || roleId === 6 || roleId === 7) return next();
    return next(
      new AppError("You do not have permission to perform this action.", AppError.FORBIDDEN),
    );
  });
};

const verifyPlatformAdminAccess = (req, res, next) => {
  const method = String(req.method || "").toUpperCase();
  const path = normalizePath(mountedPath(req));

  // Safe: schema changes are never applied over HTTP. The controller answers
  // with a 410 pointing at `npm run db:migrate`.
  if (isSafeMigrationEndpoint(method, path)) {
    return next();
  }

  // Dev-only tooling is mounted only outside production and still requires the
  // dev API key. Deny defensively if the route is ever reachable in production.
  if (isDevTool(path)) {
    if (Config.NODE_ENV === "production") {
      return next(new AppError("Not found", AppError.NOT_FOUND));
    }
    return next();
  }

  // Destructive schema maintenance must not be reachable from a deployed
  // process. Outside production, the bootstrap script may use the dev API key;
  // otherwise an active admin session is required.
  if (isDatabaseMaintenance(method, path)) {
    if (Config.NODE_ENV === "production") {
      return next(new AppError("Not found", AppError.NOT_FOUND));
    }
    if (hasValidDevApiKey(req)) return next();
    return requireAdminSession(req, res, next);
  }

  // Non-sensitive reference data: any authenticated session may read it. The
  // router still enforces verifyTokenOfAxios; checking here keeps the endpoint
  // closed even if that route-level guard is accidentally dropped.
  if (isAuthenticatedRead(method, path)) {
    return verifyTokenOfAxios(req, res, next);
  }

  // Company admins may search user accounts for fleet assignment and owner selection.
  if (isCompanyAdminUserSearch(method, path, req.query)) {
    return requireCompanyAdminSearchAccess(req, res, next);
  }

  // Default for every other /api/admin/* path.
  return requireAdminSession(req, res, next);
};

module.exports = {
  verifyPlatformAdminAccess,
  // Exported for unit tests.
  _internals: {
    ADMIN_MOUNT,
    mountedPath,
    normalizePath,
    isDatabaseMaintenance,
    isDevTool,
    isSafeMigrationEndpoint,
    isAuthenticatedRead,
    hasValidDevApiKey,
  },
};
