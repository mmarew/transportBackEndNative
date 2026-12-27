# Company Finance Ledger — API Documentation

Base mount: **`/api/company-finance`**
Router: `Routes/CompanyFinanceLedger.routes.js`
Controller: `Controllers/CompanyFinanceLedger.controller.js`
Validation: `Validations/CompanyFinanceLedger.schema.js`
Service: `Services/CompanyFinance/companyFinance.service.js`

This is the **internal company income & expense ledger**. It is separate from the shipper-facing `JobRecite` and the MoR EIMS payload — the company–supporter split is **never** included in a receipt or sent to EIMS. For fiscal receipt endpoints, see [EIMS_API_DOCS.md](./EIMS_API_DOCS.md). For the business rules and seeding, see [COMPANY_FINANCE_LEDGER.md](./COMPANY_FINANCE_LEDGER.md).

---

## 1. Authentication token (all endpoints)

Every route runs `verifyTokenOfAxios` (`Middleware/VerifyToken.js`), which resolves `req.user`.

Supply the access token in **one** of these ways:

| Method | Example | Notes |
| --- | --- | --- |
| Bearer header (recommended for API/mobile) | `Authorization: Bearer <accessToken>` | `getTokenFromRequest` reads the `Bearer ` prefix first. |
| HttpOnly auth cookie | `Cookie: token=<accessToken>` (or `token_<origin_host>=...` for known frontends) | Browser clients get this on login. |

Token requirements:
- Valid JWT signed with `SECRET_KEY`, containing `data.userUniqueId`, `data.roleId`, and a `sid` session id.
- Session must exist and be active in `UserSessions` (logout revokes immediately).
- User must not be deleted (`isDeleted` / `userDeletedAt`).

| Failure | Status | Meaning |
| --- | --- | --- |
| Missing token | `401` | `Authorization header missing` |
| Malformed / expired / revoked / no `sid` | `401` | `Invalid token` |
| Known identity, insufficient permission | `403` | `Access denied for this company` / `No active company membership` |

> Role denials intentionally return **403**, not 401 — a 401 triggers client-side logout.

### Authorization model

| Caller | Reads (`GET`) | Writes (`POST`) |
| --- | --- | --- |
| Platform admin (`roleId` `3` admin / `6` supper admin) | Any company; **must pass `companyUniqueId`** | Any company; **must pass `companyUniqueId`** |
| Company owner / manager (active `CompanyMembership` with `companyRoleUniqueId` = `companyRoles.ownerUniqueId` or `companyRoles.managerUniqueId`) | Own company (or omit `companyUniqueId` if member of exactly one company) | Own company |
| Any other active company member (e.g. driver, dispatcher) | Own company | `403` |
| No active `CompanyMembership` | `403` | `403` |

`companyUniqueId` is optional for company users who belong to exactly one active company; the server derives it from `CompanyMembership`. If you belong to more than one company, you must pass `companyUniqueId` explicitly.

### Validation conventions
- Joi runs with `stripUnknown: true`: unknown body/query keys are **silently removed**, never forwarded to SQL.
- Empty `POST` bodies are rejected (`400`).
- UUID fields must be valid UUIDs. Dates must be ISO-8601 strings.
- All money fields are decimal with at most 2 decimals; `currency` is 3 uppercase letters (default `ETB`).
- Responses use `ServerResponder`: `200 OK` with `{ message, data, pagination? }` on success, and error codes from `Utils/AppError` on failure.

---

## 2. Endpoint summary

| # | Method | Path | Function (what it does) | Access |
| --- | --- | --- | --- | --- |
| 2.1 | `GET` | `/api/company-finance/expense-types` | Lists seeded company expense types (idempotently seeds if missing) | Any authenticated user |
| 2.2 | `GET` | `/api/company-finance/income-types` | Lists seeded company income types | Any authenticated user |
| 2.3 | `POST` | `/api/company-finance/expenses` | Records a company expense; **type is mandatory** | Company owner/manager, platform admin |
| 2.4 | `GET` | `/api/company-finance/expenses` | Lists expenses for a company with filters + pagination | Active member, platform admin |
| 2.5 | `POST` | `/api/company-finance/incomes` | Records a **manual** company income (fees, off-platform/manual jobs); **type is mandatory**; optional `idempotencyKey` | Company owner/manager, platform admin |
| 2.6 | `GET` | `/api/company-finance/incomes` | Lists incomes (system-derived + manual) with filters + pagination | Active member, platform admin |
| 2.7 | `POST` | `/api/company-finance/incomes/:companyIncomeUniqueId/settle` | Marks an accrued income as `SETTLED` and links a `JourneyPayments.paymentUniqueId` (no duplicate income row) | Company owner/manager, platform admin |
| 2.8 | `POST` | `/api/company-finance/incomes/:companyIncomeUniqueId/reverse` | Marks an income as `REVERSED` (e.g. voided journey/payment) with required reason | Company owner/manager, platform admin |
| 2.9 | `GET` | `/api/company-finance/balance` | Current net job balance from the dedicated `CompanyBalancePosting` ledger (one-row lookup) | Active member, platform admin |
| 2.10 | `GET` | `/api/company-finance/balance/postings` | Paginated balance postings / history (alias: `/balance/daily`) | Active member, platform admin |
| 2.11 | `POST` | `/api/company-finance/balance/rebuild` | Backfills postings from historical settled incomes and expenses | Platform admin |
| 2.12 | `GET` | `/api/company-finance/commissions` | Lists the company's supporter commission rate rules (current and past) | Company owner/manager, platform admin |
| 2.13 | `POST` | `/api/company-finance/commissions` | Adds a new rate rule for `COMPANY_ASSIGNED` or `SUPPORTER_DIRECT`; closes the prior open rule | Company owner/manager, platform admin |
| 2.14 | `PATCH` | `/api/company-finance/commissions/:companyIncomeCommissionUniqueId` | Edits a rate immediately, or deactivates it (sets `effectiveTo`) | Company owner/manager, platform admin |

