"use strict";

// Receipt tax rates
// Table: TaxRate
//
// Predefined list of tax rates used on receipts. Each row has a display
// name (`taxName`) and a percentage (`rate`). The receipt issue modals read
// this list and the backend only accepts rates from the active rows.

module.exports = `
CREATE TABLE IF NOT EXISTS TaxRate (
    taxRateId INT AUTO_INCREMENT PRIMARY KEY,
    taxRateUniqueId VARCHAR(36) NOT NULL,
    taxName VARCHAR(100) NOT NULL,
    rate DECIMAL(5,2) NOT NULL,
    isActive TINYINT(1) NOT NULL DEFAULT 1,
    createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updatedAt DATETIME NULL,
    UNIQUE KEY uk_tax_rate_unique_id (taxRateUniqueId),
    UNIQUE KEY uk_tax_rate_name (taxName),
    UNIQUE KEY uk_tax_rate_value (rate)
);
`;
