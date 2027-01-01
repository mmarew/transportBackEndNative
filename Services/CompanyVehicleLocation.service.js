"use strict";

const { v4: uuidv4 } = require("uuid");
const { db } = require("./CompanyHelper.service");
const { currentDate } = require("../Utils/CurrentDate");
const logger = require("../Utils/logger");

const normalizePlaceName = (placeName) =>
  typeof placeName === "string" && placeName.trim()
    ? placeName.trim().slice(0, 255)
    : null;

/**
 * Save one fleet vehicle GPS fix. Upserts the latest row and appends one
 * history row. Never throws: location is best-effort and must not break the
 * caller (route point write or socket event).
 * @returns {Promise<boolean>} true when the rows were written.
 */
const saveCompanyVehicleLocation = async ({
  companyVehicleUniqueId,
  journeyDecisionUniqueId = null,
  latitude,
  longitude,
  placeName = null,
  recordedAt = null,
} = {}) => {
  try {
    if (!companyVehicleUniqueId) {
      return false;
    }
    const lat = Number(latitude);
    const lng = Number(longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return false;

    const now = currentDate();
    const fixTime = recordedAt || now;
    const place = normalizePlaceName(placeName);

    await db().query(
      `INSERT INTO CompanyVehicleLocationLatest
        (locationLatestUniqueId, companyVehicleUniqueId,
         journeyDecisionUniqueId, latitude, longitude, placeName, recordedAt,
         locationLatestCreatedAt, locationLatestUpdatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         journeyDecisionUniqueId = VALUES(journeyDecisionUniqueId),
         latitude = VALUES(latitude),
         longitude = VALUES(longitude),
         placeName = VALUES(placeName),
         recordedAt = VALUES(recordedAt),
         locationLatestUpdatedAt = VALUES(locationLatestUpdatedAt)`,
      [
        uuidv4(),
        companyVehicleUniqueId,
        journeyDecisionUniqueId || null,
        lat,
        lng,
        place,
        fixTime,
        now,
        now,
      ],
    );

    await db().query(
      `INSERT INTO CompanyVehicleLocationPoint
        (locationPointUniqueId, companyVehicleUniqueId,
         journeyDecisionUniqueId, latitude, longitude, placeName, recordedAt,
         locationPointCreatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        uuidv4(),
        companyVehicleUniqueId,
        journeyDecisionUniqueId || null,
        lat,
        lng,
        place,
        fixTime,
        now,
      ],
    );
    return true;
  } catch (error) {
    logger.debug("saveCompanyVehicleLocation failed", {
      error: error.message,
    });
    return false;
  }
};

const mapLatestRow = (row) => {
  if (!row) return null;
  const updatedAt = row.recordedAt;
  return {
    companyVehicleUniqueId: row.companyVehicleUniqueId,
    journeyDecisionUniqueId: row.journeyDecisionUniqueId || null,
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    placeName: row.placeName || null,
    recordedAt: updatedAt,
    updatedAt,
  };
};

/**
 * Latest stored location for one fleet vehicle, or null.
 */
const getLatestCompanyVehicleLocation = async (companyVehicleUniqueId) => {
  if (!companyVehicleUniqueId) return null;
  try {
    const [rows] = await db().query(
      `SELECT companyVehicleUniqueId, journeyDecisionUniqueId, latitude,
              longitude, placeName, recordedAt
         FROM CompanyVehicleLocationLatest
        WHERE companyVehicleUniqueId = ?
        LIMIT 1`,
      [companyVehicleUniqueId],
    );
    return mapLatestRow(rows?.[0]);
  } catch (error) {
    logger.debug("getLatestCompanyVehicleLocation failed", {
      error: error.message,
    });
    return null;
  }
};

/**
 * Latest stored locations for many fleet vehicles, keyed by
 * companyVehicleUniqueId. Never throws.
 */
const getLatestCompanyVehicleLocations = async (companyVehicleUniqueIds = []) => {
  const ids = [...new Set((companyVehicleUniqueIds || []).filter(Boolean))];
  const byVehicle = new Map();
  if (ids.length === 0) return byVehicle;
  try {
    const [rows] = await db().query(
      `SELECT companyVehicleUniqueId, journeyDecisionUniqueId, latitude,
              longitude, placeName, recordedAt
         FROM CompanyVehicleLocationLatest
        WHERE companyVehicleUniqueId IN (?)`,
      [ids],
    );
    for (const row of rows || []) {
      const mapped = mapLatestRow(row);
      if (mapped) byVehicle.set(mapped.companyVehicleUniqueId, mapped);
    }
  } catch (error) {
    logger.debug("getLatestCompanyVehicleLocations failed", {
      error: error.message,
    });
  }
  return byVehicle;
};

module.exports = {
  saveCompanyVehicleLocation,
  getLatestCompanyVehicleLocation,
  getLatestCompanyVehicleLocations,
};
