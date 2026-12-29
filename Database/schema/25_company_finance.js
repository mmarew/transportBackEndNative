"use strict";

// Company finance
// Tables: CompanyExpenseType, CompanyExpense, CompanyIncomeType, CompanyIncome
//
// Company expenses must reference a seeded/managed CompanyExpenseType.
// Company incomes are either manual (fees/other) or system-derived from
// completed journeys. Journey-derived income snapshots the ownership/job-source
// split so later fleet/ownership changes do not rewrite history.

module.exports = `
CREATE TABLE IF NOT EXISTS CompanyExpenseType (
    companyExpenseTypeId INT AUTO_INCREMENT PRIMARY KEY,
    companyExpenseTypeUniqueId VARCHAR(36) NOT NULL,
    expenseTypeKey VARCHAR(80) NOT NULL,
    expenseTypeName VARCHAR(150) NOT NULL,
    description VARCHAR(500) NULL,
    isActive TINYINT(1) NOT NULL DEFAULT 1,
    createdBy VARCHAR(36) NULL,
    updatedBy VARCHAR(36) NULL,
    deletedBy VARCHAR(36) NULL,
    createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updatedAt DATETIME NULL,
    deletedAt DATETIME NULL,
    UNIQUE KEY uk_company_expense_type_unique_id (companyExpenseTypeUniqueId),
    UNIQUE KEY uk_company_expense_type_key (expenseTypeKey),
    INDEX idx_company_expense_type_active (isActive, deletedAt),
    CONSTRAINT fk_company_expense_type_created_by FOREIGN KEY (createdBy) REFERENCES Users(userUniqueId),
    CONSTRAINT fk_company_expense_type_updated_by FOREIGN KEY (updatedBy) REFERENCES Users(userUniqueId),
    CONSTRAINT fk_company_expense_type_deleted_by FOREIGN KEY (deletedBy) REFERENCES Users(userUniqueId)
);

CREATE TABLE IF NOT EXISTS CompanyIncomeType (
    companyIncomeTypeId INT AUTO_INCREMENT PRIMARY KEY,
    companyIncomeTypeUniqueId VARCHAR(36) NOT NULL,
    incomeTypeKey VARCHAR(80) NOT NULL,
    incomeTypeName VARCHAR(150) NOT NULL,
    description VARCHAR(500) NULL,
    isActive TINYINT(1) NOT NULL DEFAULT 1,
    createdBy VARCHAR(36) NULL,
    updatedBy VARCHAR(36) NULL,
    deletedBy VARCHAR(36) NULL,
    createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updatedAt DATETIME NULL,
    deletedAt DATETIME NULL,
    UNIQUE KEY uk_company_income_type_unique_id (companyIncomeTypeUniqueId),
    UNIQUE KEY uk_company_income_type_key (incomeTypeKey),
    INDEX idx_company_income_type_active (isActive, deletedAt),
    CONSTRAINT fk_company_income_type_created_by FOREIGN KEY (createdBy) REFERENCES Users(userUniqueId),
    CONSTRAINT fk_company_income_type_updated_by FOREIGN KEY (updatedBy) REFERENCES Users(userUniqueId),
    CONSTRAINT fk_company_income_type_deleted_by FOREIGN KEY (deletedBy) REFERENCES Users(userUniqueId)
);

CREATE TABLE IF NOT EXISTS CompanyExpense (
    companyExpenseId BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    companyExpenseUniqueId VARCHAR(36) NOT NULL,
    companyUniqueId VARCHAR(36) NOT NULL,
    companyExpenseTypeUniqueId VARCHAR(36) NOT NULL,
    amount DECIMAL(12,2) NOT NULL,
    currency CHAR(3) NOT NULL DEFAULT 'ETB',
    expenseDate DATETIME NOT NULL,
    vehicleUniqueId VARCHAR(36) NULL,
    driverUserUniqueId VARCHAR(36) NULL,
    journeyUniqueId VARCHAR(36) NULL,
    reference VARCHAR(120) NULL,
    attachmentUrl VARCHAR(1000) NULL,
    accountUniqueId VARCHAR(36) NULL,
    note TEXT NULL,
    recordedByUserUniqueId VARCHAR(36) NULL,
    createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updatedAt DATETIME NULL,
    deletedAt DATETIME NULL,
    deletedBy VARCHAR(36) NULL,
    UNIQUE KEY uk_company_expense_unique_id (companyExpenseUniqueId),
    INDEX idx_company_expense_company_date (companyUniqueId, expenseDate),
    INDEX idx_company_expense_type (companyExpenseTypeUniqueId),
    INDEX idx_company_expense_journey (journeyUniqueId),
    CONSTRAINT fk_company_expense_company FOREIGN KEY (companyUniqueId) REFERENCES TransportCompany(companyUniqueId),
    CONSTRAINT fk_company_expense_type FOREIGN KEY (companyExpenseTypeUniqueId) REFERENCES CompanyExpenseType(companyExpenseTypeUniqueId),
    CONSTRAINT fk_company_expense_vehicle FOREIGN KEY (vehicleUniqueId) REFERENCES Vehicle(vehicleUniqueId),
    CONSTRAINT fk_company_expense_driver FOREIGN KEY (driverUserUniqueId) REFERENCES Users(userUniqueId),
    CONSTRAINT fk_company_expense_journey FOREIGN KEY (journeyUniqueId) REFERENCES Journey(journeyUniqueId),
    CONSTRAINT fk_company_expense_recorded_by FOREIGN KEY (recordedByUserUniqueId) REFERENCES Users(userUniqueId),
    CONSTRAINT fk_company_expense_deleted_by FOREIGN KEY (deletedBy) REFERENCES Users(userUniqueId)
);

CREATE TABLE IF NOT EXISTS CompanyIncome (
    companyIncomeId BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    companyIncomeUniqueId VARCHAR(36) NOT NULL,
    companyUniqueId VARCHAR(36) NOT NULL,
    companyIncomeTypeUniqueId VARCHAR(36) NOT NULL,
    sourceType ENUM('JOURNEY_SETTLEMENT','MANUAL') NOT NULL DEFAULT 'MANUAL',
    journeyUniqueId VARCHAR(36) NULL,
    journeyDecisionUniqueId VARCHAR(36) NULL,
    assignmentUniqueId VARCHAR(36) NULL,
    vehicleUniqueId VARCHAR(36) NULL,
    driverUserUniqueId VARCHAR(36) NULL,
    grossAmount DECIMAL(12,2) NOT NULL,
    companyIncomeAmount DECIMAL(12,2) NOT NULL,
    supporterPayoutAmount DECIMAL(12,2) NULL,
    supporterPayoutStatus ENUM('PENDING','PAID') NOT NULL DEFAULT 'PENDING',
    supporterPayoutPaidAt DATETIME NULL,
    supporterPayoutReference VARCHAR(120) NULL,
    commissionRatePercent DECIMAL(6,2) NULL,
    vehicleRelation ENUM('OWN','SUPPORTER','UNKNOWN') NULL,
    jobSource ENUM('COMPANY_ASSIGNED','SUPPORTER_DIRECT','MANUAL','UNKNOWN') NULL,
    -- Accrual/settlement state: journey-derived rows are ACCRUED at delivery
    -- completion; later cash collection via JourneyPayments transitions them
    -- to SETTLED instead of inserting a duplicate income row.
    settlementStatus ENUM('ACCRUED','SETTLED','REVERSED') NOT NULL DEFAULT 'ACCRUED',
    paymentUniqueId VARCHAR(36) NULL,
    settledAt DATETIME NULL,
    settlementReference VARCHAR(120) NULL,
    currency CHAR(3) NOT NULL DEFAULT 'ETB',
    incomeDate DATETIME NOT NULL,
    reference VARCHAR(120) NULL,
    idempotencyKey VARCHAR(191) NULL,
    accountUniqueId VARCHAR(36) NULL,
    note TEXT NULL,
    recordedByUserUniqueId VARCHAR(36) NULL,
    createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updatedAt DATETIME NULL,
    deletedAt DATETIME NULL,
    deletedBy VARCHAR(36) NULL,
    UNIQUE KEY uk_company_income_unique_id (companyIncomeUniqueId),
    UNIQUE KEY uk_company_income_idempotency (idempotencyKey),
    INDEX idx_company_income_company_date (companyUniqueId, incomeDate),
    INDEX idx_company_income_settlement (companyUniqueId, settlementStatus, incomeDate),
    INDEX idx_company_income_type (companyIncomeTypeUniqueId),
    INDEX idx_company_income_journey (journeyUniqueId),
    CONSTRAINT fk_company_income_company FOREIGN KEY (companyUniqueId) REFERENCES TransportCompany(companyUniqueId),
    CONSTRAINT fk_company_income_type FOREIGN KEY (companyIncomeTypeUniqueId) REFERENCES CompanyIncomeType(companyIncomeTypeUniqueId),
    CONSTRAINT fk_company_income_payment FOREIGN KEY (paymentUniqueId) REFERENCES JourneyPayments(paymentUniqueId),
    CONSTRAINT fk_company_income_journey FOREIGN KEY (journeyUniqueId) REFERENCES Journey(journeyUniqueId),
    CONSTRAINT fk_company_income_journey_decision FOREIGN KEY (journeyDecisionUniqueId) REFERENCES JourneyDecisions(journeyDecisionUniqueId),
    CONSTRAINT fk_company_income_assignment FOREIGN KEY (assignmentUniqueId) REFERENCES CompanyBidVehicleAssignment(assignmentUniqueId),
    CONSTRAINT fk_company_income_vehicle FOREIGN KEY (vehicleUniqueId) REFERENCES Vehicle(vehicleUniqueId),
    CONSTRAINT fk_company_income_driver FOREIGN KEY (driverUserUniqueId) REFERENCES Users(userUniqueId),
    CONSTRAINT fk_company_income_recorded_by FOREIGN KEY (recordedByUserUniqueId) REFERENCES Users(userUniqueId),
    CONSTRAINT fk_company_income_deleted_by FOREIGN KEY (deletedBy) REFERENCES Users(userUniqueId)
);
`;
