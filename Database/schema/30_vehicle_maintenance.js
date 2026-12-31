"use strict";

// Vehicle maintenance and cost history.
// Tables: VehicleMaintenance
//
// A vehicle's latest maintenance record with nextDueDate on or before today
// marks the vehicle as service-due and blocks dispatch.

module.exports = `
CREATE TABLE IF NOT EXISTS VehicleMaintenance (
    maintenanceId INT AUTO_INCREMENT PRIMARY KEY,
    maintenanceUniqueId VARCHAR(36) UNIQUE NOT NULL,
    vehicleUniqueId VARCHAR(36) NOT NULL,
    companyUniqueId VARCHAR(36) NULL,
    maintenanceType ENUM('service', 'repair', 'tire', 'inspection', 'other') NOT NULL DEFAULT 'service',
    maintenanceDate DATE NOT NULL,
    odometerKm DECIMAL(12, 2) NULL,
    cost DECIMAL(14, 2) NULL,
    vendor VARCHAR(190) NULL,
    notes VARCHAR(1000) NULL,
    nextDueDate DATE NULL,
    maintenanceCreatedBy VARCHAR(36) NOT NULL,
    maintenanceCreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    maintenanceUpdatedAt DATETIME NULL,
    maintenanceDeletedAt DATETIME NULL,
    INDEX idx_vehicleMaintenance_vehicle (vehicleUniqueId),
    INDEX idx_vehicleMaintenance_company (companyUniqueId),
    INDEX idx_vehicleMaintenance_due (nextDueDate),
    FOREIGN KEY (vehicleUniqueId) REFERENCES Vehicle(vehicleUniqueId)
);
`;
