# Driver & Company Payments — Unified `UserDeposit` Plan

**Status:** Implemented (uncommitted) — driver + company share the unified owner model
**Date:** 2026-12-06
**Scope:** Reuse the existing `UserDeposit` / `UserBalance` / `UserSubscription` domain for both drivers and transport companies
**Related work:** Driver SantimPay + manual deposit flow (implemented, uncommitted)

---

## 1. Objective

Let a driver **and** a transport company pay the platform through the same deposit flow:

- **SantimPay** — hosted checkout, confirmed by webhook.
- **Manual deposit** — the payer submits a bank-transfer receipt, an admin approves or rejects it.
- **Prepaid balance** — a completed deposit credits the owner's `UserBalance`; subscriptions, commissions, and other charges deduct from that balance.

The same rows, services, webhook, and status machine are used for both owner types. The only difference is the owner identity (`DRIVER` vs `COMPANY`), authorization, and which table is joined for display.

This replaces the earlier design that created separate `CompanyPayment`, `CompanyBalance`, and `CompanySubscription` tables.

---

## 2. Core Decisions

### 2.1 Use the existing `UserDeposit` table

No new payment table. Every deposit — driver or company — is a `UserDeposit` row.

The owner column is renamed:

```diff
- driverUniqueId VARCHAR(36) NOT NULL
+ userUniqueId VARCHAR(36) NOT NULL
```

`userUniqueId` holds either:

- `Users.userUniqueId` when the owner is a driver/user, or
- `TransportCompany.companyUniqueId` when the owner is a company.

### 2.2 Add an `ownerType` discriminator

The owner identifier alone is not safe enough:

- `Users.userUniqueId` and `TransportCompany.companyUniqueId` are independent UUID spaces; the DB cannot enforce one FK across both.
- Queries need to know which table to join for display and which path to use for authorization.
- Wallet credit must go to the right owner even in the (unlikely) event of a UUID collision.

Add:

```sql
ownerType ENUM('DRIVER','COMPANY') NOT NULL DEFAULT 'DRIVER'
```

`userUniqueId` remains the identifier; `ownerType` tells us how to interpret it. Existing rows backfill to `DRIVER`.

### 2.3 Same pattern for driver and company

Drivers are not a separate code path. After this change:

| Concern | Driver | Company |
|---|---|---|
| Deposit row | `UserDeposit` | `UserDeposit` |
| Owner | `ownerType='DRIVER'`, `userUniqueId=Users.userUniqueId` | `ownerType='COMPANY'`, `userUniqueId=TransportCompany.companyUniqueId` |
| Balance | `UserBalance` | `UserBalance` |
| Subscription | `UserSubscription` | `UserSubscription` |
| SantimPay | same service + webhook | same service + webhook |
| Manual approval | same service + admin route | same service + admin route |
| Status machine | same | same |

Only the controller/authorization layer resolves the owner and enforces access.

### 2.4 `depositURL` vs `externalTransactionId`

Keep the separation already implemented for drivers:

- `depositURL` — **where/how to pay**: SantimPay checkout URL, or the uploaded bank receipt URL. Never overwritten by a gateway reference.
- `externalTransactionId` — **the external proof of payment**: SantimPay `txnId`, or the bank transfer reference for a manual deposit. Unique, so one external transaction can never settle two deposits.

### 2.5 Prepaid wallet model

A deposit is a **credit**. It becomes a `UserBalance` row with `transactionType='Deposit'` (or `transactionType='Adjustment'` for admin credits).

Charges are **debits** against the same balance:

- subscription activation → `transactionType='Subscription'`
- commission settlement → `transactionType='Commission'`
- refunds → `transactionType='Refund'`
- other platform expenses → `transactionType='Expense'` (new enum value)

The balance is a ledger: each row stores the resulting `netBalance`, exactly like the driver balance today.

### 2.6 Assumptions to confirm