System-derived journey settlement income is **not** an HTTP endpoint: `recordJourneyCompanyIncome(journeyUniqueId)` is called automatically after `completeJourney` commits (`Services/DriverRequest/journeyManagement/complete.service.js`). Use `GET /incomes?sourceType=JOURNEY_SETTLEMENT` to view it.

---

## 3. Endpoint details

### 3.1 List expense types

`GET /api/company-finance/expense-types`

**Function:** Returns the seeded lookup catalog from `CompanyExpenseType` (20 types from `Utils/ListOfSeedData.js` `companyExpenseTypeList`). Calling this also ensures missing seed rows are inserted idempotently.

**Headers:** `Authorization: Bearer <token>` (or auth cookie)
**Path params:** none
**Query params:** none
**Body:** none

**Response `200`**
```json
{
  "message": "success",
  "data": [
    {
      "companyExpenseTypeUniqueId": "f7f1d0c1-0001-4000-8000-000000000001",
      "expenseTypeKey": "DRIVER_SALARY",
      "expenseTypeName": "Salary to driver",
      "description": "Salary paid to company drivers (not supporter drivers).",
      "isActive": 1
    }
  ]
}
```

**Expense type keys** (pass either `companyExpenseTypeUniqueId` or `expenseTypeKey` when creating an expense):
`DRIVER_SALARY`, `DRIVER_ALLOWANCE`, `FUEL_OWN_VEHICLE`, `REPAIR_MAINTENANCE_OWN_VEHICLE`, `OFFICE_RENT`, `UTILITIES`, `VEHICLE_INSURANCE`, `TIRE_SPARE_PARTS`, `DEPRECIATION_OWN_VEHICLE`, `TRANSPORT`, `PENALTIES`, `LOAD_UNLOAD`, `CLEANING`, `AUDITOR_FEE`, `BOARD_ALLOWANCE_BANK_FEES`, `STAFF_ALLOWANCES`, `PRINTING`, `OFFICE_REPAIR_MAINTENANCE`, `TAX`, `OTHER`.

---

### 3.2 List income types

`GET /api/company-finance/income-types`

**Function:** Returns the seeded lookup catalog from `CompanyIncomeType` (7 types from `companyIncomeTypeList`).

**Headers:** `Authorization: Bearer <token>`
**Path params:** none
**Query params:** none
**Body:** none

**Response `200`**
```json
{
  "message": "success",
  "data": [
    {
      "companyIncomeTypeUniqueId": "e8a2b0d2-0001-4000-8000-000000000001",
      "incomeTypeKey": "TRANSPORT_OWN_VEHICLE",
      "incomeTypeName": "Transport income (own vehicle)",
      "description": "100% transport income when job is done by company-owned vehicle.",
      "isActive": 1
    }
  ]
}
```

**Income type keys:**
| Key | Meaning / rate |
| --- | --- |
| `TRANSPORT_OWN_VEHICLE` | Company-owned vehicle → 100% company (fixed) |
| `SUPPORTER_COMMISSION_COMPANY_ASSIGNED` | Supporter vehicle, company gave job → company share from the company's `COMPANY_ASSIGNED` rate rule |
| `SUPPORTER_COMMISSION_DIRECT` | Supporter vehicle, supporter direct job → company share from the company's `SUPPORTER_DIRECT` rate rule |
| `DJIBOUTY_ENTRANCE_FEE` | Djibouti entrance facilitation fee |
| `NEW_SUPPORTER_ENTRANCE_FEE` | New supporter entrance fee |
| `SUPPORTER_AGREEMENT_FEE` | Supporter agreement/management fee |
| `OTHER_MINOR_INCOME` | Other minor company income |

