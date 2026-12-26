# E-Invoice / Fiscal Receipt API Documentation

All routes require the platform auth token (`verifyTokenOfAxios`), sent as `Authorization: Bearer <token>` (or the existing cookie/header used by this backend).

Two mounts:
- `/api/transportCompany/receipts` — receipt issuance & fiscal operations
- `/api/admin/tax-profile` — system-admin configuration & diagnostics (`verifyAdminsIdentity`: active role `3` admin or `6` supper admin)

See `EIMS_INTEGRATION.md` for `.env` keys, certificate/signing setup, and contract items to confirm in sandbox.

---

## 1. Receipt routes (`/api/transportCompany/receipts`)

### 1.1 Generate & submit receipt
`POST /api/transportCompany/receipts/generate`

**Access:** company admin (role `7`, active `CompanyMembership` in the target company) or system admin (`3`/`6`).

**Trigger:** company issue only. Completing a journey creates no receipt row (`Journey.journeyReceiptIssued = 0`); the company lists completed jobs without a receipt via `GET /api/transportCompany/receipts/pending-journeys` and calls this endpoint to issue the receipt (`Journey.journeyReceiptIssued = 1`). A voided receipt sets the flag back to 0 and can be issued again. Amount comes from `JourneyDecisions.shippingCostByDriver ?? ShipperRequest.shippingCost`; VAT rate/mode come from `PlatformTaxProfile`, never from the body.

**Payload A — platform journey (default):**
```json
{
  "jobSource": "PLATFORM_JOURNEY",
  "journeyUniqueId": "<uuid>",
  "customerTin": "0999930000"
}
```
`customerTin` is optional and audit-only; the company's accepted `Tax Registration (TIN) Certificate` document takes precedence.

**Payload B — off-platform / manual job:**
```json
{
  "jobSource": "OFF_PLATFORM",
  "companyUniqueId": "<uuid>",
  "jobCompletedAt": "2026-12-23T10:30:00Z",
  "serviceDescription": "Addis Ababa to Dire Dawa freight",
  "originPlace": "Addis Ababa",
  "destinationPlace": "Dire Dawa",
  "amount": 1000,
  "shipperPhoneNumber": "+251922000001",
  "driverPhone": "+251911234567",
  "vehiclePlate": "AA-12345",
  "externalJobReference": "MANUAL-001",
  "idempotencyKey": "manual-001",
  "customerTin": "0999930000"
}
```
Required for `OFF_PLATFORM`: `jobCompletedAt`, `serviceDescription`, `originPlace` (pickup), `amount` (> 0), `shipperPhoneNumber` (shipper; created/resolved via the create-user service), `driverPhone` (active driver of the company). Optional: `destinationPlace`, `originLatitude`/`originLongitude`/`destinationLatitude`/`destinationLongitude`, `vehiclePlate`, `externalJobReference`, `companyUniqueId` (optional when the company admin belongs to exactly one company), `customerTin`, `idempotencyKey` (makes retries safe).

Off-platform generation creates completed records via existing services (create user for shipper, `ShipperRequest` + batch, `DriverRequest`, `JourneyDecision`, `Journey`) with `journeyStatusId = 9` (`journeyCompleted`) so they do not enter active matching/queue flows. **`ShipperRequest` remains the single source of truth for pickup/destination**. `JobRecite.jobUniqueId = ShipperRequest.shipperRequestUniqueId`, and `JobRecite.serviceSnapshot` copies `originPlace`/`destinationPlace` from that persisted row.

**Behavior:** DB transaction commits the `JobRecite` row (`pending_fiscal`), then EIMS invoice registration is attempted **outside** the transaction (best-effort; failure never loses the receipt). Response includes `fiscal` / `fiscalError` plus the updated receipt (`receiptStatus`, `fiscalStatus`, `eimsIrn`, `eimsSignedQr`, `fiscalLastErrorCode`, ...).

---

### 1.2 Submit / retry EIMS for one receipt
`POST /api/transportCompany/receipts/:jobReciteUniqueId/submit-eims`