| # | Question | Assumed default |
|---|----------|-----------------|
| 1 | Billing model | **Prepaid wallet**; deposits top up, charges deduct |
| 2 | Manual deposits require admin approval? | **Yes, always** |
| 3 | Can the balance go negative? | **Yes** for charges (debt), matching driver behavior; deposits must be positive |
| 4 | One active subscription per owner? | **Yes**; enforced in a transaction |
| 5 | Plans | Reuse `SubscriptionPlan` / `SubscriptionPlanPricing` with an `audience` flag |
| 6 | Who can pay for a company? | Company members with role `owner` or `manager` |
| 7 | Which companies can pay? | Only `TransportCompany.approvalStatus='approved'` |
| 8 | Does `ownerType` stay explicit? | **Yes**; see §2.2 |

---

## 3. Ownership Model

```mermaid
erDiagram
    Users ||--o{ UserDeposit : owns_when_DRIVER
    TransportCompany ||--o{ UserDeposit : owns_when_COMPANY
    Users ||--o{ UserBalance : owns_when_DRIVER
    TransportCompany ||--o{ UserBalance : owns_when_COMPANY
    Users ||--o{ UserSubscription : owns_when_DRIVER
    TransportCompany ||--o{ UserSubscription : owns_when_COMPANY

    UserDeposit ||--o{ UserBalance : credits
    UserSubscription ||--o{ UserBalance : debits
    CompanyCommission ||--o{ UserBalance : debits
```

`(ownerType, userUniqueId)` is the logical owner key. It is indexed but intentionally has no single FK, because it references one of two tables.

Application-level validation guarantees the owner exists and the caller is allowed to act for it:

- `ownerType='DRIVER'` → `userUniqueId` must exist in `Users`.
- `ownerType='COMPANY'` → `userUniqueId` must exist in `TransportCompany` and the caller must have an active `CompanyMembership` with role `owner` or `manager`.

**Important — owner columns vs audit columns.** Only the owner column (`UserDeposit.userUniqueId`, `UserBalance.userUniqueId`, `UserSubscription.userUniqueId`) becomes polymorphic. Every `*CreatedBy`, `*UpdatedBy`, and `*DeletedBy` column stays a human actor and keeps its `FOREIGN KEY ... REFERENCES Users(userUniqueId)`. When a company row is written, these columns must receive the acting member's `Users.userUniqueId`, never `companyUniqueId`. In particular, the balance credit must use `userBalanceCreatedBy = deposit.userDepositCreatedBy` (the company member who initiated the deposit) or a configured system user, not the company id.

---

## 4. Schema Changes

Fresh databases use the ordered slices; existing deployments use `npm run db:migrate`. `createTable()` must not run schema changes.

### 4.1 `UserDeposit` — `Database/schema/14_finance.js`

```sql
CREATE TABLE IF NOT EXISTS UserDeposit (
  userDepositId INT AUTO_INCREMENT PRIMARY KEY,
  userDepositUniqueId VARCHAR(36) NOT NULL UNIQUE,

  -- Owner: a user/driver (Users) or a company (TransportCompany)
  userUniqueId VARCHAR(36) NOT NULL,
  ownerType ENUM('DRIVER','COMPANY') NOT NULL DEFAULT 'DRIVER',

  depositAmount DOUBLE NOT NULL,
  depositSourceUniqueId VARCHAR(36) NOT NULL,
  accountUniqueId VARCHAR(36) NULL,

  depositStatus ENUM('requested','approved','rejected','FAILED','PENDING','COMPLETED')
    NOT NULL DEFAULT 'requested',

  depositURL TEXT NOT NULL,                 -- checkout URL or receipt URL
  externalTransactionId VARCHAR(255) NULL,  -- SantimPay txnId or bank reference
  depositTime DATETIME NOT NULL,
  acceptRejectReason VARCHAR(2000),

  userDepositCreatedBy VARCHAR(36) NOT NULL,
  userDepositUpdatedBy VARCHAR(36) NULL,
  userDepositDeletedBy VARCHAR(36) NULL,
  userDepositCreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  userDepositUpdatedAt DATETIME NULL,
  userDepositDeletedAt DATETIME NULL,

  UNIQUE KEY uq_userDeposit_externalTransactionId (externalTransactionId),
  INDEX idx_userDeposit_owner (ownerType, userUniqueId),
  INDEX idx_userDeposit_owner_status (ownerType, userUniqueId, depositStatus),

  FOREIGN KEY (accountUniqueId) REFERENCES FinancialInstitutionAccounts(accountUniqueId),
  FOREIGN KEY (depositSourceUniqueId) REFERENCES DepositSource(depositSourceUniqueId),
  FOREIGN KEY (userDepositCreatedBy) REFERENCES Users(userUniqueId),
  FOREIGN KEY (userDepositUpdatedBy) REFERENCES Users(userUniqueId),
  FOREIGN KEY (userDepositDeletedBy) REFERENCES Users(userUniqueId)
);
```

