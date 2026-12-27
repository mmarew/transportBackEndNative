"use strict";

// Dedicated company job-balance ledger (separate from the app-usage wallet in
// UserBalance). One row per actual cash movement (income, expense, reversal),
// carrying a running closingBalance so the current net balance is a single-row
// lookup by latest posting — no summing years of transactions.

module.exports = `
CREATE TABLE IF NOT EXISTS CompanyBalancePosting (
    companyBalancePostingId BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    companyBalancePostingUniqueId VARCHAR(36) UNIQUE NOT NULL,
    companyUniqueId VARCHAR(36) NOT NULL,
    sourceType ENUM('INCOME','EXPENSE','REVERSAL','OPENING','TRANSFER') NOT NULL,
    sourceUniqueId VARCHAR(80) NOT NULL,
    accountUniqueId VARCHAR(36) NULL,
    sourceDate DATE NULL,
    amount DECIMAL(14,2) NOT NULL,
    openingBalance DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    closingBalance DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    balanceDate DATE NOT NULL,
    description VARCHAR(255) NULL,
    createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uk_company_balance_posting_source (sourceType, sourceUniqueId),
    INDEX idx_company_balance_posting_company_id (companyUniqueId, companyBalancePostingId),
    INDEX idx_company_balance_posting_company_date (companyUniqueId, balanceDate),
    INDEX idx_company_balance_posting_account (accountUniqueId),
    CONSTRAINT fk_company_balance_posting_company FOREIGN KEY (companyUniqueId) REFERENCES TransportCompany(companyUniqueId)
);
`;