---

### 3.3 Create company expense

`POST /api/company-finance/expenses`

**Function:** Inserts a `CompanyExpense` row in a DB transaction. Resolves and validates the expense type (UUID or key) against active `CompanyExpenseType` rows, checks company access (owner/manager or platform admin), and stores the expense. **An expense cannot be created without a valid expense type** (NOT NULL FK).

**Headers:** `Authorization: Bearer <token>`
**Path params:** none

#### Body parameters

| Field | Type | Required | Validation | Description |
| --- | --- | --- | --- | --- |
| `companyExpenseTypeUniqueId` | string | **One of the 3 type fields required** | UUID or key `2..80` chars | Expense type UUID (e.g. `f7f1d0c1-0003-4000-8000-000000000003`) |
| `expenseTypeKey` | string | ^ | `2..80` chars | Expense type key (e.g. `FUEL_OWN_VEHICLE`) |
| `expenseType` | string | ^ | `2..80` chars | Alias for `expenseTypeKey` |
| `amount` | number | **Yes** | `> 0`, max 2 decimals | Expense amount |
| `currency` | string | No | 3 chars, uppercased; default `ETB` | Currency code |
| `companyUniqueId` | UUID | No* | Valid UUID | Target company; optional if you have exactly one active membership; **required for platform admins** |
| `expenseDate` | string | No | ISO-8601 date | Defaults to server now |
| `vehicleUniqueId` | UUID | No | FK → `Vehicle` | Link to a vehicle (e.g. own-vehicle fuel/repair) |
| `driverUserUniqueId` | UUID | No | FK → `Users` | Link to a driver (e.g. salary/allowance) |
| `reference` | string | No | max `120`, `""`/`null` allowed | Receipt/voucher reference |
| `accountUniqueId` | UUID | No | Valid UUID | Finance account the expense is deducted from; defaults to the company's first active account when omitted |
| `accountNumber` | string | No | max `64` | Account number of the finance account; used to resolve the account when `accountUniqueId` is not provided |
| `note` | string | No | max `2000`, `""`/`null` allowed | Free-text detail |

\* Required for platform admins and for company users with multiple active memberships.

**Example request**
```bash
curl -X POST http://localhost:3000/api/company-finance/expenses \
  -H "Authorization: Bearer <accessToken>" \
  -H "Content-Type: application/json" \
  -d '{
    "expenseTypeKey": "FUEL_OWN_VEHICLE",
    "amount": 3500.50,
    "expenseDate": "2026-12-23T10:30:00Z",
    "vehicleUniqueId": "1c9f0f4e-2a3e-4d4b-8f5e-8f4a1b2c3d4e",
    "reference": "FUEL-2026-1223",
    "note": "Diesel for company-owned truck"
  }'
```

**Response `200`**
```json
{
  "message": "Company expense recorded",
  "data": {
    "companyExpenseUniqueId": "7f3af0a1-....",
    "companyUniqueId": "....",
    "companyExpenseTypeUniqueId": "f7f1d0c1-0003-4000-8000-000000000003",
    "expenseTypeKey": "FUEL_OWN_VEHICLE",
    "amount": 3500.50,
    "currency": "ETB",
    "expenseDate": "2026-12-23T10:30:00.000Z",
    "vehicleUniqueId": "1c9f0f4e-2a3e-4d4b-8f5e-8f4a1b2c3d4e",
    "driverUserUniqueId": null,
    "journeyUniqueId": null,
    "reference": "FUEL-2026-1223",
    "note": "Diesel for company-owned truck",
    "recordedByUserUniqueId": "....",
    "createdAt": "2026-12-23 10:30:00"
  }
}
```

**Errors:** `400` missing/invalid expense type or amount (Joi `VALIDATION_ERROR`, or `Valid companyExpenseType is required`); `403` insufficient company role / no active membership; `401` invalid token.

---

### 3.4 List company expenses

`GET /api/company-finance/expenses`

**Function:** Paginated list of non-deleted `CompanyExpense` rows for one company, joined with `CompanyExpenseType`, ordered by `expenseDate DESC, companyExpenseId DESC`. Access: active company member or platform admin.

**Headers:** `Authorization: Bearer <token>`
**Path params:** none
**Body:** none

#### Query parameters

| Field | Type | Required | Validation | Description |
| --- | --- | --- | --- | --- |
| `companyUniqueId` | UUID | No* | Valid UUID | Target company (required for platform admins; optional if single membership) |
| `companyExpenseTypeUniqueId` | string | No | UUID or expense type key | Filter by expense type |
| `fromDate` | string | No | ISO date | Inclusive lower bound on `expenseDate` |
| `toDate` | string | No | ISO date/time | Inclusive upper bound on `expenseDate`; use a full timestamp (e.g. `2026-12-31T23:59:59Z`) to include the whole day |
| `page` | number | No | integer ≥ 1, default `1` | Page number |
| `limit` | number | No | integer `1..100`, default `20` | Page size |