Changes from today:

- `driverUniqueId` → `userUniqueId`.
- Add `ownerType`.
- Drop `FOREIGN KEY (driverUniqueId) REFERENCES Users(userUniqueId)`; the owner may be a company.
- Keep the audit FKs (`userDepositCreatedBy`, etc.) because those always reference a human `Users` row.
- Existing `externalTransactionId` unique index and `depositURL` semantics stay.

### 4.2 `UserBalance` — `Database/schema/14_finance.js`

`UserBalance` already has `userUniqueId`. It needs `ownerType`, an extended transaction enum, and the Users FK removed.

```sql
CREATE TABLE IF NOT EXISTS UserBalance (
  userBalanceId INT AUTO_INCREMENT PRIMARY KEY,
  userBalanceUniqueId VARCHAR(36) UNIQUE NOT NULL,

  userUniqueId VARCHAR(36) NOT NULL,        -- Users.userUniqueId or TransportCompany.companyUniqueId
  ownerType ENUM('DRIVER','COMPANY') NOT NULL DEFAULT 'DRIVER',

  transactionType ENUM(
    'Deposit','Commission','Transfer','Refund','Subscription','freeGift','Expense','Adjustment'
  ) NOT NULL,
  transactionUniqueId VARCHAR(36) NOT NULL,
  transactionTime DATETIME NOT NULL,
  userBalanceAdjustmentType ENUM('reversal','adjustment','creation') NOT NULL,
  netBalance DECIMAL(10,2) NOT NULL,

  userBalanceCreatedBy VARCHAR(36) NOT NULL,
  userBalanceUpdatedBy VARCHAR(36) NULL,
  userBalanceDeletedBy VARCHAR(36) NULL,
  userBalanceCreatedAt DATETIME NOT NULL,
  userBalanceUpdatedAt DATETIME NULL,
  userBalanceDeletedAt DATETIME NULL,

  INDEX idx_userBalance_owner (ownerType, userUniqueId, userBalanceId),

  FOREIGN KEY (userBalanceCreatedBy) REFERENCES Users(userUniqueId),
  FOREIGN KEY (userBalanceUpdatedBy) REFERENCES Users(userUniqueId),
  FOREIGN KEY (userBalanceDeletedBy) REFERENCES Users(userUniqueId)
);
```

Changes:

- Add `ownerType`.
- Drop `FOREIGN KEY (userUniqueId) REFERENCES Users(userUniqueId)`.
- Add `Expense` and `Adjustment` to `transactionType`.
- Keep the existing ledger idempotency: only `creation` rows are deduped by `(transactionUniqueId, transactionType)`.

### 4.3 `UserSubscription` — `Database/schema/13_subscriptions.js`

Needed so a company can hold a subscription in the same table as a driver.

```diff
- driverUniqueId VARCHAR(36) NOT NULL
+ userUniqueId VARCHAR(36) NOT NULL
+ ownerType ENUM('DRIVER','COMPANY') NOT NULL DEFAULT 'DRIVER'
...
- FOREIGN KEY (driverUniqueId) REFERENCES Users(userUniqueId)
+ INDEX idx_userSubscription_owner (ownerType, userUniqueId, endDate)
```

Keep the existing `subscriptionPlanPricingUniqueId` FK, dates, and audit columns.

### 4.4 Plans

Reuse `SubscriptionPlan` and `SubscriptionPlanPricing`. Add an audience flag so a company cannot buy a driver plan:

