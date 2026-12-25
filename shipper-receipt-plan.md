# Shipper Receipt Issuance Plan

## Status
- Plan only. No code changed.
- Date: 2026-12-17 (updated with product/finance and receipt-party answers)
- Scope: product/technical plan for issuing receipts for completed journeys.

## Problem
The platform needs to issue a receipt for each successful completed journey. The team also needed to decide transaction trigger, TIN capture, receipt party, amount source, VAT, fiscal integration, and who issues the receipt.

## Confirmed Product/Finance Decisions
1. **Receipt party:** always the **transport company**. Every driver must belong to a company. If a driver completes a job without a direct company link, the driver's company takes the money and issues the receipt.
2. **Issuing flow:** **manual receipt issue by the company is the better option.** Real flow today: driver does the job and informs the company → the company issues the receipt → the company takes the money.
3. **Receipt trigger:** receipt is required at **delivery completion** (successful journey completion), not at money received. Completion starts the flow; issuing happens when the company generates the receipt.
4. **TIN:** TIN is **optional**. Issue receipts without TIN. Capture it when it exists.
5. **Amount:** `JourneyDecisions.shippingCostByDriver` (agreed cost proposed by driver). If it is null, use `ShipperRequest.shippingCost`. This matches the existing code in `complete.service.js`: `paymentAmount = shippingCostByDriver ?? shippingCost`.
6. **VAT:** include VAT fields now. VAT rate is `0%` or `15%`; support VAT-inclusive and VAT-exclusive pricing. **VAT rate and mode come from the platform tax profile, not from the request body.**
7. **Fiscal integration:** integrate with an **Ethiopian e-receipt / e-invoicing / fiscal system**. Internal PDF/HTML alone is not the final MVP target.
8. **Existing completed journeys backfill:** **No backfill.** Go-forward only.
9. **Subscription journeys:** also produce a receipt (one per completed journey), same amount rule.
10. **Off-platform jobs:** a driver may do a job without our platform. The job still needs a receipt from our platform because companies use our apps. Company admin can create a receipt for an off-platform job with manual job details.

## Current System Reality (from codebase)

### 1. "Receipt" already means POD photo evidence
The codebase already uses "receipt" for proof-of-delivery photos:
- `POST /api/deliveryConfirmations/receipt` submits receipt photos (`Routes/DeliveryConfirmation.routes.js`).
- `submitReceiptPhotos` / `createReceiptConfirmation` create a `DeliveryConfirmation` with `source='RECEIPT_AUTO'` and status `CONFIRMED` (`Services/DeliveryConfirmation/create-receipt.service.js`).
- Journey completion auto-confirms POD only when `isPodRequired=false` (`Services/DriverRequest/journeyManagement/complete.service.js`).

**Plan decision:** use a distinct name for fiscal receipts, e.g. **Company Journey Receipt** / **Fiscal Receipt**. Do not overload "POD receipt photo".

### 2. Journey completion is the delivery-success event
- Driver completes a journey via `completeJourney` (`Services/DriverRequest/journeyManagement/complete.service.js`).
- Completion sets journey status to `journeyCompleted` (9), records completion GPS/time, closes the queue slot when applicable, and notifies the company (`notifyCompanyOnDriverAction`).
- A second completion is rejected. There is no row lock on the journey row.

### 3. Company resolution for the driver
- `CompanyMembership` links a user (role `driver`) to a `TransportCompany`. A driver can be in one company at a time (unique `companyUniqueId, userUniqueId`, status `active`).
- Company-assignment journeys also link `ShipperRequest.targetCompanyUniqueId` / `ShipperRequestBatch.targetCompanyUniqueId` and `CompanyBidVehicleAssignment`.
- **Receipt party resolution order:**
  1. `ShipperRequest.targetCompanyUniqueId` or `ShipperRequestBatch.targetCompanyUniqueId` (company-target / batch company)
  2. `CompanyBidVehicleAssignment` company for this journey decision
  3. Driver's active `CompanyMembership` company
  4. If none found: receipt cannot be created; store `fiscal_failed` / status `awaiting_company`, do not block completion. Admin can fix the company link and generate again.
- Queue org (`ShipperRequestBatch.queueOrganizationUniqueId`) is not the receipt party.

