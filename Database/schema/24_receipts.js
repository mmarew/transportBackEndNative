"use strict";

// receipts
// Tables: PlatformTaxProfile, JobRecite
//
// Generic fiscal receipt model. Transport journeys are the first job type;
// goods sales can reuse the same table with a different jobType/jobUniqueId.
// Receipts are issued at delivery/job completion (go-forward only).
module.exports = `

-- PlatformTaxProfile: single-row platform issuer/VAT configuration.
-- VAT rate/mode come from here (not from request body).
CREATE TABLE IF NOT EXISTS PlatformTaxProfile (
    platformTaxProfileId INT AUTO_INCREMENT PRIMARY KEY,
    platformTaxProfileUniqueId VARCHAR(36) UNIQUE NOT NULL,
    vatRate DECIMAL(5,2) NOT NULL DEFAULT 0.00,
    vatMode ENUM('inclusive', 'exclusive') NOT NULL DEFAULT 'exclusive',
    defaultCurrency CHAR(3) NOT NULL DEFAULT 'ETB',
    issuerName VARCHAR(255) NULL,
    issuerTin VARCHAR(50) NULL,
    issuerVatRegistrationNumber VARCHAR(100) NULL,
    issuerAddress VARCHAR(500) NULL,
    issuerPhone VARCHAR(50) NULL,
    createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    createdBy VARCHAR(36) NULL,
    updatedAt DATETIME NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
    updatedBy VARCHAR(36) NULL,
    FOREIGN KEY (createdBy) REFERENCES Users(userUniqueId),
    FOREIGN KEY (updatedBy) REFERENCES Users(userUniqueId)
);

-- JobRecite: immutable fiscal receipt record per completed job.
-- jobUniqueId is the only business linkage (transport: journeyUniqueId; off-platform: server UUID).
-- companyJobId is per-company sequence (not MySQL auto-increment).
CREATE TABLE IF NOT EXISTS JobRecite (
    jobReciteId BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    jobReciteUniqueId VARCHAR(36) NOT NULL,
    receiptNumber VARCHAR(60) NULL,

    companyUniqueId VARCHAR(36) NOT NULL,
    companyJobId INT UNSIGNED NOT NULL,

    jobType ENUM('TRANSPORT_JOURNEY', 'GOODS_SALE', 'OTHER') NOT NULL,
    jobSource ENUM('PLATFORM_JOURNEY', 'OFF_PLATFORM', 'MANUAL_INCOME') NOT NULL DEFAULT 'PLATFORM_JOURNEY',
    jobUniqueId VARCHAR(36) NOT NULL,
    -- One receipt per income; also the link for non-journey manual income.
    companyIncomeUniqueId VARCHAR(36) NULL,
    externalJobReference VARCHAR(100) NULL,
    idempotencyKey VARCHAR(128) NULL,
    transactionType ENUM('JOB_COMPLETION') NOT NULL DEFAULT 'JOB_COMPLETION',
    receiptStatus ENUM('awaiting_company', 'draft', 'pending_fiscal', 'issued', 'fiscal_failed', 'voided')
        NOT NULL DEFAULT 'awaiting_company',
    receiptSource ENUM('MANUAL_GENERATE', 'MANUAL_OFF_PLATFORM', 'AUTO_COMPLETION') NOT NULL DEFAULT 'MANUAL_GENERATE',
    generatedByUserUniqueId VARCHAR(36) NULL,

    vatRate DECIMAL(5,2) NOT NULL DEFAULT 0.00,
    vatMode ENUM('inclusive', 'exclusive') NOT NULL DEFAULT 'exclusive',
    netAmount DECIMAL(10,2) NOT NULL,
    vatAmount DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    totalAmount DECIMAL(10,2) NOT NULL,
    currency CHAR(3) NOT NULL DEFAULT 'ETB',
    paymentStatus ENUM('unpaid', 'paid', 'settled_external') NOT NULL DEFAULT 'unpaid',

    customerSnapshot JSON NOT NULL,
    serviceSnapshot JSON NOT NULL,
    issuerSnapshot JSON NULL,

    fiscalProvider VARCHAR(50) NULL,
    fiscalEnvironment ENUM('sandbox', 'production') NULL,
    fiscalIdempotencyKey VARCHAR(128) NULL,
    fiscalRequestPayload JSON NULL,
    fiscalResponsePayload JSON NULL,
    fiscalReceiptId VARCHAR(100) NULL,
    fiscalReceiptNumber VARCHAR(100) NULL,
    fiscalVerificationCode VARCHAR(255) NULL,
    fiscalQrData TEXT NULL,
    fiscalStatus VARCHAR(30) NULL,
    fiscalSubmittedAt DATETIME NULL,
    fiscalAcknowledgedAt DATETIME NULL,
    fiscalLastErrorCode VARCHAR(100) NULL,
    fiscalLastErrorMessage TEXT NULL,
    fiscalRetryCount INT UNSIGNED NOT NULL DEFAULT 0,

    -- EIMS/MoR fiscal traceability (populated on submission/acknowledgement).
    eimsDocumentType VARCHAR(20) NULL,
    eimsDocumentNumber VARCHAR(100) NULL,
    eimsInvoiceCounter VARCHAR(50) NULL,
    eimsPreviousIrn VARCHAR(100) NULL,
    eimsIrn VARCHAR(100) NULL,
    eimsRrn VARCHAR(100) NULL,
    eimsSignedQr TEXT NULL,
    eimsSignedInvoice LONGTEXT NULL,
    eimsInvoiceSignature TEXT NULL,
    eimsAckDate VARCHAR(50) NULL,
    eimsCancelledAt DATETIME NULL,
    eimsCancelResponse JSON NULL,
    eimsLastAttemptAt DATETIME NULL,

    jobCompletedAt DATETIME NOT NULL,
    issuedAt DATETIME NULL,
    issuedByUserUniqueId VARCHAR(36) NULL,
    voidedAt DATETIME NULL,
    voidedByUserUniqueId VARCHAR(36) NULL,
    voidReason VARCHAR(255) NULL,
    notes TEXT NULL,

    createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    createdBy VARCHAR(36) NULL,
    updatedAt DATETIME NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
    updatedBy VARCHAR(36) NULL,

    UNIQUE KEY uk_job_recite_unique_id (jobReciteUniqueId),
    UNIQUE KEY uk_job_recite_company_job (companyUniqueId, companyJobId),
    UNIQUE KEY uk_job_recite_company_income (companyIncomeUniqueId),
    UNIQUE KEY uk_job_recite_job_tx (jobType, jobUniqueId, transactionType),
    UNIQUE KEY uk_job_recite_company_number (companyUniqueId, receiptNumber),
    UNIQUE KEY uk_job_recite_fiscal_idempotency (fiscalIdempotencyKey),
    UNIQUE KEY uk_job_recite_company_idempotency (companyUniqueId, idempotencyKey),
    KEY idx_job_recite_status (receiptStatus),
    KEY idx_job_recite_completed_at (jobCompletedAt),
    KEY idx_job_recite_fiscal_receipt_id (fiscalReceiptId),
    KEY idx_job_recite_eims_irn (eimsIrn),
    KEY idx_job_recite_company (companyUniqueId),
    CONSTRAINT fk_job_recite_company
        FOREIGN KEY (companyUniqueId) REFERENCES TransportCompany(companyUniqueId),
    CONSTRAINT fk_job_recite_generated_by
        FOREIGN KEY (generatedByUserUniqueId) REFERENCES Users(userUniqueId),
    CONSTRAINT fk_job_recite_issued_by
        FOREIGN KEY (issuedByUserUniqueId) REFERENCES Users(userUniqueId),
    CONSTRAINT fk_job_recite_voided_by
        FOREIGN KEY (voidedByUserUniqueId) REFERENCES Users(userUniqueId)
);

-- JobReciteEvent: append-only audit trail for receipt lifecycle and EIMS attempts.
-- Request/response payloads are sanitized before storage (no tokens/private keys).
CREATE TABLE IF NOT EXISTS JobReciteEvent (
    jobReciteEventId BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    jobReciteEventUniqueId VARCHAR(36) NOT NULL,
    jobReciteUniqueId VARCHAR(36) NOT NULL,
    eventType VARCHAR(50) NOT NULL,
    eventStatus VARCHAR(30) NULL,
    fiscalProvider VARCHAR(50) NULL,
    requestPayload JSON NULL,
    responsePayload JSON NULL,
    errorCode VARCHAR(100) NULL,
    errorMessage TEXT NULL,
    actorUserUniqueId VARCHAR(36) NULL,
    createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uk_job_recite_event_unique_id (jobReciteEventUniqueId),
    KEY idx_job_recite_event_receipt (jobReciteUniqueId, createdAt),
    CONSTRAINT fk_job_recite_event_receipt
        FOREIGN KEY (jobReciteUniqueId) REFERENCES JobRecite(jobReciteUniqueId),
    CONSTRAINT fk_job_recite_event_actor
        FOREIGN KEY (actorUserUniqueId) REFERENCES Users(userUniqueId)
);
`;