```sql
ALTER TABLE SubscriptionPlan
  ADD COLUMN audience ENUM('DRIVER','COMPANY','BOTH') NOT NULL DEFAULT 'DRIVER';
```

Existing plans remain `DRIVER`. Company checkout only accepts pricing whose plan is `COMPANY` or `BOTH` and whose effective dates cover today.

### 4.5 No new company payment tables

The earlier `CompanyPayment`, `CompanyBalance`, `CompanySubscription`, and `CompanyPaymentEvent` tables are **dropped from the plan**. Company money is represented by:

- `UserDeposit` rows (`ownerType='COMPANY'`), and
- `UserBalance` rows (`ownerType='COMPANY'`).

`CompanyCommission` stays as-is and links to its settlement debit through `UserBalance.transactionUniqueId`.

---

## 5. Status State Machine

`UserDeposit.depositStatus` is shared by both owner types and both payment methods.

### SantimPay

| From | Event | To | Who |
|------|-------|----|-----|
| — | checkout created | `PENDING` | system |
| `PENDING` | webhook success | `COMPLETED` | webhook |
| `PENDING` | webhook failure / expiry | `FAILED` | webhook / system |

### Manual

| From | Event | To | Who |
|------|-------|----|-----|
| — | receipt submitted | `requested` | driver / company member |
| `requested` | admin approves | `approved` | admin |
| `requested` | admin rejects | `rejected` | admin |

`COMPLETED`, `FAILED`, `approved`, and `rejected` are terminal. A retry is a new `UserDeposit` row.

Only conditional transitions are allowed:

```sql
-- SantimPay success
UPDATE UserDeposit
SET depositStatus = 'COMPLETED',
    externalTransactionId = ?,
    depositTime = ?,
    acceptRejectReason = ?
WHERE userDepositUniqueId = ? AND depositStatus = 'PENDING';

-- Manual approval
UPDATE UserDeposit
SET depositStatus = 'approved',
    userDepositUpdatedBy = ?,
    depositTime = ?,
    acceptRejectReason = ?
WHERE userDepositUniqueId = ? AND depositStatus = 'requested';
```

Check `affectedRows === 1`; otherwise treat the call as an idempotent no-op or a `409`, never as a second credit.

---

## 6. Payment Flows

### 6.1 SantimPay

1. Payer calls the initiate endpoint.
2. Backend:
   - Resolves the owner (`ownerType`, `userUniqueId`).
   - For a company: verifies active `CompanyMembership` with role `owner`/`manager` and `TransportCompany.approvalStatus='approved'`.
   - Creates `UserDeposit` as `PENDING` with `depositURL` temporarily set to the deposit UUID (required by the `NOT NULL` column).
   - Calls SantimPay with `thirdPartyId = userDepositUniqueId`.
   - Stores the returned checkout URL in `depositURL` and returns it.
3. App opens the URL in an in-app WebView.
4. SantimPay calls the webhook with `thirdPartyId`, `txnId`, amount, status, and `Signed-Token`.
5. Backend:
   - Verifies the signature. Invalid → `401`/`400`, change nothing.
   - Loads the deposit by `thirdPartyId` with `SELECT ... FOR UPDATE`.
   - Rejects deposits whose `ownerType`/`userUniqueId` no longer match an existing owner.
   - Compares the webhook amount and currency against the stored `depositAmount` in integer cents. Mismatch → `FAILED`, no credit.
   - Conditionally updates `PENDING → COMPLETED` (or `FAILED`).
   - Stores `externalTransactionId = txnId`, never touching `depositURL`.
   - Credits `UserBalance` with `ownerType` and `userUniqueId` from the deposit row, using the **stored** amount.
   - Sets `userBalanceCreatedBy` to the human actor (`deposit.userDepositCreatedBy`), because that column keeps its FK to `Users`; for a company this is the member who initiated the deposit, not the company id.
   - Duplicate/already-completed webhooks return `200` with no change.
6. App reloads the deposit list when checkout closes.

The existing driver webhook implementation already does the lock, amount check, conditional update, and idempotent duplicate handling. The company path reuses it unchanged; only the owner resolution and balance credit use `ownerType` + `userUniqueId`.

