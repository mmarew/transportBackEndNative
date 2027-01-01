"use strict";

const Config = require("./Config");
const { usersRoles } = require("./ListOfSeedData");

// System admins keep a short session TTL; every other role (drivers, shippers,
// company admins, queue org admins, dispatchers, ...) gets the absolute session
// TTL from env (SESSION_TTL_OTHERS, default 365d). This is for the session
// row and refresh token, never the access token itself.
const ADMIN_ROLE_IDS = new Set([
  usersRoles.adminRoleId,
  usersRoles.supperAdminRoleId,
]);

// jsonwebtoken surface: parse the env TTL to a per-role value.
const getSessionTtl = (roleId) => {
  const normalized = Number(roleId);
  if (ADMIN_ROLE_IDS.has(normalized)) {
    return Config.SESSION_TTL_ADMINS;
  }
  return Config.SESSION_TTL_OTHERS;
};

// Helper to convert a token-lifetime string ("24h", "365d") into seconds or ms.
// Supports units: s, m, h, d, w, y (single or grouped like 1y30d).
const parseTokenLifetime = (value) => {
  const str = String(value || "").trim();
  if (!str) {
    return null;
  }
  const match = str.match(/(\d+)\s*([smhdwy])/gi);
  if (!match) {
    return null;
  }
  const unitMs = {
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
    w: 7 * 24 * 60 * 60 * 1000,
    y: 365 * 24 * 60 * 60 * 1000,
  };
  let totalMs = 0;
  for (const part of match) {
    const m = part.match(/(\d+)\s*([smhdwy])/i);
    totalMs += Number(m[1]) * unitMs[m[2].toLowerCase()];
  }
  return totalMs;
};

// CWE-613: access tokens are short-lived for every role. A stolen access token
// stops working after this window, while the refresh token renews the session
// without a new login. The value is clamped to 15-30 minutes so role-specific
// or accidental configuration cannot restore an excessively long JWT lifetime.
const ACCESS_TTL_MIN_MS = 15 * 60 * 1000;
const ACCESS_TTL_MAX_MS = 30 * 60 * 1000;
const ACCESS_TTL_FALLBACK_MS = 30 * 60 * 1000;

const DRIVER_SHIPPER_ROLE_IDS = new Set([
  usersRoles.shipperRoleId,
  usersRoles.driverRoleId,
]);

const isAdminRole = (roleId) => {
  // No role means a non-login token or a legacy caller. Use the strict admin
  // window as the safe default.
  if (roleId === undefined || roleId === null || roleId === "") return true;
  return ADMIN_ROLE_IDS.has(Number(roleId));
};

const isDriverOrShipperRole = (roleId) =>
  roleId !== undefined &&
  roleId !== null &&
  DRIVER_SHIPPER_ROLE_IDS.has(Number(roleId));

const getAccessTokenTtlMs = (roleId) => {
  let configured;
  if (isAdminRole(roleId)) {
    configured = Config.SESSION_TTL_ACCESS;
  } else if (isDriverOrShipperRole(roleId)) {
    configured = Config.SESSION_TTL_ACCESS_DRIVER_SHIPPER;
  } else {
    configured = Config.SESSION_TTL_ACCESS_OTHERS;
  }

  const parsed = parseTokenLifetime(configured);
  const base = parsed === null ? ACCESS_TTL_FALLBACK_MS : parsed;
  return Math.min(Math.max(base, ACCESS_TTL_MIN_MS), ACCESS_TTL_MAX_MS);
};

const getAccessTokenTtlSeconds = (roleId) =>
  Math.floor(getAccessTokenTtlMs(roleId) / 1000);

const getSessionTtlMs = (roleId) => {
  const ms = parseTokenLifetime(getSessionTtl(roleId));
  return ms === null ? 24 * 60 * 60 * 1000 : ms;
};

const getSessionTtlSeconds = (roleId) => Math.floor(getSessionTtlMs(roleId) / 1000);

module.exports = {
  getSessionTtl,
  getSessionTtlMs,
  getSessionTtlSeconds,
  getAccessTokenTtlMs,
  getAccessTokenTtlSeconds,
  ACCESS_TTL_MIN_MS,
  ACCESS_TTL_MAX_MS,
  ACCESS_TTL_FALLBACK_MS,
  parseTokenLifetime,
  ADMIN_ROLE_IDS,
  DRIVER_SHIPPER_ROLE_IDS,
};
