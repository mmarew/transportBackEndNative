"use strict";

const AppError = require("../Utils/AppError");
const logger = require("../Utils/logger");
const { db, assertCompanyAccess } = require("./CompanyHelper.service");
const locationStore = require("../Utils/CompanyVehicleLocationStore");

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
    return cached.companyVehicleUniqueId;
  }

  const [rows] = await db().query(
    `SELECT cv.companyVehicleUniqueId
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
  const companyVehicleUniqueId = rows?.[0]?.companyVehicleUniqueId || null;
  journeyVehicleCache.set(journeyDecisionUniqueId, {
    companyVehicleUniqueId,
    expiresAt: now + JOURNEY_CACHE_MS,
  });
  return companyVehicleUniqueId;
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
} = {}) => {
  try {
    if (!journeyDecisionUniqueId) return false;
    const lat = Number(latitude);
    const lng = Number(longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;

    const companyVehicleUniqueId =
      await resolveCompanyVehicleForJourney(journeyDecisionUniqueId);
    if (!companyVehicleUniqueId) return false;

    await locationStore.saveCompanyVehicleLocation({
      companyVehicleUniqueId,
      latitude: lat,
      longitude: lng,
      journeyDecisionUniqueId,
      recordedAt,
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

  const record = await locationStore.getCompanyVehicleLocation(
    companyVehicleUniqueId,
  );
  if (!record) {
    return {
      message: "success",
      data: null,
    };
  }

  const updatedMs = new Date(record.updatedAt).getTime();
  const ageMs = Number.isFinite(updatedMs) ? Math.max(0, Date.now() - updatedMs) : null;
  return {
    message: "success",
    data: {
      companyVehicleUniqueId: record.companyVehicleUniqueId,
      latitude: record.latitude,
      longitude: record.longitude,
      updatedAt: record.updatedAt,
      ageSeconds: ageMs === null ? null : Math.floor(ageMs / 1000),
      stale:
        ageMs === null || ageMs > locationStore.STALE_AFTER_MS,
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