### 6.2 Manual deposit

1. Payer uploads the receipt through the existing upload flow and gets a URL.
2. Calls the manual deposit endpoint with `depositURL`, `accountUniqueId`, `depositAmount`, and optional bank reference.
3. Backend:
   - Resolves and authorizes the owner.
   - Rejects a duplicate `externalTransactionId` (bank reference) with `409`.
   - Creates `UserDeposit` with `depositStatus='requested'`.
4. Admin approves or rejects through the existing admin deposit update route:
   - Approve → conditional `requested → approved`, then credit `UserBalance` once.
   - Reject → `requested → rejected`, store `acceptRejectReason`.
5. Re-approving an already `approved` deposit is a no-op, not a second credit.

### 6.3 Driver parity

The driver app keeps the same endpoints and payloads. Internally:

- The controller sets `ownerType='DRIVER'` and `userUniqueId = req.user.userUniqueId`.
- The same `UserDeposit`, `UserBalance`, and `UserSubscription` services run.
- The deprecated `driverUniqueId` query/body field is accepted as an alias and mapped to `userUniqueId` + `ownerType='DRIVER'` for one release, so the current driver app does not break.

There is no driver-only table and no duplicated company service.

---

## 7. Balance & Deductions

`UserBalance` is the single ledger for both owner types.

### Credit

```js
prepareAndCreateNewBalance({
  addOrDeduct: "add",
  amount: verifiedAmount,
  userUniqueId,
  ownerType,
  transactionType: "Deposit",
  transactionUniqueId: userDepositUniqueId,
  userBalanceCreatedBy: actorUserId, // always a Users.userUniqueId
});
```

### Debit

```js
prepareAndCreateNewBalance({
  addOrDeduct: "deduct",
  amount,
  userUniqueId,
  ownerType,
  transactionType: "Subscription", // or Commission / Expense / Refund
  transactionUniqueId: userSubscriptionUniqueId,
  userBalanceCreatedBy: actorUserId, // always a Users.userUniqueId
});
```

Rules:

- The latest row for `(ownerType, userUniqueId)` is the current balance.
- A charge may drive the balance negative, matching today's driver behavior (`prepareAndCreateNewBalance` already allows deductions below zero).
- A deposit must be positive.
- `createUserBalance` dedupes `creation` rows by `(transactionUniqueId, transactionType)`, so a duplicate webhook or double approval cannot double-credit.
- `transactionUniqueId` points at the business object (`userDepositUniqueId`, `userSubscriptionUniqueId`, `companyCommissionUniqueId`) and intentionally has no FK, matching the current design.

---

## 8. API Design

### 8.1 Driver routes (unchanged externally)

| Method | Path | Purpose |
|--------|------|---------|
| `POST` | `/api/finance/userDeposit` | Create manual deposit |
| `GET` | `/api/finance/userDeposit` | List own deposits |
| `PUT` | `/api/finance/userDeposit/:userDepositUniqueId` | Admin approve/reject |
| `DELETE` | `/api/finance/userDeposit/:userDepositUniqueId` | Admin reversal |
| `POST` | `/api/finance/userDeposit/initiateSantimPay` | Create PENDING + checkout URL |
| `POST` | `/api/finance/userDeposit/santimPay/webhook` | SantimPay webhook |

The controller currently derives `driverUniqueId` from `req.user`. Rename that to `userUniqueId` and set `ownerType='DRIVER'`.

### 8.2 Company routes (new, same services)

Prefix: `/api/finance/company/:companyUniqueId`

| Method | Path | Purpose |
|--------|------|---------|
| `POST` | `/userDeposit` | Create manual company deposit |
| `GET` | `/userDeposit` | List company deposits (paginated, status filter) |
| `POST` | `/userDeposit/initiateSantimPay` | Create PENDING + checkout URL |
| `GET` | `/userBalance` | Current company balance + ledger |
| `POST` | `/userSubscription` | Buy a `COMPANY`/`BOTH` plan from the wallet |
| `GET` | `/userSubscription` | Active/current subscription |
| `GET` | `/userSubscription/history` | Subscription history |

Admin routes:

