"use strict";

// CWE-799 / OTP flooding defence.
//
// One row per HASHED identity (phone or email), never the raw value. The shared
// counter is authoritative across all PM2 instances, so an attacker cannot
// multiply the limit by hitting a different process. It is deliberately kept
// independent of Users/usersCredential: the OTP-request endpoint must throttle
// unregistered numbers too, otherwise the 429 pattern itself becomes an account
// enumeration oracle (CWE-204).
//
// No foreign keys, so this slice can safely be appended at the end of the
// ordered schema list.
module.exports = `

-- Create the OtpIssuanceThrottle table (per-identity OTP request throttle)

CREATE TABLE IF NOT EXISTS OtpIssuanceThrottle (
    identityHash VARCHAR(64) NOT NULL,              -- SHA-256 of the normalized phone/email
    windowStart DATETIME NOT NULL,                  -- start of the current rolling window
    issueCount INT NOT NULL DEFAULT 0,              -- OTP requests allowed in the current window
    lastIssuedAt DATETIME NOT NULL,                 -- last allowed request (cooldown anchor)
    blockedUntil DATETIME NULL,                     -- temporary restriction after repeated abuse
    updatedAt DATETIME NOT NULL,
    PRIMARY KEY (identityHash),
    INDEX idx_otp_issuance_blocked_until (blockedUntil)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
`;
