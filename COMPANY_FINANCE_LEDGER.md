# Company income & expense ledger

Internal company finance tracking. **Nothing in this ledger is added to the shipper-facing `JobRecite` or the EIMS invoice/sales-receipt payload.** The company–supporter split (configurable per company) is a company–supporter settlement concern only.

## Seed data (`Utils/ListOfSeedData.js`)

- `companyExpenseTypeList` (20 types) and `companyExpenseTypes` (stable UUIDs): driver salary, driver allowance, fuel/repair/depreciation for own vehicle, office rent, utilities, insurance, tires/spare parts, transport, penalties, load/unload, cleaning, auditor fee, board allowance/bank fees, staff allowances, printing, office repair/maintenance, tax, other.
- `companyIncomeTypeList` (7 types) and `companyIncomeTypes` (stable UUIDs): `TRANSPORT_OWN_VEHICLE` (company-owned vehicle, fixed 100%), `SUPPORTER_COMMISSION_COMPANY_ASSIGNED`, `SUPPORTER_COMMISSION_DIRECT` (supporter commission categories; the rate comes from `companyIncomeCommission`), Djibouti entrance fee, new supporter entrance fee, supporter agreement fee, other minor income.

Seeded idempotently by:
- `Database/schema/25_company_finance.js` (fresh databases via `Database/schema/index.js`),
- `ensureCompanyFinanceTables()` in `runSchemaMigrations()` (existing deployments),
- `installPreDefinedDataForUser()` (`npm run db:create` / `db:seed`).

## Tables (`Database/schema/25_company_finance.js`)

- `CompanyExpenseType`, `CompanyIncomeType`: seeded lookup tables.
- `CompanyExpense`: **`companyExpenseTypeUniqueId` is NOT NULL with FK to `CompanyExpenseType`** — every company expense must be linked to a type. Optional vehicle, driver, journey, reference, note.
- `CompanyIncome`: type NOT NULL, `sourceType` (`JOURNEY_SETTLEMENT` / `MANUAL`), gross amount, company income amount, supporter payout, snapshotted `commissionRatePercent`, `vehicleRelation`, `jobSource`, and `idempotencyKey` UNIQUE to prevent double-crediting. Settlement fields: `settlementStatus` (`ACCRUED`/`SETTLED`/`REVERSED`, default `ACCRUED`), optional `paymentUniqueId` FK to `JourneyPayments` (settlement link), `settledAt`, `settlementReference`. Journey-derived rows are created as `ACCRUED`; manual rows default to `SETTLED`. Settling/reversing updates the existing row (no duplicate income row).

## Income derivation (snapshotted at journey completion)

`completeJourney` creates no receipt row and records no income; it only leaves `Journey.journeyReceiptIssued = 0` so the company sees the job in the pending list. `recordJourneyCompanyIncome(journeyUniqueId, { at: issuedAt })` runs when the company issues a platform receipt (`generatePlatformReceipt`, same DB transaction), which also sets `Journey.journeyReceiptIssued = 1`. Voiding the receipt sets the flag back to 0 and reverses the accrued income. It resolves the journey's vehicle from `CompanyBidVehicleAssignment.vehicleUniqueId` or the driver's active `VehicleDriver` link, then:

| Condition | `vehicleRelation` | `jobSource` | Company share | Supporter share |
| --- | --- | --- | --- | --- |
| Active `VehicleOwnership.roleId = 8` (company) with `ownerUniqueId = companyUniqueId` | `OWN` | company-assigned or direct | 100% | 0% |
| Active `CompanyVehicle` fleet for this company, not company-owned | `SUPPORTER` | `COMPANY_ASSIGNED` (has `CompanyBidVehicleAssignment` for this company) | `R%` from the company's `COMPANY_ASSIGNED` rule (0% when no rule exists) | `100% - R%` |
| Active `CompanyVehicle` fleet for this company, not company-owned | `SUPPORTER` | `SUPPORTER_DIRECT` (no company assignment) | `R%` from the company's `SUPPORTER_DIRECT` rule (0% when no rule exists) | `100% - R%` |
| No fleet / ownership link to a company | — | — | no company income row | — |

Company rate `R` comes from `companyIncomeCommission` (`Database/schema/27_company_commission_rates.js`, no seed rows): the latest active rule for the company and `jobSource` where `effectiveFrom <= issuedAt` and `effectiveTo IS NULL OR effectiveTo > issuedAt` (receipt issue time). Each company's Owner/Manager manages its rules through `/api/company-finance/commissions`; a new rule closes the previous one. The resolved rate and amounts are snapshotted into `CompanyIncome`, so later edits never rewrite history. Voiding the receipt reverses the accrued income row.

Gross amount: `JourneyDecisions.shippingCostByDriver ?? ShipperRequest.shippingCost ?? Journey.fare`. Idempotency key: `journey:<journeyUniqueId>:company:<companyUniqueId>:income`. Fleet and ownership changes after completion never rewrite the snapshot.

Off-platform/manual jobs have no journey row, so company income for them is entered manually via `POST /api/company-finance/incomes`.

## API (`/api/company-finance`, authenticated)

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| GET | `/expense-types` | authenticated | List seeded expense types |
| GET | `/income-types` | authenticated | List seeded income types |
| POST | `/expenses` | company owner/manager or platform admin | Record an expense (expense type required) |
| GET | `/expenses` | active company member or platform admin | List expenses with date/type filter and pagination |
| POST | `/incomes` | company owner/manager or platform admin | Record manual income (income type required; optional `idempotencyKey`) |
| GET | `/incomes` | active company member or platform admin | List incomes with date/type/source filter and pagination |
| GET | `/commissions` | company owner/manager or platform admin | List the company's supporter commission rate rules |
| POST | `/commissions` | company owner/manager or platform admin | Add a rate rule (`jobSource`, `commissionRatePercent`, optional `effectiveFrom`); closes the prior rule |
| PATCH | `/commissions/:companyIncomeCommissionUniqueId` | company owner/manager or platform admin | Edit the rate, or deactivate it (`isActive: false` closes `effectiveTo`) |

`companyUniqueId` is optional for company members with a single active membership; platform admins must pass it. Joi validation (`Validations/CompanyFinanceLedger.schema.js`) enforces mandatory type linkage on both create endpoints.