| Method | Path | Purpose |
|--------|------|---------|
| `GET` | `/api/finance/userDeposit/admin?ownerType=COMPANY` | List company deposits |
| `PUT` | `/api/finance/userDeposit/:userDepositUniqueId` | Approve/reject any owner type |
| `DELETE` | `/api/finance/userDeposit/:userDepositUniqueId` | Reverse any owner type |

The company routes call the same `Services/UserDeposit` and `Services/UserBalance` functions with:

```js
{ ownerType: "COMPANY", userUniqueId: companyUniqueId }
```

### 8.3 Webhook

One endpoint only:

```text
POST /api/finance/userDeposit/santimPay/webhook
```

It is unauthenticated but signature-protected, and resolves `ownerType` `userUniqueId` from the `UserDeposit` row. No company-specific webhook is needed.

---

## 9. Authorization

| Caller | Rule |
|--------|------|
| Driver | Authenticated; can only read/create their own `ownerType='DRIVER'` deposits |
| Company member | Authenticated + active `CompanyMembership` for `companyUniqueId` + role `owner` or `manager` |
| Company (other roles) | `403` generic |
| Admin | Existing admin middleware; can list/approve/reject/reverse any deposit |
| Webhook | No user session; `Signed-Token` signature only |

Never trust a client-supplied `ownerType` or `userUniqueId` on a write. Derive the owner from the route and the authenticated user's membership.

---

## 10. Validation & Error Rules

| Input | Rule | Failure |
|-------|------|---------|
| `ownerType` | strict `DRIVER`/`COMPANY` | `400` |
| `userUniqueId`, `companyUniqueId`, deposit id, account id | strict UUID | `400` |
| `depositAmount` | numeric; SantimPay `>= 5`; manual `> 0` | `400` |
| `externalTransactionId` | `<= 255`, safe charset, unique | `409`/`400` |
| `depositURL` | `http`/`https`, uploaded asset for manual | `400` |
| `depositStatus` on admin update | allowed enum only | `400` |
| `acceptRejectReason` | required on reject, `<= 2000` chars | `400` |
| List filters (`status`, dates, search) | loose parsing | empty result, not `400` |
| Unknown owner/deposit/plan | not found | `404` generic |
| Illegal transition | e.g. approve a `PENDING` manual deposit | `409` |
| Company membership/role | not a member / wrong role | `403` generic |
| SantimPay credential/upstream key failure | masked | `502` |
| Genuine gateway rejection | safe message | `400` |

Keep CWE-209/CWE-204 hardening: no stacks, SQL, internal paths, upstream raw bodies, or credential details. Use `AppError` with fixed safe messages.

---

## 11. Migration & Deployment

`createTable()` must not run schema changes. Fresh databases use the ordered `Database/schema/*.js` slices; existing deployments run `npm run db:migrate`.

### 11.1 Idempotent migration

Add `ensureUnifiedPaymentOwnerColumns(adminConnection)` in `Services/Database/tableManage.service.js` and call it from `runSchemaMigrations()`.

For each of `UserDeposit`, `UserBalance`, and `UserSubscription`:

1. **Drop the owner FK to `Users`** if it exists. Discover it rather than hard-coding the name:

   ```sql
   SELECT CONSTRAINT_NAME
   FROM information_schema.KEY_COLUMN_USAGE
   WHERE TABLE_SCHEMA = ?
     AND TABLE_NAME = ?
     AND COLUMN_NAME = ?
     AND REFERENCED_TABLE_NAME = 'Users';
   ```

2. **Rename** the owner column where needed:

   ```sql
   ALTER TABLE UserDeposit
     CHANGE COLUMN driverUniqueId userUniqueId VARCHAR(36) NOT NULL;

   ALTER TABLE UserSubscription
     CHANGE COLUMN driverUniqueId userUniqueId VARCHAR(36) NOT NULL;
   ```

3. **Add `ownerType`** if missing:

   ```sql
   ALTER TABLE <table>
     ADD COLUMN ownerType ENUM('DRIVER','COMPANY') NOT NULL DEFAULT 'DRIVER';
   ```