**Example request**
```bash
curl "http://localhost:3000/api/company-finance/expenses?companyExpenseTypeUniqueId=FUEL_OWN_VEHICLE&fromDate=2026-12-01T00:00:00Z&toDate=2026-12-31T23:59:59Z&page=1&limit=20" \
  -H "Authorization: Bearer <accessToken>"
```
> Note: the filter key is `companyExpenseTypeUniqueId` (accepts either a UUID or a type key such as `FUEL_OWN_VEHICLE`). Unknown query keys are stripped, so `expenseTypeKey=...` would be ignored.

**Response `200`**
```json
{
  "message": "success",
  "data": [
    {
      "companyExpenseUniqueId": "7f3af0a1-....",
      "companyUniqueId": "....",
      "companyExpenseTypeUniqueId": "f7f1d0c1-0003-4000-8000-000000000003",
      "expenseTypeKey": "FUEL_OWN_VEHICLE",
      "expenseTypeName": "Fuel for own vehicle",
      "amount": "3500.50",
      "currency": "ETB",
      "expenseDate": "2026-12-23 10:30:00",
      "reference": "FUEL-2026-1223"
    }
  ],
  "pagination": { "page": 1, "limit": 20, "total": 1 }
}
```

---

### 3.5 Create manual company income

`POST /api/company-finance/incomes`

**Function:** Inserts a `CompanyIncome` row with `sourceType='MANUAL'` in a DB transaction. Used for fee income (Djibouti entrance, new supporter entrance, supporter agreement, other minor income) and off-platform/manual jobs with no `Journey` row. Validates the income type (UUID or key) and company access. If `idempotencyKey` already exists, returns `200` with the existing row instead of creating a duplicate.

**Headers:** `Authorization: Bearer <token>`
**Path params:** none

#### Body parameters