**Access:** company-confined (company admin with active membership in the receipt's company) or system admin.

**Payload:** none (only `:jobReciteUniqueId` UUID in path).

**Behavior:** idempotent — if already `issued` with an IRN, returns the stored receipt without calling MoR. If `EIMS_ENABLED=false` returns `EIMS_DISABLED`; if cert/key are missing, sets `pending_fiscal` / `fiscalStatus=missing_certificate` and records a `JobReciteEvent`. On success stores `eimsIrn`, `eimsRrn`, `eimsSignedQr`, `eimsSignedInvoice`, `eimsInvoiceSignature`, `eimsAckDate`, `fiscalQrData`, `fiscalVerificationCode`, `issuedAt`. On failure stores `fiscal_failed`, error code/message, increments `fiscalRetryCount`.

---

### 1.3 Void receipt (EIMS cancel + local void)
`POST /api/transportCompany/receipts/:jobReciteUniqueId/void`

**Access:** system admin only (`3`/`6`).

**Payload:**
```json
{ "reason": "Duplicate entry" }
```
**Behavior:** calls MoR `/v1/cancel` first when an IRN exists; if cancellation fails, returns `400 EIMS_CANCEL_FAILED` and **does not void locally**. On success (or when no fiscal document exists / EIMS disabled) marks `receiptStatus='voided'`.

---

### 1.4 List receipts
`GET /api/transportCompany/receipts?page=1&limit=20&receiptStatus=issued&jobSource=PLATFORM_JOURNEY`

**Query:** `page`, `limit`, `receiptStatus` (`awaiting_company`, `draft`, `pending_fiscal`, `issued`, `fiscal_failed`, `voided`), `jobSource` (`PLATFORM_JOURNEY`, `OFF_PLATFORM`), `companyUniqueId` (system admin only), `journeyUniqueId`, `sortBy` (`createdAt`, `jobCompletedAt`, `issuedAt`), `sortOrder` (`ASC`/`DESC`).

### 1.2 Pending completed journeys (no receipt)
`GET /api/transportCompany/receipts/pending-journeys`

**Query:** `page`, `limit`, `companyUniqueId` (optional for company admin, required for system admin).

Returns completed platform journeys for the company where `Journey.journeyReceiptIssued = 0`, newest first. Use the returned `journeyUniqueId` with `POST /generate`. The query uses the `(journeyReceiptIssued, journeyCompletedAt)` index, so issued journeys are not scanned.

**Response:** `{ message: "success", data: [JobRecite...], pagination: { page, limit, total } }`. Company admins only see their active companies.

---

### 1.5 Get one receipt
`GET /api/transportCompany/receipts/:jobReciteUniqueId`

Company access enforced. Returns parsed snapshots and all fiscal/EIMS fields.

---

### 1.6 Download receipt HTML
`GET /api/transportCompany/receipts/:jobReciteUniqueId/download`

Returns `text/html` VAT cash sales invoice with issuer/buyer snapshots, amounts, `receiptStatus`, `fiscalProvider`, `fiscalStatus`, IRN/RRN, fiscal number, QR image (when `fiscalQrData` present), and last fiscal error.

---

### 1.7 Fiscal audit events
`GET /api/transportCompany/receipts/:jobReciteUniqueId/events`

Company access enforced. Returns the last 100 `JobReciteEvent` rows (`eventType`, `eventStatus`, sanitized `requestPayload`/`responsePayload`, `errorCode`, `errorMessage`, `actorUserUniqueId`, `createdAt`). Event types: `EIMS_SUBMIT_BLOCKED`, `EIMS_SUBMIT_ERROR`, `EIMS_SUBMIT_SKIPPED`, `EIMS_ISSUED`, `EIMS_SUBMIT_FAILED`, `EIMS_CANCELLED`, `EIMS_CANCEL_FAILED`, `EIMS_SALES_RECEIPT`, `EIMS_SALES_RECEIPT_FAILED`.

---

## 2. Admin tax-profile routes (`/api/admin/tax-profile`)

All require active system admin role (`3`/`6`).

### 2.1 Get tax profile
`GET /api/admin/tax-profile`

Returns `{ vatRate, vatMode, defaultCurrency, issuerName, issuerTin, issuerVatRegistrationNumber, issuerAddress, issuerPhone }`. Defaults: `15`, `exclusive`, `ETB`.

### 2.2 Update tax profile
`PUT /api/admin/tax-profile`

```json
{
  "vatRate": 15,
  "vatMode": "exclusive",
  "defaultCurrency": "ETB",
  "issuerName": "Dynamics Design and Development",
  "issuerTin": "0045161562",
  "issuerVatRegistrationNumber": "123456789",
  "issuerAddress": "Addis Ababa",
  "issuerPhone": "+251983222221"
}
```
`vatRate` must be `0` or `15`; `vatMode` `inclusive` or `exclusive`; unknown fields rejected. `issuerTin`/`issuerVatRegistrationNumber` must be set for MoR (`SellerDetails.VatNumber` is required whenever any item `TaxCode` starts with `VAT`).

### 2.3 EIMS readiness status
`GET /api/admin/tax-profile/eims-status`

No secrets returned. Example:
```json
{
  "message": "success",
  "data": {
    "enabled": true,
    "env": "sandbox",
    "baseURL": "https://core.mor.gov.et",
    "authPath": "/auth/login",
    "authFieldCase": "camel",
    "apiVersion": "1",
    "requestMode": "signed",
    "dateFormat": "iso",
    "paths": {
      "register": "/v1/register",
      "salesReceipt": "/v1/receipt/sales",
      "cancel": "/v1/cancel",
      "verify": "/v1/verify"
    },
    "systemNumberConfigured": true,
    "tinConfigured": true,
    "credentialsConfigured": true,
    "certificate": {
      "configured": true,
      "certExists": true,
      "keyExists": true,
      "certPathConfigured": true,
      "keyPathConfigured": true
    },
    "auth": { "hasToken": false, "expiresAtMs": null, "hasRefreshToken": false },
    "allowSubmit": true
  }
}
```

### 2.4 Verify IRN with MoR
`POST /api/admin/tax-profile/eims-verify`

```json
{ "irn": "51fa3144ae45d2a06873a1e81c59ab7412bbd1ba2a52e70f71be347d586a1d9a" }
```
Calls MoR `/v1/verify` (or `/v2/verify`) with a signed `{ irn }` request and returns the provider response.

---

## 3. Outbound MoR/EIMS calls (internal adapter)

Base URL: `EIMS_BASE_URL` (default `https://core.mor.gov.et` sandbox, `https://eirmscore.mor.gov.et` production). Version prefix `/v1` or `/v2` per `EIMS_API_VERSION`. All non-auth calls carry `Authorization: Bearer <accessToken>`.

### 3.1 Authentication
`POST /auth/login` (configurable via `EIMS_AUTH_PATH`) — signed envelope:
```json
{
  "request": {
    "clientId": "<EIMS_CLIENT_ID>",
    "clientSecret": "<EIMS_CLIENT_SECRET>",
    "apikey": "<EIMS_API_KEY>",
    "tin": "0045161562"
  },
  "signature": "<Base64 RSA-SHA512 of canonical JSON>",
  "certificate": "<Base64 of INSA X.509 PEM>"
}
```
Set `EIMS_AUTH_FIELD_CASE=lower` if live contract expects `clientid`/`clientsecret`. Response token cached until expiry; `"accessToken"` / `"token"` / `"jwt"` accepted.

`POST /auth/refresh-token` — plain JSON `{ "refreshToken": "..." }` (no envelope); falls back to `/auth/login` on failure.

### 3.2 Register invoice (on receipt generate / retry)
`POST /v1/register` (or `/v2/register`) — wrapped in `{request, signature, certificate}`:
```json
{
  "BuyerDetails": {
    "City": "0",
    "Email": "abc@example.com",
    "HouseNumber": null,
    "IdNumber": "0999930000",
    "IdType": "TIN",
    "Tin": "0999930000",
    "LegalName": "ABC Trading",
    "Phone": "0912345678",
    "Region": null,
    "Country": "ET",
    "Zone": null,
    "Kebele": null,
    "VatNumber": null,
    "Wereda": null
  },
  "DocumentDetails": {
    "DocumentNumber": "7",
    "Date": "2026-12-23T13:30:00.000+03:00",
    "Type": "INV"
  },
  "ItemList": [
    {
      "Discount": 0,
      "ExciseTaxValue": 0,
      "HarmonizationCode": null,
      "NatureOfSupplies": "services",
      "ItemCode": "TRANSPORT",
      "ProductDescription": "Addis Ababa to Dire Dawa",
      "PreTaxValue": 1000,
      "Quantity": 1,
      "LineNumber": 1,
      "TaxAmount": 150,
      "TaxCode": "VAT15",
      "TotalLineAmount": 1150,
      "Unit": "quintal",
      "UnitPrice": 1000
    }
  ],
  "PaymentDetails": { "Mode": "CASH", "PaymentTerm": "IMMIDIATE" },
  "ReferenceDetails": { "PreviousIrn": null, "RelatedDocument": null },
  "SellerDetails": {
    "City": null,
    "Email": null,
    "HouseNumber": null,
    "LegalName": "Dynamics Design and Development",
    "Locality": null,
    "Phone": "+251983222221",
    "Region": null,
    "SubCity": null,
    "Tin": "0045161562",
    "VatNumber": "123456789",
    "Wereda": null
  },
  "SourceSystem": {
    "CashierName": "SYSTEM",
    "InvoiceCounter": 7,
    "SalesPersonName": "SYSTEM",
    "SystemNumber": "2DFD8EEF58",
    "SystemType": "SYS"
  },
  "TransactionType": "B2B",
  "ValueDetails": {
    "Discount": null,
    "ExciseValue": 0,
    "IncomeWithholdValue": 0,
    "TaxValue": 150,
    "TotalValue": 1150,
    "TransactionWithholdValue": 0,
    "InvoiceCurrency": "ETB"
  },
  "Version": "1"
}
```
`PreviousIrn` is chained from the last issued `JobRecite.eimsIrn`. In V2, each `ItemList` entry also gets `Taxes: [{ TaxCode, Amount }]`. Expected success body: `{ statusCode: 200, message: "SUCCESS", body: { irn, ackDate, signedQR, status, documentNumber, signedInvoice, invoiceSignature } }`.

### 3.3 Cancel invoice
`POST /v1/cancel` — signed `{ "Irn": "<64-char IRN>", "ReasonCode": "1", "Remark": "<void reason>" }`.

### 3.4 Verify invoice
`POST /v1/verify` — signed `{ "irn": "<IRN>" }`.

### 3.5 Sales receipt (service helper only, no HTTP route yet)
`POST /v1/receipt/sales` — `submitSalesReceiptToEims(jobReciteUniqueId)` builds `ReceiptNumber`, `ReceiptType`, `ReceiptDate`, `ReceiptCounter`, `ManualReceiptNumber`, `SourceSystemType`, `SourceSystemNumber`, `CollectedAmount`, `SellerTIN`, `Invoices[].InvoiceIRN`, `TransactionDetails`. Not called automatically; expose/confirm only if MoR requires a sales receipt on payment collection.

---

## 4. Status lifecycle

```
journeyReceiptIssued=0  --(company calls generate)-->  journeyReceiptIssued=1 (pending_fiscal)
awaiting_company (legacy rows)  --(company calls generate)-->  pending_fiscal
pending_fiscal    --(EIMS 200 + IRN)---------->  issued
pending_fiscal    --(EIMS error/406/timeout)-->  fiscal_failed --(sweep / submit-eims)--> issued
issued            --(admin void + EIMS cancel)--> voided
```

Sweeps (`Services/Receipts/eimsSweep.service.js`, every 5 min when configured):
- `sweepPendingEimsReceipts()` — only when `EIMS_ENABLED=true`; `pending_fiscal`/`fiscal_failed` with `fiscalRetryCount < 8` and `updatedAt` older than 2 min.

No completion sweep exists: receipt rows are created only when the company issues them.

## 5. Quick curl examples

```bash
# 1. Set platform issuer/VAT config (system admin)
curl -X PUT "$BASE/api/admin/tax-profile" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"vatRate":15,"vatMode":"exclusive","issuerTin":"0045161562","issuerVatRegistrationNumber":"123456789"}'

# 2. Check EIMS readiness
curl "$BASE/api/admin/tax-profile/eims-status" -H "Authorization: Bearer $TOKEN"

# 3. Generate + submit a fiscal receipt for a completed journey
curl -X POST "$BASE/api/transportCompany/receipts/generate" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"jobSource":"PLATFORM_JOURNEY","journeyUniqueId":"<uuid>"}'

# 4. Retry submission for a specific receipt
curl -X POST "$BASE/api/transportCompany/receipts/<receipt-uuid>/submit-eims" \
  -H "Authorization: Bearer $TOKEN"

# 5. Inspect fiscal audit events
curl "$BASE/api/transportCompany/receipts/<receipt-uuid>/events" -H "Authorization: Bearer $TOKEN"

# 6. Void (system admin; calls MoR /v1/cancel first)
curl -X POST "$BASE/api/transportCompany/receipts/<receipt-uuid>/void" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"reason":"Duplicate entry"}'
```