4. **Backfill** existing rows (defensive; the default already covers them):

   ```sql
   UPDATE <table> SET ownerType = 'DRIVER' WHERE ownerType IS NULL;
   ```

5. **Add indexes** if missing:

   ```sql
   ALTER TABLE UserDeposit
     ADD INDEX idx_userDeposit_owner (ownerType, userUniqueId),
     ADD INDEX idx_userDeposit_owner_status (ownerType, userUniqueId, depositStatus);

   ALTER TABLE UserBalance
     ADD INDEX idx_userBalance_owner (ownerType, userUniqueId, userBalanceId);

   ALTER TABLE UserSubscription
     ADD INDEX idx_userSubscription_owner (ownerType, userUniqueId, endDate);
   ```

6. **Extend the `UserBalance.transactionType` enum** to include `Expense` and `Adjustment`. Check `information_schema.COLUMNS.COLUMN_TYPE` first so a second run is a no-op.

7. **Keep** the existing `ensureUserDepositExternalTransactionId` migration. It is still required.

### 11.2 Fresh schema

Update:

- `Database/schema/14_finance.js` — `UserDeposit`, `UserBalance`.
- `Database/schema/13_subscriptions.js` — `UserSubscription`.
- Add the `SubscriptionPlan.audience` column per §4.4.

No new schema slice and no `Database/schema/index.js` change.

### 11.3 Verification

```sql
SHOW COLUMNS FROM UserDeposit LIKE 'userUniqueId';
SHOW COLUMNS FROM UserDeposit LIKE 'ownerType';
SHOW COLUMNS FROM UserBalance LIKE 'ownerType';
SHOW COLUMNS FROM UserSubscription LIKE 'userUniqueId';
SHOW INDEX FROM UserDeposit WHERE Key_name LIKE 'idx_userDeposit_owner%';
```

Run `npm run db:migrate` twice; the second run must report no changes.

### 11.4 Backward compatibility

- Keep accepting `driverUniqueId` as a deprecated alias in query/body validation for one release; map it to `userUniqueId` + `ownerType='DRIVER'`.
- Existing driver rows are already `DRIVER` after the backfill.
- No existing company rows exist, so no company backfill is needed.

### 11.5 Rollback

- Rename the columns back and drop `ownerType` only after stopping writes.
- Restore the `Users` FKs only if no company rows exist.
- The added indexes and enum values are additive and can remain.

---

## 12. Code Change Map

| File / area | Change |
|---|---|
| `Database/schema/14_finance.js` | `UserDeposit` rename + `ownerType` + owner index; `UserBalance` `ownerType` + enum + FK drop |
| `Database/schema/13_subscriptions.js` | `UserSubscription` rename + `ownerType` |
| `Services/Database/tableManage.service.js` | `ensureUnifiedPaymentOwnerColumns` migration, wired into `runSchemaMigrations` |
| `Controllers/UserDeposit.controller.js` | resolve `ownerType`/`userUniqueId`; driver routes set `DRIVER`; company routes authorize membership |
| `Routes/finance/UserDeposit.routes.js` | keep driver routes; add company routes |
| `Validations/UserDeposit.schema.js` | `ownerType`, `userUniqueId`, company ids; keep `driverUniqueId` alias |
| `Services/UserDeposit/create.service.js` | write `userUniqueId` + `ownerType` |
| `Services/UserDeposit/read.service.js` | filter by `ownerType`/`userUniqueId`; join `Users` or `TransportCompany` for display |
| `Services/UserDeposit/update.service.js` | approve/reject by owner; credit the correct balance |
| `Services/UserDeposit/delete.service.js` | reverse by owner |
| `Services/UserDeposit/payment.service.js` | SantimPay initiate/webhook use `userUniqueId` + `ownerType`; credit stored amount |
| `Services/UserBalance.service/*` | accept `ownerType`, default `DRIVER`; query `(ownerType, userUniqueId)` |
| `Services/UserSubscription*` | accept `ownerType`; company subscription access + deduction |
| `E2ETests/Finance/Balance.js` | driver regression + company deposit/balance/subscription cases |
| `E2ETests/Finance/CompanyFinance.js` | company authz/deposit/balance/subscription suite |