### 4. Money fields exist, but "shipper paid" is not a first-class event
- `ShipperRequest` / `ShipperRequestBatch` carry `shippingCost`.
- `JourneyDecisions` carry `shippingCostByDriver` (company decision inserts `shippingCostByDriver = prRow.shippingCost || 0`).
- `UserDeposit` / `UserBalance` / `Commission` track platform balance/commission flows, not a shipper payment for one journey.
- `JourneyPayments` table exists in the schema but is not used in the completion flow. It can be reused later for payment status.

### 5. TIN is not captured as profile data
- `Users` has no TIN/tax fields.
- `TransportCompany` has `companyRegistrationNumber` (license), phone, email, address — no TIN and no `companyCode`.
- Document type `Tax Registration (TIN) Certificate` exists in seed data (`Utils/ListOfSeedData.js`), but upload evidence is not structured data.

## Recommendation (short)

1. **Receipt unit:** one fiscal receipt per job. A job is either a completed journey (`Journey.journeyUniqueId`) or an off-platform job entered manually by the company. Not per batch, not per top-up.
2. **Flow:** driver completes → company is notified → **company manually generates/issues the receipt** → company collects money.
3. **Receipt party:** always the company, resolved by the order above and stored as an immutable snapshot.
4. **Amount:** `shippingCostByDriver ?? shippingCost`; snapshot it at issue time.
5. **TIN:** optional. Read from the company's role documents (document side); allow admin entry on generate as a snapshot value.
6. **VAT:** `0%` or `15%`, inclusive or exclusive, set by platform tax profile (not request body).
7. **Fiscal integration:** design around an Ethiopian fiscal provider (idempotent, retry-safe, store fiscal IDs/QR/verification).
8. **No backfill.**

## What Counts as "Every Transaction"?

| Transaction type | Issue receipt? | Why |
|---|---|---|
| Successful journey completion | Yes (primary) | Confirmed trigger; has journey, route, cost, company. |
| Off-platform job (driver worked outside our platform) | Yes (manual by company) | Companies use our apps and need receipts for these jobs too. Company enters the job details. |
| ShipperRequest created/accepted | No | Not fulfilled. |
| Journey cancelled/rejected/no-answer | No | No successful delivery. |
| Driver/company deposit/top-up | No | Account funding. |
| Commission deduction | No | Internal accounting. |
| Subscription purchase | Separate receipt type (future) | Not a journey delivery receipt. |

For batch shipments: one receipt per completed journey/order.

## When To Issue

- **Start event:** after `journeyCompleted` commits. This starts the receipt flow, does not issue automatically.
- **Issue event:** company (company admin role 7, with active membership in the company) calls `POST /api/transportCompany/receipts/generate` for the completed journey. System admin (3/6) can also call it.
- **Failure isolation:** receipt/fiscal failure must not block or roll back journey completion. Store status/error and retry.
- **Sweep job:** a job scans completed journeys with no receipt row and marks them `awaiting_company`. It does not auto-issue.

### Required data at issuance
- completed journey + journey decision exist
- company customer resolved and snapshotted
- amount = `shippingCostByDriver ?? shippingCost`
- VAT mode/rate from platform tax profile
- TIN optional
- fiscal response stored, or pending retry state

