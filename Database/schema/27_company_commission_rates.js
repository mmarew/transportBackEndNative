"use strict";

// Company income commission rates
// Table: companyIncomeCommission
//
// Each company sets its own share of the gross amount for supporter jobs.
// One row per rate version: a newer rate closes the previous row with
// effectiveTo instead of overwriting it, so history stays intact. No seed
// rows: each company's Owner/Manager inserts its own values.
// Company-owned vehicles (OWN) stay fixed at 100% in computeCompanyIncome().

module.exports = `
CREATE TABLE IF NOT EXISTS companyIncomeCommission (
    companyIncomeCommissionId BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    companyIncomeCommissionUniqueId VARCHAR(36) NOT NULL,
    companyUniqueId VARCHAR(36) NOT NULL,
    jobSource ENUM('COMPANY_ASSIGNED','SUPPORTER_DIRECT','OTHERS') NOT NULL,
    commissionRatePercent DECIMAL(5,2) NOT NULL,
    effectiveFrom DATETIME NOT NULL,
    effectiveTo DATETIME NULL,
    isActive TINYINT(1) NOT NULL DEFAULT 1,
    note VARCHAR(500) NULL,
    createdBy VARCHAR(36) NULL,
    createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updatedAt DATETIME NULL,
    deletedAt DATETIME NULL,
    UNIQUE KEY uk_company_income_commission_unique_id (companyIncomeCommissionUniqueId),
    INDEX idx_company_income_commission_lookup (companyUniqueId, jobSource, effectiveFrom),
    CONSTRAINT fk_company_income_commission_company FOREIGN KEY (companyUniqueId) REFERENCES TransportCompany(companyUniqueId),
    CONSTRAINT fk_company_income_commission_created_by FOREIGN KEY (createdBy) REFERENCES Users(userUniqueId)
);
`;