Keep the existing SantimPay fixes: masked `502`, amount/currency verification, row lock, conditional status update, `externalTransactionId` unique, and `depositURL` preservation.

---

## 13. Testing Plan

All tests live in `E2ETests/` (no standalone Jest tests) and run against localhost. Report the real tally (`passed / failed / skipped`, server `5xx` count); do not claim all tests pass unless the run shows it.

### Driver regression (must not break)

- Create manual deposit, list, admin approve, balance credit, admin reject.
- SantimPay initiate (or clean skip when credentials are absent).
- SantimPay webhook: valid signature, duplicate, amount mismatch, manual-deposit protection.
- `depositURL` preserved; `externalTransactionId` set; no double credit.
- `GET` list still accepts the deprecated `driverUniqueId` alias.

### Company

- `401` without auth; `403` for a non-member or a role that cannot pay.
- `400` for invalid UUID, invalid `ownerType`, amount below 5 ETB (SantimPay), invalid receipt URL.
- `409` for duplicate `externalTransactionId` (bank reference).
- Company manual deposit creates `requested`; admin approve credits the **company** balance, not a user balance.
- Company SantimPay webhook credits `ownerType='COMPANY'` and preserves `depositURL`.
- Company credit/audit columns reference real `Users` rows (`userBalanceCreatedBy` is the acting member, not the company id).
- Duplicate company webhook does not double-credit.
- Amount mismatch fails closed for a company too.
- Company subscription deducts from the company balance with `transactionType='Subscription'`.
- Driver and company balances are isolated: the same UUID spaces and owner types never cross.
- Company list never returns another company's deposits.
- Admin can list company deposits with `ownerType=COMPANY`.
- Migrations run twice with no changes.

---

## 14. Implementation Checklist

- [x] Confirm the eight assumptions in §2.6.
- [x] Update `Database/schema/14_finance.js` (`UserDeposit`, `UserBalance`).
- [x] Update `Database/schema/13_subscriptions.js` (`UserSubscription`, plan audience).
- [x] Add `ensureUnifiedPaymentOwnerColumns` and wire it into `runSchemaMigrations`.
- [x] Rename `driverUniqueId` → `userUniqueId` across `Services/UserDeposit`, controllers, validations, and tests.
- [x] Add `ownerType` support to `Services/UserBalance.service` and subscription services.
- [x] Update `read.service.js` to join the correct owner table by `ownerType`.
- [x] Add company routes under `/api/finance/company/:companyUniqueId`.
- [x] Enforce `CompanyMembership` role `owner`/`manager` and `approvalStatus='approved'`.
- [x] Keep `driverUniqueId` as a deprecated alias for one release.
- [x] Add company E2E coverage in `E2ETests/Finance/CompanyFinance.js`.
- [x] Run `npm run db:migrate` twice (second run was a no-op), full E2E on localhost, and lint on changed files.
  - Latest tally: **385 passed / 0 failed / 8 skipped** of 393 tests.
  - The single server `5xx` is the expected masked SantimPay `502` from invalid local merchant credentials.
- [ ] No commit, push, or deploy without explicit authorization.

---

## 15. Resolved Decisions

1. **Subscription scope:** one active subscription per company. Drivers keep the legacy queued/overlap behaviour. Company subscriptions start today; drivers keep chaining.
2. **Plan audience:** reuse `SubscriptionPlan` with `audience ENUM('DRIVER','COMPANY','BOTH')`.
3. **Manual approval:** always required for manual deposits.
4. **Company subscription trigger:** the company explicitly buys a plan; the price is automatically deducted from the prepaid balance when sufficient.
5. **Commission settlement:** `CompanyCommission` stays separate in phase 1; it does not auto-debit the company wallet yet.
6. **Owner-type derivation:** explicit `ownerType` column plus polymorphic `userUniqueId` (recommended and implemented).
7. **Owner-type naming:** `DRIVER`/`COMPANY`.
8. **Refunds/transfers:** `UserRefund` / `UserBalanceTransfer` remain user-centric in phase 1; they can adopt `ownerType` in a later phase.
