"use strict";

const { redis } = require("../Config/redis.config");
const logger = require("./logger");

// ── Last known company-vehicle location store ────────────────────────────────
// Keyed on companyVehicleUniqueId. Fed from the driver GPS writes (route
// points and the locationUpdateToShipper socket event) after we resolve the
// company fleet vehicle on the active assignment.
// Short TTL: old fixes must not look live. Falls back to memory when Redis is
// down (same pattern as LastLocationStore).

// eslint-disable-next-line no-magic-numbers
const TTL_SECONDS = 30 * 60; // 30 minutes
// eslint-disable-next-line no-magic-numbers
const TTL_MS = TTL_SECONDS * 1000;
// eslint-disable-next-line no-magic-numbers
const STALE_AFTER_MS = 5 * 60 * 1000; // older than 5 minutes = no live signal
// eslint-disable-next-line no-magic-numbers
const REDIS_COALESCE_MS = 5 * 1000;

// companyVehicleUniqueId -> record
const inMemory = new Map();
// companyVehicleUniqueId -> last Redis write timestamp
const redisLastWrite = new Map();

const keyFor = (companyVehicleUniqueId) =>
  `companyVehLoc:${companyVehicleUniqueId}`;

const isExpired = (record) => {
  const updated = new Date(record?.updatedAt).getTime();
  if (!Number.isFinite(updated)) return true;
  return Date.now() - updated > TTL_MS;
};

/**
 * Save one fleet vehicle's latest GPS position.
 * @param {Object} args
 * @param {string} args.companyVehicleUniqueId
 * @param {number} args.latitude
 * @param {number} args.longitude
 * @param {string} [args.journeyDecisionUniqueId]
 * @param {string} [args.recordedAt]
 * @param {string|null} [args.placeName] - Place name resolved by the driver app.
 */
const saveCompanyVehicleLocation = async ({
  companyVehicleUniqueId,
  latitude,
  longitude,
  journeyDecisionUniqueId = null,
  recordedAt = null,
  placeName = null,
} = {}) => {
  try {
    if (!companyVehicleUniqueId) return;
    const lat = Number(latitude);
    const lng = Number(longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return;

    const normalizedPlaceName =
      typeof placeName === "string" && placeName.trim()
        ? placeName.trim().slice(0, 255)
        : null;

    const now = Date.now();
    const record = {
      companyVehicleUniqueId,
      latitude: lat,
      longitude: lng,
      journeyDecisionUniqueId,
      placeName: normalizedPlaceName,
      updatedAt: recordedAt || new Date(now).toISOString(),
      storedAt: now,
    };

    inMemory.set(companyVehicleUniqueId, record);

    if (redis && redis.status === "ready") {
      const lastWrite = redisLastWrite.get(companyVehicleUniqueId) || 0;
      if (now - lastWrite >= REDIS_COALESCE_MS) {
        redisLastWrite.set(companyVehicleUniqueId, now);
        const persisted = { ...record };
        delete persisted.storedAt;
        await redis.set(
          keyFor(companyVehicleUniqueId),
          JSON.stringify(persisted),
          "EX",
          TTL_SECONDS,
        );
      }
    }
  } catch (error) {
    logger.debug("saveCompanyVehicleLocation failed", {
      error: error.message,
    });
  }
};

/**
 * Read one fleet vehicle's latest GPS position. Returns null when missing or
 * older than the TTL.
 * @param {string} companyVehicleUniqueId
 * @returns {Promise<Object|null>}
 */
const getCompanyVehicleLocation = async (companyVehicleUniqueId) => {
  if (!companyVehicleUniqueId) return null;

  const cached = inMemory.get(companyVehicleUniqueId);
  if (cached && !isExpired(cached)) {
    return { ...cached };
  }
  if (cached) {
    inMemory.delete(companyVehicleUniqueId);
  }

  if (redis && redis.status === "ready") {
    try {
      const raw = await redis.get(keyFor(companyVehicleUniqueId));
      if (raw) {
        const record = JSON.parse(raw);
        if (!isExpired(record)) {
          inMemory.set(companyVehicleUniqueId, record);
          return { ...record };
        }
      }
    } catch (error) {
      logger.debug("getCompanyVehicleLocation redis failed", {
        error: error.message,
      });
    }
  }
  return null;
};

/** Remove a vehicle's stored location (e.g. tests or fleet removal). */
const removeCompanyVehicleLocation = async (companyVehicleUniqueId) => {
  try {
    inMemory.delete(companyVehicleUniqueId);
    redisLastWrite.delete(companyVehicleUniqueId);
    if (redis && redis.status === "ready") {
      await redis.del(keyFor(companyVehicleUniqueId));
    }
  } catch (error) {
    logger.debug("removeCompanyVehicleLocation failed", {
      error: error.message,
    });
  }
};

/** Clear in-memory state (tests only). */
const clearForTests = () => {
  inMemory.clear();
  redisLastWrite.clear();
};

module.exports = {
  saveCompanyVehicleLocation,
  getCompanyVehicleLocation,
  removeCompanyVehicleLocation,
  clearForTests,
  TTL_SECONDS,
  TTL_MS,
  STALE_AFTER_MS,
};
