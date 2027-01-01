"use strict";

// Company fleet vehicle location.
// Tables:
//   CompanyVehicleLocationLatest - one latest GPS row per fleet vehicle.
//   CompanyVehicleLocationPoint  - GPS history written on each driver update.
//
// Company and vehicle ids are not stored here. CompanyVehicle already holds
// them, so read them with a join on companyVehicleUniqueId.
//
// The driver app sends the fix (with the place name it resolved) through
// POST /api/journeyRoutePoints. The backend stores it here so every screen can
// read the latest fleet location from one table.

module.exports = `
CREATE TABLE IF NOT EXISTS CompanyVehicleLocationLatest (
    locationLatestId INT AUTO_INCREMENT PRIMARY KEY,
    locationLatestUniqueId VARCHAR(36) NOT NULL,
    companyVehicleUniqueId VARCHAR(36) NOT NULL,
    journeyDecisionUniqueId VARCHAR(36) NULL,
    latitude DECIMAL(10, 7) NOT NULL,
    longitude DECIMAL(10, 7) NOT NULL,
    placeName VARCHAR(255) NULL,
    recordedAt DATETIME NOT NULL,
    locationLatestCreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    locationLatestUpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_companyVehLocLatest_uniqueId (locationLatestUniqueId),
    UNIQUE KEY uq_companyVehLocLatest_companyVehicle (companyVehicleUniqueId),
    INDEX idx_companyVehLocLatest_recordedAt (recordedAt),
    FOREIGN KEY (companyVehicleUniqueId) REFERENCES CompanyVehicle(companyVehicleUniqueId)
);

CREATE TABLE IF NOT EXISTS CompanyVehicleLocationPoint (
    locationPointId INT AUTO_INCREMENT PRIMARY KEY,
    locationPointUniqueId VARCHAR(36) UNIQUE NOT NULL,
    companyVehicleUniqueId VARCHAR(36) NOT NULL,
    journeyDecisionUniqueId VARCHAR(36) NULL,
    latitude DECIMAL(10, 7) NOT NULL,
    longitude DECIMAL(10, 7) NOT NULL,
    placeName VARCHAR(255) NULL,
    recordedAt DATETIME NOT NULL,
    locationPointCreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_companyVehLocPoint_vehicle (companyVehicleUniqueId, recordedAt),
    INDEX idx_companyVehLocPoint_journey (journeyDecisionUniqueId),
    FOREIGN KEY (companyVehicleUniqueId) REFERENCES CompanyVehicle(companyVehicleUniqueId)
);
`;
