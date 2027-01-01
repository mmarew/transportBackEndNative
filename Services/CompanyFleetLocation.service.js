"use strict";

const AppError = require("../Utils/AppError");
const logger = require("../Utils/logger");
const { db, assertCompanyAccess } = require("./CompanyHelper.service");
const locationStore = require("../Utils/CompanyVehicleLocationStore");
const companyVehicleLocationService = require("./CompanyVehicleLocation.service");

// journeyDecisionUniqueId -> { companyVehicleUniqueId, expiresAt }
const journeyVehicleCache = new Map();
// eslint-disable-next-line no-magic-numbers
const JOURNEY_CACHE_MS = 60 * 1000;

const clearJourneyCacheForTests = () => journeyVehicleCache.clear();

/**
 * Find the current company fleet vehicle for a journey. Uses the active
 * CompanyBidVehicleAssignment row that links the journey to a company fleet
 * vehicle. Returns null for individual-driver journeys.
 */
const resolveCompanyVehicleForJourney = async (journeyDecisionUniqueId) => {
  if (!journeyDecisionUniqueId) return null;
  const now = Date.now();
  const cached = journeyVehicleCache.get(journeyDecisionUniqueId);
  if (cached && cached.expiresAt > now) {
    return cached.vehicle || null;
  }

  const [rows] = await db().query(
    `SELECT cv.companyVehicleUniqueId,
            cv.companyUniqueId,
            cv.vehicleUniqueId
       FROM CompanyBidVehicleAssignment cba
       JOIN CompanyBidRequest cbr
         ON cbr.companyBidRequestUniqueId = cba.companyBidRequestUniqueId
       JOIN CompanyVehicle cv
         ON cv.companyUniqueId = cbr.companyUniqueId
        AND cv.vehicleUniqueId = cba.vehicleUniqueId
      WHERE cba.journeyDecisionUniqueId = ?
        AND cba.assignmentDeletedAt IS NULL
        AND cv.companyVehicleDeletedAt IS NULL
      ORDER BY cba.assignmentId DESC
      LIMIT 1`,
    [journeyDecisionUniqueId],
  );
  const vehicle = rows?.[0]?.companyVehicleUniqueId ? rows[0] : null;
  journeyVehicleCache.set(journeyDecisionUniqueId, {
    vehicle,
    expiresAt: now + JOURNEY_CACHE_MS,
  });
  return vehicle;
};

/**
 * Record a driver GPS fix for the company fleet vehicle on this journey.
 * Never throws: a location failure must not break route-point storage.
 * @returns {Promise<boolean>} true when a fleet vehicle was updated.
 */
const recordCompanyVehicleLocationFromJourney = async ({
  journeyDecisionUniqueId,
  latitude,
  longitude,
  recordedAt = null,
  placeName = null,
} = {}) => {
  try {
    if (!journeyDecisionUniqueId) return false;
    const lat = Number(latitude);
    const lng = Number(longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;

    const vehicle = await resolveCompanyVehicleForJourney(
      journeyDecisionUniqueId,
    );
    if (!vehicle?.companyVehicleUniqueId) return false;

    // Durable latest row + point history; every screen reads the latest table.
    await companyVehicleLocationService.saveCompanyVehicleLocation({
      companyVehicleUniqueId: vehicle.companyVehicleUniqueId,
      journeyDecisionUniqueId,
      latitude: lat,
      longitude: lng,
      recordedAt,
      placeName,
    });

    // Short-lived cache for fast reads and as fallback when the table write fails.
    await locationStore.saveCompanyVehicleLocation({
      companyVehicleUniqueId: vehicle.companyVehicleUniqueId,
      latitude: lat,
      longitude: lng,
      journeyDecisionUniqueId,
      recordedAt,
      placeName,
    });
    return true;
  } catch (error) {
    logger.debug("recordCompanyVehicleLocationFromJourney failed", {
      error: error.message,
    });
    return false;
  }
};

/**
 * GET fleet vehicle location. Company members (and platform admins) only.
 * Returns data: null when there is no recent fix.
 */
const getFleetVehicleLocation = async (companyVehicleUniqueId, user = {}) => {
  const [rows] = await db().query(
    `SELECT companyVehicleUniqueId, companyUniqueId, vehicleUniqueId
       FROM CompanyVehicle
      WHERE companyVehicleUniqueId = ?
        AND companyVehicleDeletedAt IS NULL
      LIMIT 1`,
    [companyVehicleUniqueId],
  );
  if (!rows || rows.length === 0) {
    throw new AppError(
      "Fleet assignment not found or already removed",
      AppError.NOT_FOUND,
    );
  }
  await assertCompanyAccess(user, rows[0].companyUniqueId);

  const latest =
    await companyVehicleLocationService.getLatestCompanyVehicleLocation(
      companyVehicleUniqueId,
    );
  const record =
    latest ||
    (await locationStore.getCompanyVehicleLocation(companyVehicleUniqueId));
  if (!record) {
    return {
      message: "success",
      data: null,
    };
  }

  const updatedAt = record.updatedAt || record.recordedAt;
  const updatedMs = new Date(updatedAt).getTime();
  const ageMs = Number.isFinite(updatedMs)
    ? Math.max(0, Date.now() - updatedMs)
    : null;
  return {
    message: "success",
    data: {
      companyVehicleUniqueId: record.companyVehicleUniqueId,
      latitude: Number(record.latitude),
      longitude: Number(record.longitude),
      updatedAt,
      placeName: record.placeName || null,
      ageSeconds: ageMs === null ? null : Math.floor(ageMs / 1000),
      stale: ageMs === null || ageMs > locationStore.STALE_AFTER_MS,
      journeyDecisionUniqueId: record.journeyDecisionUniqueId || null,
    },
  };
};

module.exports = {
  recordCompanyVehicleLocationFromJourney,
  getFleetVehicleLocation,
  resolveCompanyVehicleForJourney,
  clearJourneyCacheForTests,
};
