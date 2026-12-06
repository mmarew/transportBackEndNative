"use strict";

/**
 * Whitelist-based sort helpers.
 *
 * Sort field/order parameters arrive from query strings. They are interpolated
 * into `ORDER BY` clauses, so they must never be trusted. Every caller passes a
 * closed list (array, object map or Map) of the only values it accepts and a
 * fallback; anything else is silently replaced by the fallback. This is defence
 * in depth on top of the Joi validation on each route, because services are
 * also called directly from other services and tests.
 */

function pickSortColumn(input, allowed, fallback) {
  const key = typeof input === "string" ? input.trim() : "";

  if (allowed instanceof Map) {
    return key && allowed.has(key) ? allowed.get(key) : fallback;
  }

  if (Array.isArray(allowed)) {
    return allowed.includes(key) ? key : fallback;
  }

  if (allowed && typeof allowed === "object") {
    return Object.prototype.hasOwnProperty.call(allowed, key)
      ? allowed[key]
      : fallback;
  }

  return fallback;
}

function pickSortOrder(input, fallback = "DESC") {
  const value = String(input || "").trim().toUpperCase();
  return value === "ASC" || value === "DESC" ? value : fallback;
}

module.exports = { pickSortColumn, pickSortOrder };
