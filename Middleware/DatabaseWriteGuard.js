"use strict";

// CWE-862 / operational safety: PUT and DELETE routes on the database
// maintenance surface are developer tooling. A production process must never
// execute DDL over HTTP, even if a route-level auth guard is accidentally
// removed.
//
// This is defense in depth on top of `verifyPlatformAdminAccess`
// (Config/Express.config.js mounts it on `/api/admin`):
//
//   1. Routes/Database.routes.js attaches `blockDatabaseWritesInProduction` to
//      every mutating route individually. It must NOT be used with
//      `router.use()` in that file: the router is mounted at "/" and would
//      then block unrelated PUT/DELETE routes registered later.
//   2. Controllers and Services call `assertDatabaseWritesAllowed()` so a
//      direct internal call fails closed too.
//
// Development/test behaviour is unchanged, which is what bootstrap scripts and
// E2E tooling rely on.

const Config = require("../Utils/Config");
const AppError = require("../Utils/AppError");

const WRITE_METHODS = new Set(["PUT", "PATCH", "DELETE"]);

/** True only when this process is a production deployment. */
const databaseWritesDisabled = () => Config.NODE_ENV === "production";

const databaseWriteDisabledError = () =>
  new AppError(
    "Database maintenance is disabled in production",
    AppError.NOT_FOUND,
  );

/**
 * Express middleware for individual mutating database routes.
 *
 * Returns 404 rather than 403: in production these endpoints do not exist.
 */
const blockDatabaseWritesInProduction = (req, res, next) => {
  const method = String(req?.method || "").toUpperCase();
  if (databaseWritesDisabled() && WRITE_METHODS.has(method)) {
    return next(databaseWriteDisabledError());
  }
  return next();
};

/**
 * Guard for controller/service entry points. Throws the same 404 AppError.
 * Call before any SQL is built or executed.
 */
const assertDatabaseWritesAllowed = () => {
  if (databaseWritesDisabled()) {
    throw databaseWriteDisabledError();
  }
};

module.exports = {
  databaseWritesDisabled,
  blockDatabaseWritesInProduction,
  assertDatabaseWritesAllowed,
};
