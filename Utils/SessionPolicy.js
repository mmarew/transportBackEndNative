"use strict";

const Config = require("./Config");
const { usersRoles } = require("./ListOfSeedData");

// System admins keep a short session TTL; every other role (drivers, shippers,
// company admins, queue org admins, dispatchers, ...) gets the long TTL from
// env (SESSION_TTL_OTHERS, default 365d). This is the ABSOLUTE lifetime of the
// session row and of the refresh token that renews the access token.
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

// CWE-613: access tokens are short-lived. A stolen access token stops working
// after this window, and the refresh token (HttpOnly cookie for web, secure
// storage for mobile) renews it without a new login. The value is clamped to
// 5-30 minutes so a misconfigured env cannot silently weaken the policy or
// force a refresh storm.
const ACCESS_TTL_MIN_MS = 5 * 60 * 1000;
const ACCESS_TTL_MAX_MS = 30 * 60 * 1000;

const getAccessTokenTtlMs = () => {
  const parsed = parseTokenLifetime(Config.SESSION_TTL_ACCESS);
  const base = parsed === null ? ACCESS_TTL_MAX_MS : parsed;
  return Math.min(Math.max(base, ACCESS_TTL_MIN_MS), ACCESS_TTL_MAX_MS);
};

const getAccessTokenTtlSeconds = () => Math.floor(getAccessTokenTtlMs() / 1000);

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
  parseTokenLifetime,
  ADMIN_ROLE_IDS,
};