| Field | Type | Required | Validation | Description |
| --- | --- | --- | --- | --- |
| `companyIncomeTypeUniqueId` | string | **One of the 3 type fields required** | UUID or key `2..80` chars | Income type UUID |
| `incomeTypeKey` | string | ^ | `2..80` chars | Income type key (e.g. `DJIBOUTY_ENTRANCE_FEE`) |
| `incomeType` | string | ^ | `2..80` chars | Alias for `incomeTypeKey` |
| `grossAmount` | number | **Yes** | `> 0`, max 2 decimals | Gross amount received |
| `companyIncomeAmount` | number | No | `≥ 0`, max 2 decimals | Company's share; defaults to `grossAmount` |
| `supporterPayoutAmount` | number \| null | No | `≥ 0`, max 2 decimals | Supporter's share (if split) |
| `commissionRatePercent` | number \| null | No | `0..100`, max 2 decimals | Snapshotted rate (100 for OWN; the company's configured supporter rate otherwise) |
| `vehicleRelation` | string | No | `OWN`, `SUPPORTER`, `UNKNOWN` | Ownership relation snapshot; default `UNKNOWN` |
| `jobSource` | string | No | `COMPANY_ASSIGNED`, `SUPPORTER_DIRECT`, `MANUAL`, `UNKNOWN` | Job-source snapshot; default `MANUAL` |
| `currency` | string | No | 3 chars, uppercased; default `ETB` | Currency code |
| `incomeDate` | string | No | ISO-8601 date | Defaults to server now |
| `companyUniqueId` | UUID | No* | Valid UUID | Target company (required for platform admins / multi-company users) |
| `journeyUniqueId` | UUID | No | FK → `Journey` | Optional link to a journey |
| `journeyDecisionUniqueId` | UUID | No | FK → `JourneyDecisions` | Optional link |
| `assignmentUniqueId` | UUID | No | FK → `CompanyBidVehicleAssignment` | Optional link |
| `vehicleUniqueId` | UUID | No | FK → `Vehicle` | Optional link |
| `driverUserUniqueId` | UUID | No | FK → `Users` | Optional link |
| `reference` | string | No | max `120` | External reference |
| `idempotencyKey` | string | No | max `191` | Unique key for safe retries |
| `note` | string | No | max `2000` | Free-text detail |
| `accountUniqueId` | UUID | No | Valid UUID | Finance account the income is deposited into; defaults to the company's first active account when omitted |
| `accountNumber` | string | No | max `64` | Account number of the finance account; used to resolve the account when `accountUniqueId` is not provided |

**Example request (fee income)**
```bash
curl -X POST http://localhost:3000/api/company-finance/incomes \
  -H "Authorization: Bearer <accessToken>" \
  -H "Content-Type: application/json" \
  -d '{
    "incomeTypeKey": "DJIBOUTY_ENTRANCE_FEE",
    "grossAmount": 5000,
    "incomeDate": "2026-12-23T12:00:00Z",
    "reference": "DJIB-FEE-1223",
    "idempotencyKey": "djib-fee-1223"
  }'
```

**Example request (manual supporter job, 3% company commission)**
```json
{
  "incomeTypeKey": "SUPPORTER_COMMISSION_COMPANY_ASSIGNED",
  "grossAmount": 10000,
  "companyIncomeAmount": 300,
  "supporterPayoutAmount": 9700,
  "commissionRatePercent": 3,
  "vehicleRelation": "SUPPORTER",
  "jobSource": "COMPANY_ASSIGNED",
  "note": "Off-platform company-assigned supporter job"
}
```

**Response `200`**
```json
{
  "message": "Company income recorded",
  "data": {
    "companyIncomeUniqueId": "....",
    "companyUniqueId": "....",
    "companyIncomeTypeUniqueId": "e8a2b0d2-0004-4000-8000-000000000004",
    "incomeTypeKey": "DJIBOUTY_ENTRANCE_FEE",
    "sourceType": "MANUAL",
    "grossAmount": 5000,
    "companyIncomeAmount": 5000,
    "supporterPayoutAmount": null,
    "commissionRatePercent": null,
    "vehicleRelation": "UNKNOWN",
    "jobSource": "MANUAL",
    "currency": "ETB",
    "incomeDate": "2026-12-23T12:00:00.000Z",
    "idempotencyKey": "djib-fee-1223"
  }
}
```
On retry with the same `idempotencyKey`: `"message": "Company income already recorded"` and the existing row.

**Errors:** `400` missing/invalid income type or `grossAmount` (`Valid companyIncomeType is required`); `403` insufficient company role / no active membership; `401` invalid token.

---

### 3.6 List company incomes

`GET /api/company-finance/incomes`

**Function:** Paginated list of non-deleted `CompanyIncome` rows for one company, joined with `CompanyIncomeType`, ordered by `incomeDate DESC, companyIncomeId DESC`. Includes **both** `JOURNEY_SETTLEMENT` (created automatically on journey completion) and `MANUAL` rows. Access: active company member or platform admin.

**Headers:** `Authorization: Bearer <token>`
**Path params:** none
**Body:** none

#### Query parameters

| Field | Type | Required | Validation | Description |
| --- | --- | --- | --- | --- |
| `companyUniqueId` | UUID | No* | Valid UUID | Target company (required for platform admins; optional if single membership) |
| `companyIncomeTypeUniqueId` | string | No | UUID or income type key | Filter by income type |
| `sourceType` | string | No | `JOURNEY_SETTLEMENT`, `MANUAL` | Filter by origin |
| `fromDate` | string | No | ISO date | Inclusive lower bound on `incomeDate` |
| `toDate` | string | No | ISO date/time | Inclusive upper bound on `incomeDate`; use a full timestamp (e.g. `2026-12-31T23:59:59Z`) to include the whole day |
| `page` | number | No | integer ≥ 1, default `1` | Page number |
| `limit` | number | No | integer `1..100`, default `20` | Page size |

**Example request**
```bash
curl "http://localhost:3000/api/company-finance/incomes?sourceType=JOURNEY_SETTLEMENT&fromDate=2026-12-01&page=1&limit=20" \
  -H "Authorization: Bearer <accessToken>"
```

**Response `200`**
```json
{
  "message": "success",
  "data": [
    {
      "companyIncomeUniqueId": "....",
      "companyUniqueId": "....",
      "companyIncomeTypeUniqueId": "e8a2b0d2-0003-4000-8000-000000000003",
      "incomeTypeKey": "SUPPORTER_COMMISSION_DIRECT",
      "sourceType": "JOURNEY_SETTLEMENT",
      "journeyUniqueId": "....",
      "vehicleUniqueId": "....",
      "driverUserUniqueId": "....",
      "grossAmount": "1000.00",
      "companyIncomeAmount": "15.00",
      "supporterPayoutAmount": "985.00",
      "commissionRatePercent": "1.50",
      "vehicleRelation": "SUPPORTER",
      "jobSource": "SUPPORTER_DIRECT",
      "currency": "ETB",
      "incomeDate": "2026-12-23 14:00:00",
      "reference": "....",
      "idempotencyKey": "journey:<journeyUniqueId>:company:<companyUniqueId>:income"
    }
  ],
  "pagination": { "page": 1, "limit": 20, "total": 1 }
}
```

---

### 3.7 Settle accrued company income

`POST /api/company-finance/incomes/:companyIncomeUniqueId/settle`

**Function:** Transitions an `ACCRUED` company income row to `SETTLED` when cash is collected. This links the existing row to `JourneyPayments.paymentUniqueId` and **does not create a duplicate `CompanyIncome` row**. Idempotent when already settled.

**Headers:** `Authorization: Bearer <token>`
**Path params:** `companyIncomeUniqueId` (UUID, required)
**Body (optional, JSON):**

| Field | Type | Required | Validation | Description |
| --- | --- | --- | --- | --- |
| `paymentUniqueId` | UUID/null | No | Valid UUID | Link to `JourneyPayments.paymentUniqueId` (the actual collection/payment row) |
| `settledAt` | string | No | ISO-8601 date | Settlement timestamp; defaults to now |
| `settlementReference` | string | No | max 120 | Bank/receipt reference |

**Response `200`**: `{ "message": "Company income settled", "data": { ...incomeRow, "settlementStatus": "SETTLED", "paymentUniqueId": "...", "settledAt": "..." } }`
If already settled: `"Company income already settled"`.
Errors: `400` when row is `REVERSED` / invalid UUID, `404` not found, `403` access denied.

---

### 3.8 Reverse company income

`POST /api/company-finance/incomes/:companyIncomeUniqueId/reverse`

**Function:** Marks an income row as `REVERSED` (e.g. journey/payment voided). The row is kept for audit; no duplicate is created. Idempotent when already reversed.

**Headers:** `Authorization: Bearer <token>`
**Path params:** `companyIncomeUniqueId` (UUID, required)
**Body (JSON):**

| Field | Type | Required | Validation | Description |
| --- | --- | --- | --- | --- |
| `reason` | string | **Yes** | 2..500 chars | Why the income was reversed |

**Response `200`**: `{ "message": "Company income reversed", "data": { ...incomeRow, "settlementStatus": "REVERSED" } }`

---

### 3.9 Company job balance (dedicated `CompanyBalancePosting` table)

`GET /api/company-finance/balance`
`GET /api/company-finance/balance/postings` (alias: `/balance/daily`)
`POST /api/company-finance/balance/rebuild`

**Function:** Job income/expense balance lives in its **own dedicated table** `CompanyBalancePosting` — one row per actual cash movement (`INCOME`, `EXPENSE`, `REVERSAL`) with `openingBalance`, `amount`, and `closingBalance`. `UNIQUE(sourceType, sourceUniqueId)` makes every posting idempotent. The latest row gives the current net balance in **one lookup** — no summing 10 years of transactions and no redundant daily snapshot table.

**This is separate from the wallet** (`UserBalance.netBalance`, `GET /api/finance/company/:companyUniqueId/userBalance`), which is only for app usage deposits/subscriptions/service charges.

**Posting rules (actual payment only):**
- `ACCRUED` income created on journey completion does **not** change the balance.
- When payment is actually collected — `settleCompanyIncome` or `JourneyPayments` with `paymentStatus = completed` — the income is posted (`+companyIncomeAmount`) on the payment date.
- Creating a `CompanyExpense` posts (`-amount`) on the expense date.
- `SETTLED` manual income posts immediately; `ACCRUED` manual income posts on settlement.
- `reverseCompanyIncome` on a settled row posts a `REVERSAL` (`-companyIncomeAmount`).

**Query params (GET):** `companyUniqueId` (optional for single-membership company users; required for platform admins), `fromDate`, `toDate`, `page`, `limit`, `sourceType` (`INCOME`/`EXPENSE`/`REVERSAL`) for `/balance/postings`.

**Rebuild body (POST, platform admin only):** `{ "companyUniqueId": "<uuid>" }` — idempotently replays historical settled incomes and expenses into `CompanyBalancePosting` (run once after deployment).

**Response `200` (`GET /balance`)**
```json
{
  "message": "success",
  "data": {
    "companyUniqueId": "....",
    "sourceType": "INCOME",
    "sourceUniqueId": "....",
    "balanceDate": "2026-12-25",
    "amount": 1000,
    "openingBalance": 0,
    "closingBalance": 1000,
    "balance": 1000,
    "description": "Company income settled on payment",
    "createdAt": "2026-12-25 13:42:00",
    "currency": "ETB"
  }
}
```
After a `200` expense posting of `-200`, the next `GET /balance` returns `balance: 800` (`openingBalance: 1000`, `amount: -200`, `closingBalance: 800`). `GET /balance/postings` returns posting rows with `pagination`.

### 3.10 Company supporter commission rates

`GET /api/company-finance/commissions`
`POST /api/company-finance/commissions`
`PATCH /api/company-finance/commissions/:companyIncomeCommissionUniqueId`

**Function:** Manages the company's rate rules in `companyIncomeCommission` (`Database/schema/27_company_commission_rates.js`). A rule says what percent of the gross amount the company keeps when a **supporter** vehicle completes a job. `OWN` vehicles are always 100% and are not configurable. Rate edits apply immediately to new journey completions; history is preserved because older rules are closed with `effectiveTo`. No seed rows exist; each company inserts its own values.

**Access:** company owner/manager (active membership), or platform admin. Other company roles get `403`.

**Headers:** `Authorization: Bearer <token>`

#### `GET /commissions`

**Query params:** `companyUniqueId` (UUID, optional for single-company users), `jobSource` (`COMPANY_ASSIGNED` | `SUPPORTER_DIRECT`, optional).

**Response `200`**
```json
{
  "message": "success",
  "data": [
    {
      "companyIncomeCommissionUniqueId": "...",
      "companyUniqueId": "434c7830-c87d-491d-b796-c055698d912b",
      "jobSource": "COMPANY_ASSIGNED",
      "commissionRatePercent": "5.00",
      "effectiveFrom": "2026-12-26 10:00:00",
      "effectiveTo": null,
      "isActive": 1,
      "note": "Agreement 2027",
      "createdBy": "...",
      "createdAt": "2026-12-26 10:00:00",
      "updatedAt": null
    }
  ]
}
```

#### `POST /commissions`

**Body (JSON):**

| Field | Type | Required | Validation | Description |
| --- | --- | --- | --- | --- |
| `jobSource` | string | **Yes** | `COMPANY_ASSIGNED` or `SUPPORTER_DIRECT` | Which supporter job type the rate applies to |
| `commissionRatePercent` | number | **Yes** | `0..100`, max 2 decimals | Company's share of the gross amount |
| `effectiveFrom` | string | No | ISO-8601 date | When the rate starts; defaults to now |
| `companyUniqueId` | UUID | No* | Valid UUID | Required for platform admins / multi-company users |
| `note` | string | No | max 500 | Free-text note |

**Behavior:** rejects `400` when a rule with the same or a later `effectiveFrom` already exists for the same `jobSource`; closes the previous open rule (`effectiveTo = new effectiveFrom`); inserts the new rule.

**Response `200`**: `{ "message": "Commission rate created", "data": { ...rule } }`.

#### `PATCH /commissions/:companyIncomeCommissionUniqueId`

**Body (JSON, at least one field):**

| Field | Type | Required | Validation | Description |
| --- | --- | --- | --- | --- |
| `commissionRatePercent` | number | No | `0..100`, max 2 decimals | New rate (applied immediately) |
| `isActive` | boolean | No | `true` / `false` | `false` sets `isActive = 0` and closes the rule (`effectiveTo = now`); `true` reopens it and closes other open rules for the same `jobSource` |
| `note` | string | No | max 500 | Free-text note |

**Response `200`**: `{ "message": "Commission rate updated", "data": { ...rule } }`.
Errors: `400` invalid body, `403` not owner/manager, `404` rule not found.

---

## 4. Automatic journey settlement (no HTTP route)

Company income is recorded **when the company issues the receipt**, not at journey completion:

1. `completeJourney` creates **no** `JobRecite` row and **no** `CompanyIncome` row. The journey is saved with `Journey.journeyReceiptIssued = 0`. The company sees it in the Receipts tab under "Completed jobs without receipt".
2. When the company issues the receipt (`POST /api/transportCompany/receipts/generate` for a platform journey, inside the same DB transaction), `recordJourneyCompanyIncome(journeyUniqueId, { at: issuedAt })` runs. It resolves the vehicle from `CompanyBidVehicleAssignment.vehicleUniqueId` or the driver's active `VehicleDriver` link, and the company context: assigned bid company or active `CompanyVehicle.fleetAvailabilityStatus='active'`.
3. It snapshots the split. Idempotency key `journey:<journeyId>:company:<companyId>:income` prevents a duplicate row; a journey that already has an income row keeps it.
4. When a platform receipt is voided, the accrued company income row for that journey is reversed (`reverseCompanyIncome`, best-effort).

| Ownership / fleet condition | `vehicleRelation` | `jobSource` | Company rate | Supporter rate | `incomeTypeKey` |

| --- | --- | --- | --- | --- | --- |
| Active `VehicleOwnership.roleId=8` (company) with `ownerUniqueId = companyUniqueId` | `OWN` | assigned or direct | `100%` (fixed) | `0%` | `TRANSPORT_OWN_VEHICLE` |
| Active company fleet, not company-owned, company assignment exists | `SUPPORTER` | `COMPANY_ASSIGNED` | company rule `R%` | `100% - R%` | `SUPPORTER_COMMISSION_COMPANY_ASSIGNED` |
| Active company fleet, not company-owned, no company assignment | `SUPPORTER` | `SUPPORTER_DIRECT` | company rule `R%` | `100% - R%` | `SUPPORTER_COMMISSION_DIRECT` |
| No company fleet/ownership relation | — | — | no row | — | — |

**Company rate resolution (SUPPORTER):** the service looks up `companyIncomeCommission` for the company and `jobSource` at the **receipt issue time** (`issuedAt`): active, not deleted, `effectiveFrom <= issuedAt`, and `effectiveTo IS NULL OR effectiveTo > issuedAt`; the latest matching rule wins. `companyIncomeAmount = round(gross × R / 100)` and `supporterPayoutAmount = round(gross − companyIncomeAmount)`. The resolved rate and amounts are snapshotted into the `CompanyIncome` row, so later rate edits never change history. Each company's Owner/Manager sets its own rates (see 3.10); **no rate rows are seeded and there is no default rate**. If a company has no matching rule, the company share is 0% and the supporter gets the full gross amount. `OWN` stays fixed at 100% and does not read the rate table.

Gross amount = `JourneyDecisions.shippingCostByDriver ?? ShipperRequest.shippingCost ?? Journey.fare`. Idempotency key = `journey:<journeyUniqueId>:company:<companyUniqueId>:income`. Later fleet/ownership changes do not alter existing rows. The row starts `ACCRUED` and is **not** posted to `CompanyBalancePosting` until actual payment/settlement moves it to `SETTLED`. `incomeDate` stays the journey completion date.

---

## 5. Error response format & status codes

`AppError` (`Utils/AppError.js`) produces:
```json
{
  "status": "fail",
  "message": "Request body cannot be empty for POST requests to /api/company-finance/expenses",
  "code": "VALIDATION_ERROR",
  "details": [{ "field": "companyExpenseTypeUniqueId", "message": "\"companyExpenseTypeUniqueId\" is required" }]
}
```

| Status | When |
| --- | --- |
| `400` | Joi validation failure (`VALIDATION_ERROR`), empty POST body, `companyUniqueId` required for platform admin, invalid/missing expense or income type (`BAD_REQUEST`), `Joi.date().iso()` rejects impossible dates |
| `401` | Missing, malformed, expired, or revoked token (`UNAUTHORIZED`) |
| `403` | Not an active member of the target company, or write attempted by non-owner/non-manager company member (`FORBIDDEN`) |
| `404` | Company not found (`NOT_FOUND`) |
| `500` | Unexpected database/server error |

---

## 6. Related receipt / EIMS API routes (quick reference)

Full body/query/response docs: **[EIMS_API_DOCS.md](./EIMS_API_DOCS.md)**; setup: **[EIMS_INTEGRATION.md](./EIMS_INTEGRATION.md)**.

| Method | Path | Function | Access |
| --- | --- | --- | --- |
| `POST` | `/api/transportCompany/receipts/generate` | Commit `JobRecite` (sets `Journey.journeyReceiptIssued = 1`), then submit EIMS invoice outside the transaction (best-effort). `jobSource`: `PLATFORM_JOURNEY` (`journeyUniqueId`) or `OFF_PLATFORM` (`companyUniqueId`, `jobCompletedAt`, `serviceDescription`, `amount`, `driverPhone`, …); optional `customerTin`, `idempotencyKey` (off-platform) | Company admin (role `7`, active membership) or system admin (`3`/`6`) |
| `GET` | `/api/transportCompany/receipts/pending-journeys` | Completed journeys with no receipt (`journeyReceiptIssued = 0`). Query: `companyUniqueId`, `page`, `limit` | Company-confined / system admin |
| `GET` | `/api/transportCompany/receipts` | List receipts (`page`, `limit`, `receiptStatus`, `fiscalStatus`, `jobSource`, `fromDate`, `toDate`) | Company-confined / system admin |
| `GET` | `/api/transportCompany/receipts/:jobReciteUniqueId` | Get one receipt with fiscal fields | Company-confined / system admin |
| `GET` | `/api/transportCompany/receipts/:jobReciteUniqueId/download` | Download shipper-facing receipt (no 1.5/3/100 split) | Company-confined / system admin |
| `POST` | `/api/transportCompany/receipts/:jobReciteUniqueId/submit-eims` | Retry/submit EIMS registration (idempotent when `issued`) | Company-confined / system admin |
| `GET` | `/api/transportCompany/receipts/:jobReciteUniqueId/events` | Read `JobReciteEvent` fiscal audit trail (redacted) | Company-confined / system admin |
| `POST` | `/api/transportCompany/receipts/:jobReciteUniqueId/void` | Cancel in EIMS first, then void locally (`{ "reason": "..." }`) | System admin only (`3`/`6`) |
| `GET` | `/api/admin/tax-profile` | Read `PlatformTaxProfile` (VAT rate/mode, fiscal settings) | System admin (`3`/`6`) |
| `PUT` | `/api/admin/tax-profile` | Update VAT rate/mode and fiscal config | System admin (`3`/`6`) |
| `GET` | `/api/admin/tax-profile/eims-status` | EIMS config/certificate readiness diagnostics | System admin (`3`/`6`) |
| `POST` | `/api/admin/tax-profile/eims-verify` | Verify an IRN with MoR (`{ "irn": "..." }`) | System admin (`3`/`6`) |
