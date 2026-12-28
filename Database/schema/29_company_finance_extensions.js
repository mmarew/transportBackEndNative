"use strict";

// Company finance extensions
// Tables: CompanyFinanceAccount, CompanyFinanceTransfer, CompanyIncomeCollection,
//         CompanyFinanceAuditLog, CompanyFinancePeriodLock
//
// Adds cash/bank accounts and transfers, partial income collections,
// finance audit trail, and period lock controls.

module.exports = `
CREATE TABLE IF NOT EXISTS FinanceInstitution (
    financeInstitutionId BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    institutionUniqueId VARCHAR(36) NOT NULL,
    institutionName VARCHAR(120) NOT NULL,
    shortCode VARCHAR(30) NOT NULL,
    institutionType ENUM('BANK','MOBILE_MONEY') NOT NULL,
    isActive TINYINT(1) NOT NULL DEFAULT 1,
    createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uk_finance_institution_unique_id (institutionUniqueId),
    UNIQUE KEY uk_finance_institution_short_code (shortCode),
    INDEX idx_finance_institution_type (institutionType, isActive)
);

CREATE TABLE IF NOT EXISTS CompanyFinanceAccount (
    companyFinanceAccountId BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    accountUniqueId VARCHAR(36) NOT NULL,
    companyUniqueId VARCHAR(36) NOT NULL,
    accountName VARCHAR(100) NOT NULL,
    accountNumber VARCHAR(64) NULL,
    institutionUniqueId VARCHAR(36) NULL,
    accountType ENUM('CASH','BANK','MOBILE_MONEY','OTHER') NOT NULL DEFAULT 'CASH',
    isActive TINYINT(1) NOT NULL DEFAULT 1,
    createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    createdBy VARCHAR(36) NULL,
    updatedAt DATETIME NULL,
    UNIQUE KEY uk_company_finance_account_unique_id (accountUniqueId),
    INDEX idx_company_finance_account_company (companyUniqueId, isActive),
    INDEX idx_company_finance_account_institution (companyUniqueId, institutionUniqueId, accountNumber),
    CONSTRAINT fk_company_finance_account_company FOREIGN KEY (companyUniqueId) REFERENCES TransportCompany(companyUniqueId),
    CONSTRAINT fk_company_finance_account_created_by FOREIGN KEY (createdBy) REFERENCES Users(userUniqueId)
);

CREATE TABLE IF NOT EXISTS CompanyFinanceTransfer (
    companyFinanceTransferId BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    transferUniqueId VARCHAR(36) NOT NULL,
    companyUniqueId VARCHAR(36) NOT NULL,
    fromAccountUniqueId VARCHAR(36) NOT NULL,
    toAccountUniqueId VARCHAR(36) NOT NULL,
    amount DECIMAL(14,2) NOT NULL,
    transferDate DATE NOT NULL,
    reference VARCHAR(120) NULL,
    note VARCHAR(500) NULL,
    createdBy VARCHAR(36) NULL,
    createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uk_company_finance_transfer_unique_id (transferUniqueId),
    INDEX idx_company_finance_transfer_company (companyUniqueId, transferDate),
    CONSTRAINT fk_company_finance_transfer_company FOREIGN KEY (companyUniqueId) REFERENCES TransportCompany(companyUniqueId),
    CONSTRAINT fk_company_finance_transfer_from FOREIGN KEY (fromAccountUniqueId) REFERENCES CompanyFinanceAccount(accountUniqueId),
    CONSTRAINT fk_company_finance_transfer_to FOREIGN KEY (toAccountUniqueId) REFERENCES CompanyFinanceAccount(accountUniqueId),
    CONSTRAINT fk_company_finance_transfer_created_by FOREIGN KEY (createdBy) REFERENCES Users(userUniqueId)
);

CREATE TABLE IF NOT EXISTS CompanyIncomeCollection (
    companyIncomeCollectionId BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    collectionUniqueId VARCHAR(36) NOT NULL,
    companyIncomeUniqueId VARCHAR(36) NOT NULL,
    companyUniqueId VARCHAR(36) NOT NULL,
    amount DECIMAL(12,2) NOT NULL,
    collectedAt DATETIME NOT NULL,
    reference VARCHAR(120) NULL,
    recordedByUserUniqueId VARCHAR(36) NULL,
    createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uk_company_income_collection_unique_id (collectionUniqueId),
    INDEX idx_company_income_collection_income (companyIncomeUniqueId),
    CONSTRAINT fk_company_income_collection_income FOREIGN KEY (companyIncomeUniqueId) REFERENCES CompanyIncome(companyIncomeUniqueId),
    CONSTRAINT fk_company_income_collection_company FOREIGN KEY (companyUniqueId) REFERENCES TransportCompany(companyUniqueId),
    CONSTRAINT fk_company_income_collection_recorded_by FOREIGN KEY (recordedByUserUniqueId) REFERENCES Users(userUniqueId)
);

CREATE TABLE IF NOT EXISTS CompanyFinanceAuditLog (
    companyFinanceAuditLogId BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    auditLogUniqueId VARCHAR(36) NOT NULL,
    companyUniqueId VARCHAR(36) NOT NULL,
    action VARCHAR(80) NOT NULL,
    entityType VARCHAR(50) NOT NULL,
    entityUniqueId VARCHAR(80) NULL,
    actorUserUniqueId VARCHAR(36) NULL,
    oldValues JSON NULL,
    newValues JSON NULL,
    note VARCHAR(500) NULL,
    createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uk_company_finance_audit_log_unique_id (auditLogUniqueId),
    INDEX idx_company_finance_audit_log_company (companyUniqueId, createdAt),
    CONSTRAINT fk_company_finance_audit_log_company FOREIGN KEY (companyUniqueId) REFERENCES TransportCompany(companyUniqueId),
    CONSTRAINT fk_company_finance_audit_log_actor FOREIGN KEY (actorUserUniqueId) REFERENCES Users(userUniqueId)
);

CREATE TABLE IF NOT EXISTS CompanyFinancePeriodLock (
    companyFinancePeriodLockId BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    companyUniqueId VARCHAR(36) NOT NULL,
    lockedThroughDate DATE NULL,
    updatedByUserUniqueId VARCHAR(36) NULL,
    updatedAt DATETIME NULL,
    createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uk_company_finance_period_lock_company (companyUniqueId),
    CONSTRAINT fk_company_finance_period_lock_company FOREIGN KEY (companyUniqueId) REFERENCES TransportCompany(companyUniqueId)
);
`;
