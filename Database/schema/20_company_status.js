"use strict";

// Company status tracking — one current row per company, with audit history.
module.exports = `
CREATE TABLE IF NOT EXISTS CompanyStatuses (
    statusId INT AUTO_INCREMENT PRIMARY KEY,
    statusUniqueId VARCHAR(36) UNIQUE NOT NULL,
    statusName VARCHAR(100) UNIQUE NOT NULL,
    statusDescription VARCHAR(255) NULL,
    statusCreatedBy VARCHAR(36) NOT NULL,
    statusUpdatedBy VARCHAR(36) NULL,
    statusUpdatedAt DATETIME NULL,
    statusDeletedBy VARCHAR(36) NULL,
    statusDeletedAt DATETIME NULL,
    statusCreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (statusCreatedBy) REFERENCES Users(userUniqueId)
);

CREATE TABLE IF NOT EXISTS CompanyStatusCurrent (
    companyStatusId INT AUTO_INCREMENT PRIMARY KEY,
    companyStatusUniqueId VARCHAR(36) UNIQUE NOT NULL,
    companyUniqueId VARCHAR(36) NOT NULL,
    statusId INT NOT NULL,
    companyStatusDescription TEXT NULL,
    companyStatusChangedBy VARCHAR(36) NOT NULL,
    companyStatusCurrentVersion INT NOT NULL DEFAULT 1,
    changedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_company_status_current_company (companyUniqueId),
    FOREIGN KEY (companyUniqueId) REFERENCES TransportCompany(companyUniqueId) ON DELETE CASCADE,
    FOREIGN KEY (statusId) REFERENCES CompanyStatuses(statusId),
    FOREIGN KEY (companyStatusChangedBy) REFERENCES Users(userUniqueId),
    INDEX idx_companyStatusCurrent_status (statusId)
);

CREATE TABLE IF NOT EXISTS CompanyStatusHistory (
    companyStatusHistoryId INT AUTO_INCREMENT PRIMARY KEY,
    companyStatusUniqueId VARCHAR(36) UNIQUE NOT NULL,
    companyUniqueId VARCHAR(36) NOT NULL,
    statusId INT NOT NULL,
    oldStatusId INT NULL,
    changedBy VARCHAR(36) NOT NULL,
    changedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    reason VARCHAR(255) NULL,
    FOREIGN KEY (companyUniqueId) REFERENCES TransportCompany(companyUniqueId) ON DELETE CASCADE,
    FOREIGN KEY (statusId) REFERENCES CompanyStatuses(statusId),
    FOREIGN KEY (oldStatusId) REFERENCES CompanyStatuses(statusId),
    FOREIGN KEY (changedBy) REFERENCES Users(userUniqueId),
    INDEX idx_companyStatusHistory_company (companyUniqueId),
    INDEX idx_companyStatusHistory_status (statusId),
    INDEX idx_companyStatusHistory_changedAt (changedAt)
);`;