### Off-platform jobs
- Company admin enters the job details directly in the generate call.
- Required manual data: company (caller's company), job completion date, service description, `originPlace` (pickup), amount, `shipperPhoneNumber` (shipper), active driver phone; optional `destinationPlace` and coordinates, optional vehicle.
- Records are created via existing services to keep the path small and consistent: resolve/create shipper via the create-user service (`createUser`), then create `ShipperRequest`/batch, `DriverRequest`, `JourneyDecision`, and `Journey` with `journeyStatusId = 9` (`journeyCompleted`).
- **ShipperRequest is the single source of truth for pickup/destination**. `JobRecite.jobUniqueId = ShipperRequest.shipperRequestUniqueId`, and `JobRecite.serviceSnapshot` snapshots the persisted `originPlace`/`destinationPlace`.
- Because rows are born completed (status 9), they do not enter active matching/queue flows; completion-side effects (commission/balance/POD notifications) are not triggered by this path.
- Same VAT rule from `PlatformTaxProfile`, same optional TIN, same fiscal integration and idempotency.
- No duplicate guard by journey. A duplicate manual submit is caught by an optional client idempotency key (which also cleans up the created completed records on the losing race).

### Payment note
Payment is not the trigger. Store payment status separately as an ENUM (`unpaid`, `paid`, `settled_external`) for reporting only.

## TIN / VAT (from Role Documents)

- TIN and company VAT data are already handled on the role document side (`RoleDocumentRequirements` + `AttachedDocuments`, e.g. `Tax Registration (TIN) Certificate`). Do not add a new billing profile table.
- TIN is optional; never block issuance on missing TIN or missing document.
- At issue time, read the company's required documents and take `tin`, `vatRegistrationNumber`, `isVatRegistered` when present, then store them in `customerSnapshot`.
- Company admin or system admin can add a `customerTin` during `POST /api/transportCompany/receipts/generate` (audited). It is saved in the receipt snapshot only; it does not change the company document.
- Issued receipts keep immutable snapshots.

## Proposed Data Model (plan)

Schema file: `Database/schema/24_receipts.js` (after `17_company_core.js`; FK parents exist).

### 1. `PlatformTaxProfile` (single active row)
- `vatRate` (0.00 or 15.00), `vatMode` (`inclusive`|`exclusive`), `defaultCurrency`
- `issuerName`, `issuerTin`, `issuerVatRegistrationNumber`, `issuerAddress`, `issuerPhone`
- `updatedAt/updatedBy`

### 2. `JobRecite`
Immutable fiscal receipt record. Named `JobRecite` so goods sales can reuse it later.

Rules:
- `jobUniqueId` = `journeyUniqueId` for transport.
- `companyJobId` is per company, not MySQL auto-increment. Generate in one transaction: lock the company row (`TransportCompany ... FOR UPDATE`), then `MAX(companyJobId)+1` for that company. Keep `UNIQUE(companyUniqueId, companyJobId)`.
- `receiptNumber` format: `JR-{companyRegistrationNumber}-{companyJobId}` (no `companyCode` exists; use `companyRegistrationNumber`, fall back to `companyJobId` only if null).
- No soft delete columns. Void only.
- No backfill.

```sql
CREATE TABLE IF NOT EXISTS JobRecite (
    jobReciteId BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    jobReciteUniqueId VARCHAR(36) NOT NULL,
    receiptNumber VARCHAR(60) NULL,

    companyUniqueId VARCHAR(36) NOT NULL,          -- receipt party (company)
    companyJobId INT UNSIGNED NOT NULL,             -- per-company sequence

    jobType ENUM('TRANSPORT_JOURNEY', 'GOODS_SALE', 'OTHER') NOT NULL,
    jobSource ENUM('PLATFORM_JOURNEY', 'OFF_PLATFORM') NOT NULL DEFAULT 'PLATFORM_JOURNEY',
    jobUniqueId VARCHAR(36) NOT NULL,              -- journeyUniqueId for platform jobs; server UUID for off-platform jobs; sale/order id later
    externalJobReference VARCHAR(100) NULL,         -- company's own reference for an off-platform job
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
    UNIQUE KEY uk_job_recite_job_tx (jobType, jobUniqueId, transactionType),
    UNIQUE KEY uk_job_recite_number (receiptNumber),
    UNIQUE KEY uk_job_recite_fiscal_idempotency (fiscalIdempotencyKey),
    KEY idx_job_recite_status (receiptStatus),
    KEY idx_job_recite_completed_at (jobCompletedAt),
    KEY idx_job_recite_fiscal_receipt_id (fiscalReceiptId),
    CONSTRAINT fk_job_recite_company
        FOREIGN KEY (companyUniqueId) REFERENCES TransportCompany(companyUniqueId)
);
```

### 3. `JobReciteEvent` (optional audit)
- `created`, `fiscal_submitted`, `issued`, `fiscal_failed`, `retried`, `voided`, `downloaded`.

## Issuance Flow

**Current mode (EIMS off):** `EIMS_ENABLED` is not set, so the company issues receipts in the normal way. Generate sets `receiptStatus='issued'`, `issuedAt=now`, `issuedByUserUniqueId` and `fiscalStatus='not_required'`. When EIMS is turned on, step 6 below runs and the receipt stays `pending_fiscal` until the provider accepts it.

### A. Completion side (records the trigger)
1. `completeJourney` commits successfully.
2. After commit, a best-effort hook resolves the receipt party company and inserts a `JobRecite` row with `receiptStatus='awaiting_company'`, `receiptSource='AUTO_COMPLETION'`, amount snapshot, and VAT from `PlatformTaxProfile`.
3. If company cannot be resolved, insert the row with `companyUniqueId` from the driver's active membership; if still none, log an alert and let the sweep job handle it. Never fail completion.
4. The company is notified that the journey is completed and a receipt is ready to issue.

### B. Manual generate (primary path)
`POST /api/transportCompany/receipts/generate` — company admin (own company) or system admin.
1. Load completed journey, decision, shipper request/batch, driver's company.
2. Require journey completed and company matches the resolved party.
3. Amount = `shippingCostByDriver ?? shippingCost`. Reject missing or negative amount.
4. VAT = `PlatformTaxProfile` (rate + mode). Compute net/VAT/total.
5. Customer snapshot = company data + TIN/VAT from the company's role documents; issuer snapshot = tax profile.
6. Call fiscal provider with idempotency key (journey + transaction type).
7. Store fiscal IDs/QR/verification, set `issued`, store PDF/HTML copy. Return existing receipt if already issued (no duplicate).
8. On failure: `pending_fiscal` / `fiscal_failed`, store error, allow retry.

No `vatRate`, `vatMode`, or billing name in the request body as authority. Optional `customerTin` accepted when company documents have no TIN, validated and audited.

### Receipt format / template
Use `reciteformats.html` as the visual reference for the VAT Cash Sales Invoice layout.
- Supplier (From): `PlatformTaxProfile` issuer snapshot.
- Customer (To): company snapshot; TIN optional.
- Line item: journey service (route, cargo, quantity, vehicle) and amount.
- Totals: net, VAT rate 0% or 15%, VAT amount, total.
- Payment mode/status: informational.
- Reference: `receiptNumber`, `issuedAt`, journey/request IDs, fiscal number/QR.

### C. Off-platform job (manual by company)
`POST /api/transportCompany/receipts/generate` with `jobSource: "OFF_PLATFORM"` and no `journeyUniqueId`.
1. Company admin only (own company). System admin can issue for any company.
2. Validate manual fields: `jobCompletedAt`, `serviceDescription`, `originPlace` (required), optional `destinationPlace`/coordinates, `amount` (> 0), `shipperPhoneNumber`, active `driverPhone`, optional vehicle.
3. Resolve/create the shipper via `createUser` service (requestedFrom `system`), then create completed `ShipperRequest` (+ batch), `DriverRequest`, `JourneyDecision`, and `Journey` via existing services with `journeyStatusId = 9`. `jobUniqueId = ShipperRequest.shipperRequestUniqueId`; `originPlace`/`destinationPlace` are snapshotted from that row.
4. VAT from `PlatformTaxProfile`. Customer snapshot from company data and role documents, or from `customerTin` when the documents have no TIN.
5. Same fiscal call, idempotency, retry and download path as a platform journey.

### D. Existing completed journeys
- No backfill. Feature applies to journeys completed after launch.

## API / UX Plan (no implementation now)

### Receipts (single prefix `/api/transportCompany/receipts`)
- `POST /api/transportCompany/receipts/generate` — company admin (own company) or system admin; idempotent; optional `customerTin`.
- `GET /api/transportCompany/receipts` — scoped list (company admin: own company; system admin: all).
- `GET /api/transportCompany/receipts/:jobReciteUniqueId` — detail.
- `GET /api/transportCompany/receipts/:jobReciteUniqueId/download` — PDF/HTML copy.
- `POST /api/transportCompany/receipts/:jobReciteUniqueId/void` — audited void with reason (admin only).

### Tax profile
- `GET/PUT /api/admin/tax-profile` (system admin).

Request body for generate (platform journey):
```json
{
  "jobSource": "PLATFORM_JOURNEY",
  "journeyUniqueId": "uuid",
  "customerTin": "optional when documents have no TIN"
}
```

Request body for generate (off-platform job):
```json
{
  "jobSource": "OFF_PLATFORM",
  "jobCompletedAt": "2026-12-17 10:00:00",
  "serviceDescription": "Transport of 200 quintal teff, Adama to Addis Ababa",
  "originPlace": "Adama",
  "destinationPlace": "Addis Ababa",
  "originLatitude": 8.54,
  "originLongitude": 39.27,
  "destinationLatitude": 9.03,
  "destinationLongitude": 38.74,
  "amount": 45000,
  "driverPhone": "Required. Must be an active member of the company with the driver role.",
  "vehiclePlate": "Optional. If sent, must be an active vehicle in the company fleet (CompanyVehicle).",
  "externalJobReference": "Optional company ref",
  "customerTin": "optional when documents have no TIN",
  "idempotencyKey": "optional client key"
}
```

Errors:
- `400` journey not completed / invalid or conflicting TIN / missing amount
- `403` not authorized for this company/journey
- `404` journey not found
- `409` concurrent duplicate prevented by unique key
- `502/503` fiscal system unavailable → stored pending for retry

### UI
- Company admin: "Issue Receipt" button on completed journeys; receipt list with status (`Awaiting company`, `Pending fiscal`, `Issued`, `Fiscal failed`, `Voided`), number, fiscal ref/QR, download.
- Admin finance: receipt list, filter, retry failed, void, tax profile settings.

## Edge Cases / Rules
- **Idempotency:** one receipt per journey; retries never duplicate.
- **Receipt party:** always company, resolved by fixed order, snapshotted at issue.
- **Amount:** `shippingCostByDriver ?? shippingCost`; treat `0` and null as missing and reject.
- **TIN optional:** never blocks issuance.
- **VAT:** from `PlatformTaxProfile` only.
- **Fiscal failure:** does not affect completion; retry safe.
- **Cancelled journeys:** no receipt.
- **Disputed later:** void + reissue, never edit issued receipt.
- **Subscription journeys:** still issue.
- **Queue journeys:** receipt party is the company resolved for the driver, not the queue org.
- **Off-platform jobs:** no journey row needed; company enters details manually. Receipt party is still the company. Amount is the value entered by the company, validated as > 0. Do not create synthetic journey rows at status 9; they would trigger commission, balance, matching, queue and notification side effects.
- **No company resolved:** status `awaiting_company`; admin fixes company link, then generate.

## Security / Audit / Compliance
- Receipt and customer TIN data are sensitive financial/PII data.
- Company admin only for own company; shipper read-only for own journey receipts is optional.
- Authorized download endpoint only; no public static paths.
- Audit log for tax profile change, generate, void, retry.
- Issued receipts immutable.

## Rollout Phases

### Phase 0 - Product decisions
- Done: receipt party = company; manual company issue; amount rule; VAT from platform tax profile; no backfill.
- Remaining: confirm Ethiopia legal fields (TIN, VAT, QR, fiscal device/e-invoice), numbering format, retention policy.
- **Pick and validate a named Ethiopian fiscal provider (API, sandbox, credentials).** This is the largest open unknown before Phase 1.

### Phase 1 - Data foundation
- Add `PlatformTaxProfile`, `JobRecite`, `JobReciteEvent`.
- Add tax profile read/write API and UI.
- Add reader for company TIN/VAT from role documents.
- Add feature flag `SHIPPER_RECEIPTS_ENABLED` (set to `false` to skip the completion trigger; enabled by default).

### Phase 2 - Company manual issue on completion
- Completion hook creates `awaiting_company` receipt row.
- Company admin generates/issues receipt and downloads it.
- Sweep job for completed journeys with missing receipt rows.
- Shipper read view if required.

### Phase 3 - Fiscal integration
- Integrate the chosen Ethiopian provider with idempotency, retries, and stored responses.

### Phase 4 - Operations
- Admin receipt list, retry failed, void, alerts on failures.
- No backfill phase.

## Testing Plan (when implemented)
- Unit: per-company `companyJobId`, idempotency, amount rule (`shippingCostByDriver ?? shippingCost`, zero and null), VAT calc inclusive/exclusive, TIN validation.
- Integration: complete journey → `awaiting_company` row; manual generate → issued; off-platform manual generate → issued; missing TIN → issued (no block); missing company → `awaiting_company`; duplicate generate → one receipt.
- API: company admin only own company; system admin any; download authorized; void audited.
- Regression: completion and POD flows unchanged.

## Resolved Questions
1. Trigger = delivery completion, with manual company issue. Confirmed.
2. TIN = optional. Confirmed.
3. Receipt party = always company. Confirmed.
4. Amount = `shippingCostByDriver ?? shippingCost`. Confirmed.
5. VAT fields included, 0% or 15%, from platform tax profile. Confirmed.
6. Fiscal integration required; **provider name is still open** (Phase 0).
7. Backfill = no. Confirmed.
8. Off-platform jobs also get receipts from our platform, entered manually by the company. Confirmed.
