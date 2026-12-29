"use strict";

const { v4: uuidv4 } = require("uuid");
const { pool } = require("../../Middleware/Database.config");
const { transactionStorage } = require("../../Utils/TransactionContext");
const { executeInTransaction } = require("../../Utils/DatabaseTransaction");
const { currentDate, formatDateTime } = require("../../Utils/CurrentDate");
const { EAT_OFFSET_HOURS } = require("../../Utils/Timezone");
const AppError = require("../../Utils/AppError");
const logger = require("../../Utils/logger");
const {
  usersRoles,
  journeyStatusMap,
  companyRoles,
} = require("../../Utils/ListOfSeedData");
const { getPlatformTaxProfile } = require("./taxProfile.service");
const { resolveTaxRate } = require("./taxRate.service");
const { createUser } = require("../User.service");
const { createNewShipperRequest, createDriverRequest } = require("../../CRUD/Create/CreateData");
const { createJourneyDecision } = require("../JourneyDecisions.service");
const { createJourney } = require("../Journey");
const eimsConfig = require("../../Config/eims.config");

const db = () => transactionStorage.getStore() || pool;

// EIMS (e-invoice) is not configured yet. While EIMS_ENABLED is off, the
// company issues the receipt in the normal way: receiptStatus "issued",
// fiscalStatus "not_required". When EIMS is on, the receipt waits as
// "pending_fiscal" (fiscalStatus "not_configured") until the provider accepts it.
const isFiscalEnabled = () => Boolean(eimsConfig.enabled);
const issueStatusValue = () => (isFiscalEnabled() ? "pending_fiscal" : "issued");
const fiscalStatusValue = () => (isFiscalEnabled() ? "not_configured" : "not_required");
const issuedAtValue = (now) => (isFiscalEnabled() ? null : now);
const issuedByValue = (user) =>
  isFiscalEnabled() ? null : user?.userUniqueId || null;

const TIN_DOCUMENT_TYPE_NAME = "Tax Registration (TIN) Certificate";

function isAdmin(user) {
  const roleId = Number(user?.roleId);
  return (
    roleId === Number(usersRoles.adminRoleId) ||
    roleId === Number(usersRoles.supperAdminRoleId)
  );
}

function isCompanyAdmin(user) {
  return Number(user?.roleId) === Number(usersRoles.companyAdminRoleId);
}

function assertSystemAdmin(user) {
  if (!isAdmin(user)) {
    throw new AppError("Only system admin can do this action", AppError.FORBIDDEN);
  }
}

/**
 * System admin can access any company. Company admin can access only a company
 * where the user holds an active membership. All other roles are denied.
 */
async function assertCompanyAccessForUser(user, companyUniqueId) {
  if (!companyUniqueId) throw new AppError("Company not found", AppError.NOT_FOUND);
  if (isAdmin(user)) return companyUniqueId;
  if (!isCompanyAdmin(user)) {
    throw new AppError("Access denied for this company", AppError.FORBIDDEN);
  }
  const [rows] = await db().query(
    `SELECT companyUniqueId FROM CompanyMembership
      WHERE userUniqueId = ? AND companyUniqueId = ?
        AND membershipStatus = 'active' AND membershipDeletedAt IS NULL
      LIMIT 1`,
    [user?.userUniqueId, companyUniqueId],
  );
  if (!rows?.length) {
    throw new AppError("Access denied for this company", AppError.FORBIDDEN);
  }
  return companyUniqueId;
}

const MANAGER_COMPANY_ROLE_IDS = [
  companyRoles.ownerUniqueId,
  companyRoles.managerUniqueId,
  companyRoles.financeOfficerUniqueId,
  companyRoles.cashierUniqueId,
];

/** Platform admins, owners/managers, finance officers, and cashiers can issue receipts. */
async function assertCanIssueCompanyReceipt(user, companyUniqueId) {
  await assertCompanyAccessForUser(user, companyUniqueId);
  if (isAdmin(user)) return;
  const [rows] = await db().query(
    `SELECT companyRoleUniqueId FROM CompanyMembership
      WHERE userUniqueId = ? AND companyUniqueId = ?
        AND membershipStatus = 'active' AND membershipDeletedAt IS NULL`,
    [user?.userUniqueId, companyUniqueId],
  );
  const hasManagerRole = (rows || []).some((row) =>
    MANAGER_COMPANY_ROLE_IDS.includes(row.companyRoleUniqueId),
  );
  if (
    !rows?.length ||
    !hasManagerRole
  ) {
    throw new AppError("Access denied for this company", AppError.FORBIDDEN);
  }
}

async function resolveCompanyUniqueIdForUser(user, requestedCompanyUniqueId) {
  if (requestedCompanyUniqueId) {
    await assertCompanyAccessForUser(user, requestedCompanyUniqueId);
    return requestedCompanyUniqueId;
  }
  if (isAdmin(user)) {
    throw new AppError("companyUniqueId is required", AppError.BAD_REQUEST);
  }
  if (!isCompanyAdmin(user)) {
    throw new AppError("Access denied for this company", AppError.FORBIDDEN);
  }
  const [rows] = await db().query(
    `SELECT companyUniqueId FROM CompanyMembership
      WHERE userUniqueId = ? AND membershipStatus = 'active' AND membershipDeletedAt IS NULL`,
    [user?.userUniqueId],
  );
  const companyIds = [...new Set(rows.map((r) => r.companyUniqueId).filter(Boolean))];
  if (!companyIds.length) {
    throw new AppError("No active company membership", AppError.FORBIDDEN);
  }
  if (companyIds.length > 1) {
    throw new AppError(
      "companyUniqueId is required because you belong to more than one company",
      AppError.BAD_REQUEST,
    );
  }
  return companyIds[0];
}

async function getCompany(companyUniqueId) {
  const [rows] = await db().query(
    `SELECT companyUniqueId, companyName, companyRegistrationNumber,
            companyPhone, companyEmail, companyAddress
       FROM TransportCompany
      WHERE companyUniqueId = ? AND isDeleted = FALSE
      LIMIT 1`,
    [companyUniqueId],
  );
  return rows?.[0] || null;
}

async function getCompanyTinFromDocuments(companyUniqueId) {
  const [rows] = await db().query(
    `SELECT ad.attachedDocumentFileNumber AS tin
       FROM AttachedDocuments ad
       JOIN DocumentTypes dt ON dt.documentTypeId = ad.documentTypeId
      WHERE ad.ownerType = 'company' AND ad.ownerUniqueId = ?
        AND dt.documentTypeName = ?
        AND dt.isDocumentTypeDeleted = FALSE
        AND ad.attachedDocumentAcceptance = 'ACCEPTED'
      ORDER BY ad.attachedDocumentAcceptedRejectedAt DESC, ad.attachedDocumentId DESC
      LIMIT 1`,
    [companyUniqueId, TIN_DOCUMENT_TYPE_NAME],
  );
  return rows?.[0]?.tin || null;
}

async function resolveJourneyForReceipt(journeyUniqueId) {
  const [rows] = await db().query(
    `SELECT
        j.journeyUniqueId, j.journeyStatusId, j.journeyCompletedAt, j.journeyCreatedAt,
        jd.journeyDecisionUniqueId, jd.shippingCostByDriver,
        sr.shipperRequestUniqueId, sr.shippingCost, sr.targetCompanyUniqueId,
        sr.originPlace, sr.destinationPlace,
        sr.shippableItemName, sr.shippableItemQtyInQuintal,
        srb.batchUniqueId, srb.targetCompanyUniqueId AS batchTargetCompanyUniqueId,
        srb.shippableItemName AS batchItemName, srb.shippableItemQtyInQuintal AS batchItemQty,
        dr.userUniqueId AS driverUserUniqueId,
        COALESCE(NULLIF(u.fullName, ''), u.phoneNumber) AS driverName,
        driver_cm.companyUniqueId AS driverCompanyUniqueId,
        cbr.companyUniqueId AS assignmentCompanyUniqueId
      FROM Journey j
      JOIN JourneyDecisions jd ON jd.journeyDecisionUniqueId = j.journeyDecisionUniqueId
      JOIN DriverRequest dr ON dr.driverRequestId = jd.driverRequestId
      LEFT JOIN Users u ON u.userUniqueId = dr.userUniqueId
      JOIN ShipperRequest sr ON sr.shipperRequestId = jd.shipperRequestId
      LEFT JOIN ShipperRequestBatch srb ON srb.batchUniqueId = sr.shipperRequestBatchUniqueId
      LEFT JOIN (
        SELECT cm.userUniqueId, cm.companyUniqueId
          FROM CompanyMembership cm
          JOIN (
            SELECT userUniqueId, MIN(membershipId) AS firstId
              FROM CompanyMembership
             WHERE membershipStatus = 'active' AND membershipDeletedAt IS NULL
             GROUP BY userUniqueId
          ) first_m ON first_m.userUniqueId = cm.userUniqueId AND first_m.firstId = cm.membershipId
      ) driver_cm ON driver_cm.userUniqueId = dr.userUniqueId
      LEFT JOIN CompanyBidVehicleAssignment cbva
        ON cbva.journeyDecisionUniqueId = jd.journeyDecisionUniqueId
       AND cbva.shipperRequestUniqueId = sr.shipperRequestUniqueId
       AND cbva.driverUserUniqueId = dr.userUniqueId
       AND cbva.assignmentDeletedAt IS NULL
       AND cbva.assignmentStatus NOT IN
         ('rejected_by_driver', 'cancelled_by_company',
          'cancelled_by_shipper', 'cancelled_by_driver')
      LEFT JOIN CompanyBidRequest cbr
        ON cbr.companyBidRequestUniqueId = cbva.companyBidRequestUniqueId
      WHERE j.journeyUniqueId = ?
      LIMIT 1`,
    [journeyUniqueId],
  );
  return rows?.[0] || null;
}

function resolveCompanyUniqueId(journeyRow) {
  return (
    journeyRow?.targetCompanyUniqueId ||
    journeyRow?.batchTargetCompanyUniqueId ||
    journeyRow?.assignmentCompanyUniqueId ||
    journeyRow?.driverCompanyUniqueId ||
    null
  );
}

function computeAmounts({ amount, vatRate, vatMode }) {
  const amt = Number(amount);
  const rate = Number(vatRate || 0);
  if (!Number.isFinite(amt) || amt <= 0) {
    throw new AppError("Receipt amount must be greater than 0", AppError.BAD_REQUEST);
  }
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
    throw new AppError("VAT rate must be between 0 and 100", AppError.BAD_REQUEST);
  }
  if (!["inclusive", "exclusive"].includes(vatMode)) {
    throw new AppError("VAT mode must be inclusive or exclusive", AppError.BAD_REQUEST);
  }
  let netAmount;
  let vatAmount;
  let totalAmount;
  if (rate === 0) {
    netAmount = amt;
    vatAmount = 0;
    totalAmount = amt;
  } else if (vatMode === "inclusive") {
    totalAmount = amt;
    netAmount = +(totalAmount / (1 + rate / 100)).toFixed(2);
    vatAmount = +(totalAmount - netAmount).toFixed(2);
  } else {
    netAmount = amt;
    vatAmount = +(netAmount * (rate / 100)).toFixed(2);
    totalAmount = +(netAmount + vatAmount).toFixed(2);
  }
  return { netAmount, vatAmount, totalAmount };
}

function formatReceiptNumber(company, companyJobId) {
  const reg = company?.companyRegistrationNumber
    ? String(company.companyRegistrationNumber).replace(/[^A-Za-z0-9-]/g, "")
    : null;
  if (reg) return `JR-${reg}-${companyJobId}`;
  // receiptNumber is globally unique. A company without a registration
  // number needs its own prefix, otherwise JR-1 collides with other companies.
  const companyTag = company?.companyUniqueId
    ? String(company.companyUniqueId).replace(/[^A-Za-z0-9]/g, "").slice(0, 8)
    : null;
  return `JR-${companyTag || "X"}-${companyJobId}`;
}

async function assertReceiptNumberAvailable(
  conn,
  receiptNumber,
  ignoreJobReciteUniqueId,
  companyUniqueId,
) {
  // Receipt numbers are per company: each company starts its own book at 1.
  const [rows] = await conn.query(
    `SELECT jobReciteUniqueId FROM JobRecite
      WHERE companyUniqueId = ? AND receiptNumber = ? LIMIT 1`,
    [companyUniqueId, receiptNumber],
  );
  const owner = rows?.[0]?.jobReciteUniqueId;
  if (owner && owner !== ignoreJobReciteUniqueId) {
    throw new AppError(
      "This receipt number is already used by another receipt",
      AppError.CONFLICT,
    );
  }
}

const DUPLICATE_RECEIPT_VOID_REASON =
  "Duplicate receipt voided automatically during receipt generation";

/**
 * Void a legacy/duplicate JobRecite row and release the nullable unique keys
 * it holds so the canonical receipt can be issued. The row stays as an audit
 * record with receiptStatus = 'voided'.
 */
async function voidDuplicateReceipt(conn, row, user = null, reason = DUPLICATE_RECEIPT_VOID_REASON) {
  if (!row?.jobReciteUniqueId || row.receiptStatus === "voided") return;
  const now = currentDate();
  await conn.query(
    `UPDATE JobRecite
        SET receiptStatus = 'voided',
            voidedAt = ?,
            voidedByUserUniqueId = ?,
            voidReason = ?,
            receiptNumber = NULL,
            companyIncomeUniqueId = NULL,
            fiscalIdempotencyKey = NULL,
            idempotencyKey = NULL,
            updatedAt = ?,
            updatedBy = ?
      WHERE jobReciteUniqueId = ? AND receiptStatus <> 'voided'`,
    [
      now,
      user?.userUniqueId || null,
      String(reason).slice(0, 255),
      now,
      user?.userUniqueId || null,
      row.jobReciteUniqueId,
    ],
  );
  logger.warn("Voided duplicate JobRecite row", {
    jobReciteUniqueId: row.jobReciteUniqueId,
    jobUniqueId: row.jobUniqueId,
    companyUniqueId: row.companyUniqueId,
    receiptNumber: row.receiptNumber,
  });
}

/**
 * Legacy data can contain multiple JobRecite rows for the same journey /
 * fiscal idempotency key (created before completion stopped issuing receipts).
 * Pick one canonical row and void the duplicates (releasing their unique keys)
 * so issuing the receipt is idempotent instead of failing with ER_DUP_ENTRY.
 */
async function healJourneyReceiptDuplicates(
  conn,
  {
    companyUniqueId,
    journeyUniqueId,
    fiscalIdempotencyKey,
    receiptNumber = null,
    preferredJobReciteUniqueId,
    user = null,
  },
) {
  const [rows] = await conn.query(
    `SELECT * FROM JobRecite
      WHERE (companyUniqueId = ?
             AND jobType = 'TRANSPORT_JOURNEY'
             AND jobUniqueId = ?
             AND transactionType = 'JOB_COMPLETION')
         OR fiscalIdempotencyKey = ?
         OR (receiptNumber = ?
             AND (jobUniqueId = ? OR fiscalIdempotencyKey = ?))
      ORDER BY jobReciteId ASC`,
    [
      companyUniqueId,
      journeyUniqueId,
      fiscalIdempotencyKey,
      receiptNumber,
      journeyUniqueId,
      fiscalIdempotencyKey,
    ],
  );
  if (!rows?.length) return null;

  const canonical =
    rows.find(
      (r) =>
        r.jobReciteUniqueId === preferredJobReciteUniqueId &&
        r.receiptStatus !== "voided",
    ) ||
    rows.find((r) => r.receiptStatus === "issued") ||
    rows.find((r) => r.receiptStatus !== "voided") ||
    rows[0];

  for (const row of rows) {
    if (row.jobReciteUniqueId !== canonical.jobReciteUniqueId) {
      await voidDuplicateReceipt(conn, row, user);
    }
  }
  return canonical;
}

async function nextCompanyJobId(companyUniqueId, conn) {
  // Serialize per company without a sequence table.
  await conn.query(
    `SELECT companyUniqueId FROM TransportCompany WHERE companyUniqueId = ? FOR UPDATE`,
    [companyUniqueId],
  );
  const [rows] = await conn.query(
    `SELECT COALESCE(MAX(companyJobId), 0) + 1 AS nextId
       FROM JobRecite WHERE companyUniqueId = ?`,
    [companyUniqueId],
  );
  return Number(rows?.[0]?.nextId || 1);
}

function toMysqlDateTime(value) {
  if (!value) return null;
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) {
    return value;
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const eat = new Date(date.getTime() + EAT_OFFSET_HOURS * 60 * 60 * 1000);
  return formatDateTime(eat);
}

function buildCustomerSnapshot(company, tinFromDocs, manualTin) {
  const manual = manualTin ? String(manualTin).trim() : null;
  // The shipper TIN entered for the receipt wins over the company document TIN.
  const tin = manual || tinFromDocs || null;
  const tinSource = manual
    ? manual === "shipper_dont_have_tin"
      ? "SHIPPER_NO_TIN"
      : "MANUAL_INPUT"
    : tinFromDocs
      ? "COMPANY_DOCUMENT"
      : null;
  return {
    companyUniqueId: company.companyUniqueId,
    companyName: company.companyName,
    companyRegistrationNumber: company.companyRegistrationNumber,
    companyPhone: company.companyPhone,
    companyEmail: company.companyEmail,
    companyAddress: company.companyAddress,
    tin,
    tinSource,
  };
}

function buildIssuerSnapshot(tax, vatRate) {
  return {
    issuerName: tax.issuerName || null,
    issuerTin: tax.issuerTin || null,
    issuerVatRegistrationNumber: tax.issuerVatRegistrationNumber || null,
    issuerAddress: tax.issuerAddress || null,
    issuerPhone: tax.issuerPhone || null,
    vatRate: Number(vatRate ?? tax.vatRate ?? 0),
    vatMode: tax.vatMode || "exclusive",
  };
}

/**
 * The chosen VAT rate comes from the predefined TaxRate list. If the request
 * has no vatRate, keep the platform tax profile default.
 */
async function resolveReceiptVatRate(data, tax) {
  const requested = data?.vatRate;
  if (requested === undefined || requested === null || requested === "") {
    return Number(tax.vatRate ?? 0);
  }
  const taxRate = await resolveTaxRate(requested);
  return Number(taxRate.rate);
}

function buildPlatformServiceSnapshot(journey, amount) {
  const quantity = journey.shippableItemQtyInQuintal ?? journey.batchItemQty ?? null;
  return {
    jobType: "TRANSPORT_JOURNEY",
    jobSource: "PLATFORM_JOURNEY",
    journeyUniqueId: journey.journeyUniqueId,
    journeyDecisionUniqueId: journey.journeyDecisionUniqueId,
    shipperRequestUniqueId: journey.shipperRequestUniqueId,
    batchUniqueId: journey.batchUniqueId,
    // ShipperRequest is the single source of truth for pickup/destination.
    originPlace: journey.originPlace || null,
    destinationPlace: journey.destinationPlace || null,
    itemType: journey.shippableItemName || journey.batchItemName || null,
    quantity: quantity === null ? null : Number(quantity),
    unit: quantity === null ? null : "quintal",
    driverUserUniqueId: journey.driverUserUniqueId,
    driverName: journey.driverName,
    agreedAmount: Number(amount),
    amountSource: "shippingCostByDriver ?? shippingCost",
  };
}

async function getReceiptByUniqueId(jobReciteUniqueId) {
  const [rows] = await db().query(
    `SELECT * FROM JobRecite WHERE jobReciteUniqueId = ? LIMIT 1`,
    [jobReciteUniqueId],
  );
  return rows?.[0] || null;
}

async function getReceiptByJob(jobType, jobUniqueId) {
  const [rows] = await db().query(
    `SELECT * FROM JobRecite WHERE jobType = ? AND jobUniqueId = ? AND transactionType = 'JOB_COMPLETION' LIMIT 1`,
    [jobType, jobUniqueId],
  );
  return rows?.[0] || null;
}

async function getReceiptByIncome(companyIncomeUniqueId) {
  const [rows] = await db().query(
    `SELECT * FROM JobRecite
      WHERE companyIncomeUniqueId = ? AND transactionType = 'JOB_COMPLETION'
      LIMIT 1`,
    [companyIncomeUniqueId],
  );
  return rows?.[0] || null;
}

async function getIncomeForReceipt(companyIncomeUniqueId) {
  const [rows] = await db().query(
    `SELECT i.*, t.incomeTypeKey, t.incomeTypeName
       FROM CompanyIncome i
       JOIN CompanyIncomeType t
         ON t.companyIncomeTypeUniqueId = i.companyIncomeTypeUniqueId
      WHERE i.companyIncomeUniqueId = ? AND i.deletedAt IS NULL
      LIMIT 1`,
    [companyIncomeUniqueId],
  );
  return rows?.[0] || null;
}

async function linkReceiptToIncome(conn, jobReciteUniqueId, incomeResult) {
  const companyIncomeUniqueId = incomeResult?.data?.companyIncomeUniqueId;
  if (!jobReciteUniqueId || !companyIncomeUniqueId) return;
  // Self-heal legacy rows that already hold this journey's income link (the
  // companyIncomeUniqueId unique key would otherwise fail with ER_DUP_ENTRY).
  const [ownerRows] = await conn.query(
    `SELECT * FROM JobRecite WHERE companyIncomeUniqueId = ? LIMIT 1`,
    [companyIncomeUniqueId],
  );
  const owner = ownerRows?.[0];
  if (owner && owner.jobReciteUniqueId !== jobReciteUniqueId) {
    await voidDuplicateReceipt(conn, owner, null);
  }
  await conn.query(
    `UPDATE JobRecite
        SET companyIncomeUniqueId = ?
      WHERE jobReciteUniqueId = ?`,
    [companyIncomeUniqueId, jobReciteUniqueId],
  );
}

function buildIncomeCustomerSnapshot(company, income, tinFromDocs, manualTin, customerName) {
  const manual = manualTin ? String(manualTin).trim() : null;
  const tin = manual || tinFromDocs || null;
  const tinSource = manual
    ? "MANUAL_INPUT"
    : tinFromDocs
      ? "COMPANY_DOCUMENT"
      : null;
  const name = customerName ? String(customerName).trim() : null;
  return {
    companyUniqueId: company.companyUniqueId,
    companyName: name || "Customer",
    customerName: name,
    companyRegistrationNumber: company.companyRegistrationNumber,
    companyPhone: company.companyPhone,
    companyEmail: company.companyEmail,
    companyAddress: company.companyAddress,
    tin,
    tinSource,
  };
}

function buildIncomeServiceSnapshot(income) {
  return {
    jobType: "OTHER",
    jobSource: "MANUAL_INCOME",
    companyIncomeUniqueId: income.companyIncomeUniqueId,
    incomeTypeKey: income.incomeTypeKey || null,
    incomeTypeName: income.incomeTypeName || null,
    serviceDescription:
      income.note ||
      income.reference ||
      income.incomeTypeName ||
      income.incomeTypeKey ||
      "Income service",
    incomeDate: income.incomeDate || null,
    reference: income.reference || null,
    commissionRatePercent:
      income.commissionRatePercent === null || income.commissionRatePercent === undefined
        ? null
        : Number(income.commissionRatePercent),
    originPlace: null,
    destinationPlace: null,
    quantity: null,
    unit: null,
    agreedAmount: Number(income.grossAmount || 0),
  };
}

function toReceiptResponse(row) {
  if (!row) return row;
  let customerSnapshot = row.customerSnapshot;
  let serviceSnapshot = row.serviceSnapshot;
  let issuerSnapshot = row.issuerSnapshot;
  try {
    customerSnapshot =
      typeof customerSnapshot === "string" ? JSON.parse(customerSnapshot) : customerSnapshot;
  } catch {}
  try {
    serviceSnapshot =
      typeof serviceSnapshot === "string" ? JSON.parse(serviceSnapshot) : serviceSnapshot;
  } catch {}
  try {
    issuerSnapshot =
      typeof issuerSnapshot === "string" ? JSON.parse(issuerSnapshot) : issuerSnapshot;
  } catch {}
  return { ...row, customerSnapshot, serviceSnapshot, issuerSnapshot };
}

async function buildPlatformIssueData({ journey, company, amount, tax, customerTin, tinFromDocs, vatRate }) {
  const rate = vatRate ?? Number(tax.vatRate ?? 0);
  const amounts = computeAmounts({
    amount,
    vatRate: rate,
    vatMode: tax.vatMode || "exclusive",
  });
  return {
    amounts,
    vatRate: rate,
    vatMode: tax.vatMode || "exclusive",
    currency: tax.defaultCurrency || "ETB",
    customerSnapshot: JSON.stringify(buildCustomerSnapshot(company, tinFromDocs, customerTin)),
    serviceSnapshot: JSON.stringify(buildPlatformServiceSnapshot(journey, amount)),
    issuerSnapshot: JSON.stringify(buildIssuerSnapshot(tax, rate)),
  };
}

/**
 * Accrue company income when a platform journey receipt is issued. The
 * commission rate is resolved at `issuedAt` (issue time), and the existing
 * idempotency key keeps this safe if the journey already has an income row.
 */
/**
 * Set the Journey pending-receipt flag in the caller's transaction. Called
 * with 1 when a platform receipt is issued and 0 when it is voided.
 */
async function markJourneyReceiptIssued(conn, journeyUniqueId, issued) {
  if (!journeyUniqueId) return;
  await conn.query(
    `UPDATE Journey SET journeyReceiptIssued = ? WHERE journeyUniqueId = ?`,
    [issued ? 1 : 0, journeyUniqueId],
  );
}

/**
 * One job, one receipt. An off-platform receipt creates its own completed
 * journey, but stores the ShipperRequest id in `jobUniqueId`. Match that
 * receipt through the journey income link and the service snapshot so the
 * platform path cannot issue the same job a second time.
 */
async function assertJourneyHasNoOtherReceipt(
  conn,
  journeyUniqueId,
  currentReceiptUniqueId,
) {
  if (!journeyUniqueId) return;
  const [incomeRows] = await conn.query(
    `SELECT companyIncomeUniqueId
       FROM CompanyIncome
      WHERE journeyUniqueId = ? AND deletedAt IS NULL
      ORDER BY companyIncomeId DESC LIMIT 1`,
    [journeyUniqueId],
  );
  const companyIncomeUniqueId =
    incomeRows?.[0]?.companyIncomeUniqueId || null;
  const [rows] = await conn.query(
    `SELECT jobReciteUniqueId, receiptNumber, jobSource
       FROM JobRecite
      WHERE jobType = 'TRANSPORT_JOURNEY'
        AND transactionType = 'JOB_COMPLETION'
        AND receiptStatus <> 'voided'
        AND jobReciteUniqueId <> ?
        AND (
          (? IS NOT NULL AND companyIncomeUniqueId = ?)
          OR JSON_UNQUOTE(JSON_EXTRACT(serviceSnapshot, '$.journeyUniqueId')) = ?
        )
      LIMIT 1`,
    [
      currentReceiptUniqueId || "",
      companyIncomeUniqueId,
      companyIncomeUniqueId,
      journeyUniqueId,
    ],
  );
  const other = rows?.[0];
  if (other) {
    throw new AppError(
      `This job already has receipt ${other.receiptNumber || other.jobReciteUniqueId}. Void it before you issue a new receipt.`,
      AppError.CONFLICT,
    );
  }
}

async function resolveReceiptAccountUniqueId(companyUniqueId, requested) {
  const requestedId = String(requested || "").trim();
  if (!requestedId) return null;
  const [rows] = await db().query(
    `SELECT accountUniqueId FROM CompanyFinanceAccount
      WHERE accountUniqueId = ? AND companyUniqueId = ? AND isActive = 1 LIMIT 1`,
    [requestedId, companyUniqueId],
  );
  if (!rows?.length) {
    throw new AppError("Finance account not found", AppError.BAD_REQUEST);
  }
  return requestedId;
}

async function recordJourneyIncomeOnIssue(
  journeyUniqueId,
  user,
  issuedAt,
  commissionRatePercent,
  accountUniqueId,
) {
  const {
    recordJourneyCompanyIncome,
  } = require("../CompanyFinance/companyFinance.service");
  return recordJourneyCompanyIncome(journeyUniqueId, {
    actorUserUniqueId: user?.userUniqueId || null,
    at: issuedAt || currentDate(),
    commissionRatePercent,
    accountUniqueId: accountUniqueId || undefined,
  });
}

async function generatePlatformReceipt(data, user, conn) {
  const journey = await resolveJourneyForReceipt(data.journeyUniqueId);
  if (!journey) throw new AppError("Journey not found", AppError.NOT_FOUND);
  if (Number(journey.journeyStatusId) !== Number(journeyStatusMap.journeyCompleted)) {
    throw new AppError(
      "Receipt can be generated only for completed journeys",
      AppError.BAD_REQUEST,
    );
  }

  const fiscalIdempotencyKey = `job:${journey.journeyUniqueId}:JOB_COMPLETION`;
  // The company keeps the number from its manual receipt book, so the number
  // comes from the user instead of being generated.
  const receiptNumber = String(data.receiptNumber || "").trim();
  const initialExisting = await getReceiptByJob("TRANSPORT_JOURNEY", journey.journeyUniqueId);
  const companyUniqueId = initialExisting?.companyUniqueId || resolveCompanyUniqueId(journey);
  if (!companyUniqueId) {
    throw new AppError(
      "Company could not be resolved for this journey",
      AppError.BAD_REQUEST,
    );
  }
  await assertCanIssueCompanyReceipt(user, companyUniqueId);

  // Self-heal legacy duplicate receipt rows for this journey before issuing.
  const existing = await healJourneyReceiptDuplicates(conn, {
    companyUniqueId,
    journeyUniqueId: journey.journeyUniqueId,
    fiscalIdempotencyKey,
    receiptNumber,
    preferredJobReciteUniqueId: initialExisting?.jobReciteUniqueId,
    user,
  });
  // An off-platform receipt already covers this job when its journey shows up
  // here. Refuse the second receipt even if the journey flag is still 0.
  await assertJourneyHasNoOtherReceipt(
    conn,
    journey.journeyUniqueId,
    existing?.jobReciteUniqueId || initialExisting?.jobReciteUniqueId || null,
  );
  // An issued row stays as it is. Any other status (`awaiting_company`,
  // `pending_fiscal`, `fiscal_failed`, `draft`) can be issued now. A voided
  // row can be issued again because the void set the journey flag back to 0
  // (no receipt).
  if (
    existing &&
    !["awaiting_company", "pending_fiscal", "fiscal_failed", "draft", "voided"].includes(
      existing.receiptStatus,
    )
  ) {
    return { message: "Receipt already exists", data: toReceiptResponse(existing) };
  }

  const company = await getCompany(companyUniqueId);
  if (!company) throw new AppError("Company not found", AppError.NOT_FOUND);
  const selectedAccountUniqueId = await resolveReceiptAccountUniqueId(
    companyUniqueId,
    data.accountUniqueId,
  );

  const [numberOwnerRows] = await conn.query(
    `SELECT * FROM JobRecite
      WHERE companyUniqueId = ? AND receiptNumber = ? LIMIT 1`,
    [companyUniqueId, receiptNumber],
  );
  const numberOwner = numberOwnerRows?.[0];
  if (numberOwner && numberOwner.jobReciteUniqueId !== existing?.jobReciteUniqueId) {
    // Only a legacy duplicate of this same journey can be voided to reclaim
    // its number; a number used by another job stays a real conflict.
    const sameJourneyDuplicate =
      numberOwner.jobUniqueId === journey.journeyUniqueId ||
      numberOwner.fiscalIdempotencyKey === fiscalIdempotencyKey;
    if (!sameJourneyDuplicate) {
      throw new AppError(
        "This receipt number is already used by another receipt",
        AppError.CONFLICT,
      );
    }
    await voidDuplicateReceipt(conn, numberOwner, user);
  }

  const amount = journey.shippingCostByDriver ?? journey.shippingCost;
  if (amount === null || amount === undefined || Number(amount) <= 0) {
    throw new AppError("Journey amount is missing or invalid", AppError.BAD_REQUEST);
  }

  const tax = await getPlatformTaxProfile();
  const vatRate = await resolveReceiptVatRate(data, tax);
  const tinFromDocs = await getCompanyTinFromDocuments(companyUniqueId);
  const issue = await buildPlatformIssueData({
    journey,
    company,
    amount,
    tax,
    customerTin: data.customerTin,
    tinFromDocs,
    vatRate,
  });
  const now = currentDate();
  const jobCompletedAt =
    toMysqlDateTime(journey.journeyCompletedAt) ||
    toMysqlDateTime(journey.journeyCreatedAt) ||
    now;

  if (existing) {
    const issueExistingReceipt = async () => {
      const [result] = await conn.query(
        `UPDATE JobRecite
            SET receiptNumber = ?,
                receiptSource = 'MANUAL_GENERATE',
                generatedByUserUniqueId = ?,
                vatRate = ?, vatMode = ?, netAmount = ?, vatAmount = ?, totalAmount = ?, currency = ?,
                customerSnapshot = ?, serviceSnapshot = ?, issuerSnapshot = ?,
                fiscalIdempotencyKey = ?, fiscalStatus = ?,
                jobCompletedAt = ?,
                receiptStatus = ?, issuedAt = ?, issuedByUserUniqueId = ?,
                voidedAt = NULL, voidedByUserUniqueId = NULL, voidReason = NULL,
                updatedAt = ?, updatedBy = ?
          WHERE jobReciteUniqueId = ? AND receiptStatus <> 'issued'`,
        [
          receiptNumber,
          user?.userUniqueId || null,
          issue.vatRate,
          issue.vatMode,
          issue.amounts.netAmount,
          issue.amounts.vatAmount,
          issue.amounts.totalAmount,
          issue.currency,
          issue.customerSnapshot,
          issue.serviceSnapshot,
          issue.issuerSnapshot,
          fiscalIdempotencyKey,
          fiscalStatusValue(),
          jobCompletedAt,
          issueStatusValue(),
          issuedAtValue(now),
          issuedByValue(user),
          now,
          user?.userUniqueId || null,
          existing.jobReciteUniqueId,
        ],
      );
      const finalRow = await getReceiptByUniqueId(existing.jobReciteUniqueId);
      if (result?.affectedRows === 0) {
        return { message: "Receipt already exists", data: toReceiptResponse(finalRow) };
      }
      await markJourneyReceiptIssued(conn, journey.journeyUniqueId, true);
      const incomeResult = await recordJourneyIncomeOnIssue(
        journey.journeyUniqueId,
        user,
        now,
        data.commissionRatePercent,
        selectedAccountUniqueId,
      );
      await linkReceiptToIncome(
        conn,
        existing.jobReciteUniqueId,
        incomeResult,
      );
      const linkedRow = await getReceiptByUniqueId(existing.jobReciteUniqueId);
      return { message: "Receipt generated", data: toReceiptResponse(linkedRow || finalRow) };
    };

    try {
      return await issueExistingReceipt();
    } catch (error) {
      if (error?.code !== "ER_DUP_ENTRY") throw error;
      logger.warn("Receipt issue hit duplicate key; self-healing and retrying", {
        journeyUniqueId: journey.journeyUniqueId,
        companyUniqueId,
        sqlMessage: error.sqlMessage,
      });
      // A concurrent/legacy row may have taken the fiscal key or the income
      // link between our checks and the UPDATE; void duplicates and retry once.
      await healJourneyReceiptDuplicates(conn, {
        companyUniqueId,
        journeyUniqueId: journey.journeyUniqueId,
        fiscalIdempotencyKey,
        receiptNumber,
        preferredJobReciteUniqueId: existing.jobReciteUniqueId,
        user,
      });
      if (String(error.sqlMessage || "").includes("uk_job_recite_number")) {
        throw new AppError(
          "This receipt number is already used by another receipt",
          AppError.CONFLICT,
        );
      }
      return await issueExistingReceipt();
    }
  }

  const companyJobId = await nextCompanyJobId(companyUniqueId, conn);
  const receiptUniqueId = uuidv4();

  const row = {
    jobReciteUniqueId: receiptUniqueId,
    receiptNumber,
    companyUniqueId,
    companyJobId,
    jobType: "TRANSPORT_JOURNEY",
    jobSource: "PLATFORM_JOURNEY",
    jobUniqueId: journey.journeyUniqueId,
    externalJobReference: null,
    idempotencyKey: null,
    transactionType: "JOB_COMPLETION",
    receiptStatus: issueStatusValue(),
    receiptSource: "MANUAL_GENERATE",
    generatedByUserUniqueId: user?.userUniqueId || null,
    vatRate: issue.vatRate,
    vatMode: issue.vatMode,
    netAmount: issue.amounts.netAmount,
    vatAmount: issue.amounts.vatAmount,
    totalAmount: issue.amounts.totalAmount,
    currency: issue.currency,
    paymentStatus: "unpaid",
    customerSnapshot: issue.customerSnapshot,
    serviceSnapshot: issue.serviceSnapshot,
    issuerSnapshot: issue.issuerSnapshot,
    fiscalProvider: null,
    fiscalEnvironment: null,
    fiscalIdempotencyKey,
    fiscalRequestPayload: null,
    fiscalResponsePayload: null,
    fiscalReceiptId: null,
    fiscalReceiptNumber: null,
    fiscalVerificationCode: null,
    fiscalQrData: null,
    fiscalStatus: fiscalStatusValue(),
    fiscalSubmittedAt: null,
    fiscalAcknowledgedAt: null,
    fiscalLastErrorCode: null,
    fiscalLastErrorMessage: null,
    fiscalRetryCount: 0,
    jobCompletedAt,
    issuedAt: issuedAtValue(now),
    issuedByUserUniqueId: issuedByValue(user),
    createdAt: now,
    createdBy: user?.userUniqueId || null,
  };

  try {
    await conn.query(`INSERT INTO JobRecite SET ?`, [row]);
  } catch (error) {
    if (error?.code === "ER_DUP_ENTRY") {
      logger.warn("Receipt insert hit duplicate key; self-healing", {
        journeyUniqueId: journey.journeyUniqueId,
        companyUniqueId,
        sqlMessage: error.sqlMessage,
      });
      const healed = await healJourneyReceiptDuplicates(conn, {
        companyUniqueId,
        journeyUniqueId: journey.journeyUniqueId,
        fiscalIdempotencyKey,
        receiptNumber,
        user,
      });
      if (healed) {
        await assertCompanyAccessForUser(user, healed.companyUniqueId);
        return {
          message: "Receipt already exists",
          data: toReceiptResponse(healed),
        };
      }
      if (String(error.sqlMessage || "").includes("uk_job_recite_number")) {
        throw new AppError(
          "This receipt number is already used by another receipt",
          AppError.CONFLICT,
        );
      }
      // A duplicate row may have held the fiscal key; healing released it, so
      // retry once before surfacing the conflict.
      await conn.query(`INSERT INTO JobRecite SET ?`, [row]);
    } else {
      throw error;
    }
  }

  await markJourneyReceiptIssued(conn, journey.journeyUniqueId, true);
  const incomeResult = await recordJourneyIncomeOnIssue(
    journey.journeyUniqueId,
    user,
    now,
    data.commissionRatePercent,
    selectedAccountUniqueId,
  );
  await linkReceiptToIncome(conn, receiptUniqueId, incomeResult);
  const saved = await getReceiptByUniqueId(receiptUniqueId);
  return { message: "Receipt generated", data: toReceiptResponse(saved) };
}

async function getActiveCompanyDriverByPhone(companyUniqueId, phoneNumber) {
  const [rows] = await db().query(
    `SELECT u.userUniqueId, u.fullName, u.phoneNumber
       FROM Users u
       JOIN CompanyMembership cm ON cm.userUniqueId = u.userUniqueId
       JOIN CompanyRoles cr ON cr.companyRoleUniqueId = cm.companyRoleUniqueId
      WHERE u.phoneNumber = ?
        AND u.isDeleted = 0
        AND cm.companyUniqueId = ?
        AND cm.membershipStatus = 'active'
        AND cm.membershipDeletedAt IS NULL
        AND (cm.membershipEndDate IS NULL OR cm.membershipEndDate >= NOW())
        AND cr.companyRoleName = 'driver'
        AND cr.companyRoleDeletedAt IS NULL
      LIMIT 1`,
    [phoneNumber, companyUniqueId],
  );
  return rows?.[0] || null;
}

async function getActiveCompanyVehicleByPlate(companyUniqueId, licensePlate) {
  const [rows] = await db().query(
    `SELECT v.vehicleUniqueId, v.licensePlate, cv.companyVehicleUniqueId
       FROM Vehicle v
       JOIN CompanyVehicle cv ON cv.vehicleUniqueId = v.vehicleUniqueId
      WHERE v.licensePlate = ?
        AND v.vehicleDeletedAt IS NULL
        AND cv.companyUniqueId = ?
        AND cv.approvalStatus = 'approved'
        AND cv.fleetAvailabilityStatus = 'active'
        AND cv.companyVehicleDeletedAt IS NULL
        AND (cv.assignmentEndDate IS NULL OR cv.assignmentEndDate >= NOW())
      LIMIT 1`,
    [licensePlate, companyUniqueId],
  );
  return rows?.[0] || null;
}

async function getActiveCompanyVehiclePlateByDriverPhone(companyUniqueId, phoneNumber) {
  const phone = String(phoneNumber || "").trim();
  const digits = phone.replace(/\D/g, "");
  if (!phone || digits.length < 5) return null;
  const [rows] = await db().query(
    `SELECT v.licensePlate
       FROM Users u
       JOIN CompanyMembership cm ON cm.userUniqueId = u.userUniqueId
       JOIN CompanyRoles cr ON cr.companyRoleUniqueId = cm.companyRoleUniqueId
       JOIN VehicleDriver vd
         ON vd.driverUserUniqueId = u.userUniqueId
        AND vd.driverLinkStatus = 'active'
        AND vd.vehicleDriverDeletedAt IS NULL
        AND (vd.assignmentEndDate IS NULL OR vd.assignmentEndDate >= NOW())
       JOIN Vehicle v ON v.vehicleUniqueId = vd.vehicleUniqueId
       JOIN CompanyVehicle cv
         ON cv.vehicleUniqueId = v.vehicleUniqueId
        AND cv.companyUniqueId = ?
        AND cv.approvalStatus = 'approved'
        AND cv.fleetAvailabilityStatus = 'active'
        AND cv.companyVehicleDeletedAt IS NULL
        AND (cv.assignmentEndDate IS NULL OR cv.assignmentEndDate >= NOW())
      WHERE u.phoneNumber LIKE ?
        AND u.isDeleted = 0
        AND cm.companyUniqueId = ?
        AND cm.membershipStatus = 'active'
        AND cm.membershipDeletedAt IS NULL
        AND (cm.membershipEndDate IS NULL OR cm.membershipEndDate >= NOW())
        AND cr.companyRoleName = 'driver'
        AND cr.companyRoleDeletedAt IS NULL
        AND v.vehicleDeletedAt IS NULL
      LIMIT 1`,
    [companyUniqueId, `%${digits}%`, companyUniqueId],
  );
  return rows?.[0]?.licensePlate || null;
}

async function resolveOrCreateShipperForOffPlatform(data) {
  const shipperPhoneNumber = String(data.shipperPhoneNumber || "").trim();
  if (!shipperPhoneNumber) {
    throw new AppError("shipperPhoneNumber is required", AppError.BAD_REQUEST);
  }
  // Use createUser service: creates shipper if missing, resolves if existing.
  // "street" avoids OTP-delivery semantics for existing users (internal flow).
  const result = await createUser({
    phoneNumber: shipperPhoneNumber,
    fullName: data.shipperFullName || null,
    roleId: usersRoles.shipperRoleId,
    statusId: 1,
    email: data.shipperEmail || null,
    requestedFrom: "street",
    userRoleStatusDescription: "Off-platform shipper (receipt)",
  });

  if (result?.message === "error") {
    throw new AppError(
      result?.error || "Failed to resolve shipper for off-platform job",
      AppError.BAD_REQUEST,
    );
  }
  const shipperUserUniqueId =
    result?.data?.userUniqueId || result?.user?.userUniqueId || null;
  if (!shipperUserUniqueId) {
    throw new AppError(
      "Failed to resolve shipper user for off-platform job",
      AppError.INTERNAL_SERVER_ERROR,
    );
  }
  return { shipperUserUniqueId, shipper: result.data || null };
}

/**
 * Off-platform jobs use ShipperRequest as the single source of truth for
 * pickup/destination. The completed records are created via existing services
 * (shipper user + shipper request + driver request + journey decision + journey)
 * with journeyStatusId=9 so they do not enter active matching/queue flows.
 */
async function createOffPlatformJourneyRecords({
  data,
  companyUniqueId,
  user,
  driver,
  jobCompletedAt,
}) {
  const actorUserUniqueId = user?.userUniqueId || null;
  if (!actorUserUniqueId) {
    throw new AppError("Authenticated user required for off-platform job", AppError.UNAUTHORIZED);
  }

  const [[vehicleType]] = await db().query(
    `SELECT vehicleTypeUniqueId FROM VehicleTypes ORDER BY vehicleTypeId LIMIT 1`,
  );
  if (!vehicleType) {
    throw new AppError("No vehicle type available for off-platform job", AppError.BAD_REQUEST);
  }

  const roleId =
    Number(user?.roleId) ||
    (isAdmin(user) ? Number(usersRoles.adminRoleId) : Number(usersRoles.companyAdminRoleId));
  const statusId = Number(journeyStatusMap.journeyCompleted); // 9
  const originPlace = String(data.originPlace).trim();
  const destinationPlace = data.destinationPlace ? String(data.destinationPlace).trim() : "";
  const originLatitude = Number(data.originLatitude ?? 0);
  const originLongitude = Number(data.originLongitude ?? 0);
  const destinationLatitude = Number(data.destinationLatitude ?? 0);
  const destinationLongitude = Number(data.destinationLongitude ?? 0);
  const shippingCost = Number(data.amount);

  const { shipperUserUniqueId } = await resolveOrCreateShipperForOffPlatform(data);

  const shipperRequestBatchUniqueId = uuidv4();
  const shipperRequestBody = {
    shipperRequestBatchUniqueId,
    userUniqueId: shipperUserUniqueId,
    shipperRequestCreatedBy: actorUserUniqueId,
    shipperRequestCreatedByRoleId: roleId,
    numberOfVehicles: 1,
    requestMode: "company_target",
    targetCompanyUniqueId: companyUniqueId,
    vehicle: { vehicleTypeUniqueId: vehicleType.vehicleTypeUniqueId },
    originLocation: {
      latitude: originLatitude,
      longitude: originLongitude,
      description: originPlace,
    },
    destination: {
      latitude: destinationLatitude,
      longitude: destinationLongitude,
      description: destinationPlace,
    },
    shippingDate: jobCompletedAt,
    deliveryDate: jobCompletedAt,
    shippingCost,
    shippableItemName: data.serviceDescription || "Transport service",
    shippableItemQtyInQuintal: null,
    isPodRequired: false,
    isBiddingApproved: false,
  };

  // Batch header first (createNewShipperRequest does not upsert it). Inserted
  // directly to avoid company-target batch notifications for completed off-platform jobs.
  await db().query(
    `INSERT INTO ShipperRequestBatch
      (batchUniqueId, shipperUserUniqueId, vehicleTypeUniqueId, totalVehicles,
       requestMode, targetCompanyUniqueId,
       originLatitude, originLongitude, originPlace,
       destinationLatitude, destinationLongitude, destinationPlace,
       shippableItemName, shippingCost, deliveryDate, isPodRequired,
       batchCreatedBy, batchCreatedByRoleId, journeyStatusId, batchCreatedAt)
     VALUES (?, ?, ?, 1, 'company_target', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, FALSE, ?, ?, ?, ?)`,
    [
      shipperRequestBatchUniqueId,
      shipperUserUniqueId,
      vehicleType.vehicleTypeUniqueId,
      companyUniqueId,
      originLatitude,
      originLongitude,
      originPlace,
      destinationLatitude,
      destinationLongitude,
      destinationPlace,
      data.serviceDescription || "Transport service",
      shippingCost,
      jobCompletedAt,
      actorUserUniqueId,
      roleId,
      statusId,
      currentDate(),
    ],
  );

  // 1) ShipperRequest via existing service.
  const shipperRequestResult = await createNewShipperRequest(
    shipperRequestBody,
    shipperUserUniqueId,
    statusId,
  );
  const shipperRequest = shipperRequestResult?.data?.[0];
  if (!shipperRequest?.shipperRequestId || !shipperRequest?.shipperRequestUniqueId) {
    throw new AppError("Failed to create off-platform ShipperRequest", AppError.INTERNAL_SERVER_ERROR);
  }

  // 2) DriverRequest (completed, so it does not count as active).
  const driverRequestResult = await createDriverRequest(
    {
      currentLocation: {
        latitude: originLatitude,
        longitude: originLongitude,
        description: originPlace,
      },
    },
    driver.userUniqueId,
    statusId,
  );
  const driverRequest = driverRequestResult?.data?.[0];
  if (!driverRequest?.driverRequestId) {
    throw new AppError("Failed to create off-platform DriverRequest", AppError.INTERNAL_SERVER_ERROR);
  }

  // 3) JourneyDecision.
  const decisionResult = await createJourneyDecision(
    {
      shipperRequestId: shipperRequest.shipperRequestId,
      driverRequestId: driverRequest.driverRequestId,
      journeyStatusId: statusId,
      decisionTime: jobCompletedAt,
      decisionBy: "company",
      shippingDateByDriver: jobCompletedAt,
      deliveryDateByDriver: jobCompletedAt,
      shippingCostByDriver: shippingCost,
      journeyDecisionCreatedBy: actorUserUniqueId,
    },
  );
  const decision = decisionResult?.data?.[0];
  if (!decision?.journeyDecisionUniqueId) {
    throw new AppError("Failed to create off-platform JourneyDecision", AppError.INTERNAL_SERVER_ERROR);
  }

  // 4) Journey (completed).
  const journeyResult = await createJourney({
    journeyDecisionUniqueId: decision.journeyDecisionUniqueId,
    journeyStartedAt: jobCompletedAt,
    journeyCompletedAt: jobCompletedAt,
    fare: shippingCost,
    journeyStatusId: statusId,
    journeyCreatedBy: actorUserUniqueId,
    journeyStartingLat: originLatitude,
    journeyStartingLng: originLongitude,
    journeyCompletingLat: destinationLatitude,
    journeyCompletingLng: destinationLongitude,
  });
  const journey = journeyResult?.data?.[0];

  return {
    shipperRequestUniqueId: shipperRequest.shipperRequestUniqueId,
    shipperRequestBatchUniqueId,
    journeyStatusId: statusId,
    originPlace,
    destinationPlace,
    shipperUserUniqueId,
    driverRequestUniqueId: driverRequest.driverRequestUniqueId || null,
    journeyDecisionUniqueId: decision.journeyDecisionUniqueId,
    journeyUniqueId: journey?.journeyUniqueId || null,
  };
}

async function generateOffPlatformReceipt(data, user, conn) {
  const companyUniqueId = await resolveCompanyUniqueIdForUser(user, data.companyUniqueId);
  await assertCanIssueCompanyReceipt(user, companyUniqueId);
  const company = await getCompany(companyUniqueId);
  if (!company) throw new AppError("Company not found", AppError.NOT_FOUND);

  const driverPhone = String(data.driverPhone || "").trim();
  const driver = await getActiveCompanyDriverByPhone(companyUniqueId, driverPhone);
  if (!driver) {
    throw new AppError(
      "Driver is not an active member of the company",
      AppError.BAD_REQUEST,
    );
  }

  const receiptNumber = String(data.receiptNumber || "").trim();

  const vehiclePlate = data.vehiclePlate ? String(data.vehiclePlate).trim() : null;
  let vehicle = null;
  if (vehiclePlate) {
    vehicle = await getActiveCompanyVehicleByPlate(companyUniqueId, vehiclePlate);
    if (!vehicle) {
      throw new AppError(
        "Vehicle is not an active vehicle of the company",
        AppError.BAD_REQUEST,
      );
    }
  }

  const idempotencyKey = data.idempotencyKey || null;
  if (idempotencyKey) {
    const [existingRows] = await db().query(
      `SELECT * FROM JobRecite WHERE companyUniqueId = ? AND idempotencyKey = ? LIMIT 1`,
      [companyUniqueId, idempotencyKey],
    );
    if (existingRows?.[0]) {
      return { message: "Receipt already exists", data: toReceiptResponse(existingRows[0]) };
    }
  }
  // Check the unique receipt number only after the idempotency lookup, so a
  // retry with the same key returns the original receipt instead of 409.
  await assertReceiptNumberAvailable(conn, receiptNumber, null, companyUniqueId);

  const tax = await getPlatformTaxProfile();
  const vatRate = await resolveReceiptVatRate(data, tax);
  const amounts = computeAmounts({
    amount: data.amount,
    vatRate,
    vatMode: tax.vatMode || "exclusive",
  });
  const tinFromDocs = await getCompanyTinFromDocuments(companyUniqueId);
  const companyJobId = await nextCompanyJobId(companyUniqueId, conn);
  const receiptUniqueId = uuidv4();
  const now = currentDate();
  const jobCompletedAt = toMysqlDateTime(data.jobCompletedAt);
  if (!jobCompletedAt) {
    throw new AppError("Invalid jobCompletedAt", AppError.BAD_REQUEST);
  }

  // ShipperRequest (status 9 = journeyCompleted) is the single source of truth
  // for off-platform location; the receipt snapshots the persisted values.
  const offPlatform = await createOffPlatformJourneyRecords({
    data,
    companyUniqueId,
    user,
    driver,
    jobCompletedAt,
  });
  const jobUniqueId = offPlatform.shipperRequestUniqueId;

  const row = {
    jobReciteUniqueId: receiptUniqueId,
    receiptNumber,
    companyUniqueId,
    companyJobId,
    jobType: "TRANSPORT_JOURNEY",
    jobSource: "OFF_PLATFORM",
    jobUniqueId,
    externalJobReference: data.externalJobReference || null,
    idempotencyKey,
    transactionType: "JOB_COMPLETION",
    receiptStatus: issueStatusValue(),
    receiptSource: "MANUAL_OFF_PLATFORM",
    generatedByUserUniqueId: user?.userUniqueId || null,
    vatRate,
    vatMode: tax.vatMode || "exclusive",
    netAmount: amounts.netAmount,
    vatAmount: amounts.vatAmount,
    totalAmount: amounts.totalAmount,
    currency: tax.defaultCurrency || "ETB",
    paymentStatus: "unpaid",
    customerSnapshot: JSON.stringify(
      buildCustomerSnapshot(company, tinFromDocs, data.customerTin),
    ),
    serviceSnapshot: JSON.stringify({
      jobType: "TRANSPORT_JOURNEY",
      jobSource: "OFF_PLATFORM",
      serviceDescription: data.serviceDescription,
      shipperRequestUniqueId: offPlatform.shipperRequestUniqueId,
      shipperRequestBatchUniqueId: offPlatform.shipperRequestBatchUniqueId,
      journeyStatusId: Number(offPlatform.journeyStatusId),
      journeyDecisionUniqueId: offPlatform.journeyDecisionUniqueId,
      journeyUniqueId: offPlatform.journeyUniqueId,
      driverRequestUniqueId: offPlatform.driverRequestUniqueId,
      shipperUserUniqueId: offPlatform.shipperUserUniqueId,
      originPlace: offPlatform.originPlace,
      destinationPlace: offPlatform.destinationPlace || null,
      amount: Number(data.amount),
      driverPhone: driver.phoneNumber,
      driverUserUniqueId: driver.userUniqueId,
      vehiclePlate: vehicle ? vehicle.licensePlate : null,
      vehicleUniqueId: vehicle ? vehicle.vehicleUniqueId : null,
      externalJobReference: data.externalJobReference || null,
    }),
    issuerSnapshot: JSON.stringify(buildIssuerSnapshot(tax, vatRate)),
    fiscalProvider: null,
    fiscalEnvironment: null,
    fiscalIdempotencyKey: idempotencyKey
      ? `offplatform:${companyUniqueId}:${idempotencyKey}`
      : `offplatform:${receiptUniqueId}`,
    fiscalRequestPayload: null,
    fiscalResponsePayload: null,
    fiscalReceiptId: null,
    fiscalReceiptNumber: null,
    fiscalVerificationCode: null,
    fiscalQrData: null,
    fiscalStatus: fiscalStatusValue(),
    fiscalSubmittedAt: null,
    fiscalAcknowledgedAt: null,
    fiscalLastErrorCode: null,
    fiscalLastErrorMessage: null,
    fiscalRetryCount: 0,
    jobCompletedAt,
    issuedAt: issuedAtValue(now),
    issuedByUserUniqueId: issuedByValue(user),
    createdAt: now,
    createdBy: user?.userUniqueId || null,
  };

  try {
    await conn.query(`INSERT INTO JobRecite SET ?`, [row]);
  } catch (error) {
    if (error?.code === "ER_DUP_ENTRY" && idempotencyKey) {
      const [existingRows] = await db().query(
        `SELECT * FROM JobRecite WHERE companyUniqueId = ? AND idempotencyKey = ? LIMIT 1`,
        [companyUniqueId, idempotencyKey],
      );
      if (existingRows?.[0]) {
        // Avoid orphaning records created for this losing race (transaction will commit).
        if (offPlatform.journeyUniqueId) {
          await conn.query(`DELETE FROM Journey WHERE journeyUniqueId = ?`, [
            offPlatform.journeyUniqueId,
          ]);
        }
        await conn.query(
          `DELETE FROM JourneyDecisions WHERE journeyDecisionUniqueId = ?`,
          [offPlatform.journeyDecisionUniqueId],
        );
        if (offPlatform.driverRequestUniqueId) {
          await conn.query(
            `DELETE FROM DriverRequest WHERE driverRequestUniqueId = ?`,
            [offPlatform.driverRequestUniqueId],
          );
        }
        await conn.query(
          `DELETE FROM ShipperRequest WHERE shipperRequestUniqueId = ?`,
          [offPlatform.shipperRequestUniqueId],
        );
        await conn.query(
          `DELETE FROM ShipperRequestBatch WHERE batchUniqueId = ?`,
          [offPlatform.shipperRequestBatchUniqueId],
        );
        return { message: "Receipt already exists", data: toReceiptResponse(existingRows[0]) };
      }
    }
    throw error;
  }

  if (offPlatform.journeyUniqueId) {
    // The receipt exists already, so mark the synthetic journey as receipted.
    // The company pending list must never show an off-platform job twice.
    await markJourneyReceiptIssued(conn, offPlatform.journeyUniqueId, true);
    const incomeResult = await recordJourneyIncomeOnIssue(
      offPlatform.journeyUniqueId,
      user,
      now,
      data.commissionRatePercent,
    );
    await linkReceiptToIncome(conn, receiptUniqueId, incomeResult);
  }
  const saved = await getReceiptByUniqueId(receiptUniqueId);
  return { message: "Receipt generated", data: toReceiptResponse(saved) };
}

async function generateIncomeReceipt(data, user, conn) {
  const income = await getIncomeForReceipt(data.companyIncomeUniqueId);
  if (!income) throw new AppError("Income not found", AppError.NOT_FOUND);
  await assertCanIssueCompanyReceipt(user, income.companyUniqueId);
  if (String(income.settlementStatus || "").toUpperCase() === "REVERSED") {
    throw new AppError(
      "A reversed income cannot get a receipt",
      AppError.BAD_REQUEST,
    );
  }

  const existing = await getReceiptByIncome(income.companyIncomeUniqueId);
  if (
    existing &&
    !["awaiting_company", "pending_fiscal", "fiscal_failed", "draft", "voided"].includes(
      existing.receiptStatus,
    )
  ) {
    return { message: "Receipt already exists", data: toReceiptResponse(existing) };
  }

  const company = await getCompany(income.companyUniqueId);
  if (!company) throw new AppError("Company not found", AppError.NOT_FOUND);
  const receiptNumber = String(data.receiptNumber || "").trim();
  await assertReceiptNumberAvailable(
    conn,
    receiptNumber,
    existing?.jobReciteUniqueId,
    income.companyUniqueId,
  );

  const amount = Number(income.grossAmount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new AppError("Income amount is missing or invalid", AppError.BAD_REQUEST);
  }
  const tax = await getPlatformTaxProfile();
  const vatRate = await resolveReceiptVatRate(data, tax);
  const amounts = computeAmounts({
    amount,
    vatRate,
    vatMode: tax.vatMode || "exclusive",
  });
  const currency = income.currency || tax.defaultCurrency || "ETB";
  const tinFromDocs = await getCompanyTinFromDocuments(income.companyUniqueId);
  const customerSnapshot = JSON.stringify(
    buildIncomeCustomerSnapshot(
      company,
      income,
      tinFromDocs,
      data.customerTin,
      data.customerName,
    ),
  );
  const serviceSnapshot = JSON.stringify(buildIncomeServiceSnapshot(income));
  const issuerSnapshot = JSON.stringify(buildIssuerSnapshot(tax, vatRate));
  const now = currentDate();
  const jobCompletedAt = toMysqlDateTime(income.incomeDate) || now;

  if (existing) {
    const [result] = await conn.query(
      `UPDATE JobRecite
          SET receiptNumber = ?, receiptSource = 'MANUAL_GENERATE',
              generatedByUserUniqueId = ?,
              vatRate = ?, vatMode = ?, netAmount = ?, vatAmount = ?, totalAmount = ?, currency = ?,
              customerSnapshot = ?, serviceSnapshot = ?, issuerSnapshot = ?,
              fiscalIdempotencyKey = ?, fiscalStatus = ?,
              jobCompletedAt = ?,
              receiptStatus = ?, issuedAt = ?, issuedByUserUniqueId = ?,
              voidedAt = NULL, voidedByUserUniqueId = NULL, voidReason = NULL,
              updatedAt = ?, updatedBy = ?
        WHERE jobReciteUniqueId = ? AND receiptStatus <> 'issued'`,
      [
        receiptNumber,
        user?.userUniqueId || null,
        vatRate,
        tax.vatMode || "exclusive",
        amounts.netAmount,
        amounts.vatAmount,
        amounts.totalAmount,
        currency,
        customerSnapshot,
        serviceSnapshot,
        issuerSnapshot,
        `income:${income.companyIncomeUniqueId}:JOB_COMPLETION`,
        fiscalStatusValue(),
        jobCompletedAt,
        issueStatusValue(),
        issuedAtValue(now),
        issuedByValue(user),
        now,
        user?.userUniqueId || null,
        existing.jobReciteUniqueId,
      ],
    );
    const finalRow = await getReceiptByUniqueId(existing.jobReciteUniqueId);
    if (result?.affectedRows === 0) {
      return { message: "Receipt already exists", data: toReceiptResponse(finalRow) };
    }
    return { message: "Receipt generated", data: toReceiptResponse(finalRow) };
  }

  const companyJobId = await nextCompanyJobId(income.companyUniqueId, conn);
  const receiptUniqueId = uuidv4();
  const row = {
    jobReciteUniqueId: receiptUniqueId,
    receiptNumber,
    companyUniqueId: income.companyUniqueId,
    companyJobId,
    jobType: "OTHER",
    jobSource: "MANUAL_INCOME",
    jobUniqueId: income.companyIncomeUniqueId,
    companyIncomeUniqueId: income.companyIncomeUniqueId,
    externalJobReference: income.reference || null,
    idempotencyKey: null,
    transactionType: "JOB_COMPLETION",
    receiptStatus: issueStatusValue(),
    receiptSource: "MANUAL_GENERATE",
    generatedByUserUniqueId: user?.userUniqueId || null,
    vatRate,
    vatMode: tax.vatMode || "exclusive",
    netAmount: amounts.netAmount,
    vatAmount: amounts.vatAmount,
    totalAmount: amounts.totalAmount,
    currency,
    paymentStatus: income.settlementStatus === "SETTLED" ? "paid" : "unpaid",
    customerSnapshot,
    serviceSnapshot,
    issuerSnapshot,
    fiscalProvider: null,
    fiscalEnvironment: null,
    fiscalIdempotencyKey: `income:${income.companyIncomeUniqueId}:JOB_COMPLETION`,
    fiscalRequestPayload: null,
    fiscalResponsePayload: null,
    fiscalReceiptId: null,
    fiscalReceiptNumber: null,
    fiscalVerificationCode: null,
    fiscalQrData: null,
    fiscalStatus: fiscalStatusValue(),
    fiscalSubmittedAt: null,
    fiscalAcknowledgedAt: null,
    fiscalLastErrorCode: null,
    fiscalLastErrorMessage: null,
    fiscalRetryCount: 0,
    jobCompletedAt,
    issuedAt: issuedAtValue(now),
    issuedByUserUniqueId: issuedByValue(user),
    createdAt: now,
    createdBy: user?.userUniqueId || null,
  };

  try {
    await conn.query(`INSERT INTO JobRecite SET ?`, [row]);
  } catch (error) {
    if (error?.code === "ER_DUP_ENTRY") {
      const existingAfter = await getReceiptByIncome(income.companyIncomeUniqueId);
      if (existingAfter) {
        return {
          message: "Receipt already exists",
          data: toReceiptResponse(existingAfter),
        };
      }
    }
    throw error;
  }
  const saved = await getReceiptByUniqueId(receiptUniqueId);
  return { message: "Receipt generated", data: toReceiptResponse(saved) };
}

async function generateReceipt(data, user) {
  const jobSource = data.jobSource || "PLATFORM_JOURNEY";
  const conn = db();

  // Pure DB work: external EIMS HTTP calls must happen only after this
  // transaction commits (see Controllers/Receipts.controller.js).
  if (jobSource === "PLATFORM_JOURNEY") {
    return await generatePlatformReceipt(data, user, conn);
  }
  if (jobSource === "MANUAL_INCOME") {
    return await generateIncomeReceipt(data, user, conn);
  }
  return await generateOffPlatformReceipt(data, user, conn);
}

/**
 * Best-effort trigger after journey completion commits. Creates one
 * `awaiting_company` receipt row when the company can be resolved. It never
 * throws to the caller and never issues the receipt.
 */
async function recordCompletionReceiptTrigger(journeyUniqueId) {
  if (String(process.env.SHIPPER_RECEIPTS_ENABLED || "").toLowerCase() === "false") {
    return null;
  }
  try {
    const journey = await resolveJourneyForReceipt(journeyUniqueId);
    if (!journey) {
      logger.warn("Receipt trigger skipped: journey not found", { journeyUniqueId });
      return null;
    }
    if (Number(journey.journeyStatusId) !== Number(journeyStatusMap.journeyCompleted)) {
      return null;
    }

    return await executeInTransaction(async (conn) => {
      const existing = await getReceiptByJob("TRANSPORT_JOURNEY", journey.journeyUniqueId);
      if (existing) return existing;

      const companyUniqueId = resolveCompanyUniqueId(journey);
      if (!companyUniqueId) {
        logger.warn("Receipt trigger skipped: company could not be resolved", {
          journeyUniqueId,
        });
        return null;
      }
      const company = await getCompany(companyUniqueId);
      if (!company) {
        logger.warn("Receipt trigger skipped: company not found", {
          journeyUniqueId,
          companyUniqueId,
        });
        return null;
      }

      const amount = journey.shippingCostByDriver ?? journey.shippingCost;
      if (amount === null || amount === undefined || Number(amount) <= 0) {
        logger.warn("Receipt trigger skipped: journey amount is missing or invalid", {
          journeyUniqueId,
        });
        return null;
      }

      const tax = await getPlatformTaxProfile();
      const tinFromDocs = await getCompanyTinFromDocuments(companyUniqueId);
      const issue = await buildPlatformIssueData({
        journey,
        company,
        amount,
        tax,
        customerTin: null,
        tinFromDocs,
      });
      const companyJobId = await nextCompanyJobId(companyUniqueId, conn);
      const receiptUniqueId = uuidv4();
      const now = currentDate();
      const jobCompletedAt =
        toMysqlDateTime(journey.journeyCompletedAt) ||
        toMysqlDateTime(journey.journeyCreatedAt) ||
        now;

      const row = {
        jobReciteUniqueId: receiptUniqueId,
        receiptNumber: formatReceiptNumber(company, companyJobId),
        companyUniqueId,
        companyJobId,
        jobType: "TRANSPORT_JOURNEY",
        jobSource: "PLATFORM_JOURNEY",
        jobUniqueId: journey.journeyUniqueId,
        externalJobReference: null,
        idempotencyKey: null,
        transactionType: "JOB_COMPLETION",
        receiptStatus: "awaiting_company",
        receiptSource: "AUTO_COMPLETION",
        generatedByUserUniqueId: null,
        vatRate: issue.vatRate,
        vatMode: issue.vatMode,
        netAmount: issue.amounts.netAmount,
        vatAmount: issue.amounts.vatAmount,
        totalAmount: issue.amounts.totalAmount,
        currency: issue.currency,
        paymentStatus: "unpaid",
        customerSnapshot: issue.customerSnapshot,
        serviceSnapshot: issue.serviceSnapshot,
        issuerSnapshot: issue.issuerSnapshot,
        fiscalProvider: null,
        fiscalEnvironment: null,
        fiscalIdempotencyKey: `job:${journey.journeyUniqueId}:JOB_COMPLETION`,
        fiscalRequestPayload: null,
        fiscalResponsePayload: null,
        fiscalReceiptId: null,
        fiscalReceiptNumber: null,
        fiscalVerificationCode: null,
        fiscalQrData: null,
        fiscalStatus: "not_submitted",
        fiscalSubmittedAt: null,
        fiscalAcknowledgedAt: null,
        fiscalLastErrorCode: null,
        fiscalLastErrorMessage: null,
        fiscalRetryCount: 0,
        jobCompletedAt,
        issuedAt: null,
        issuedByUserUniqueId: null,
        createdAt: now,
        createdBy: null,
      };

      try {
        await conn.query(`INSERT INTO JobRecite SET ?`, [row]);
      } catch (error) {
        if (error?.code === "ER_DUP_ENTRY") {
          return await getReceiptByJob("TRANSPORT_JOURNEY", journey.journeyUniqueId);
        }
        throw error;
      }
      return await getReceiptByUniqueId(receiptUniqueId);
    });
  } catch (error) {
    logger.error("Receipt trigger failed after journey completion", {
      journeyUniqueId,
      error: error.message,
    });
    return null;
  }
}

async function listReceipts(filters, user) {
  if (!isAdmin(user) && !isCompanyAdmin(user)) {
    throw new AppError("Access denied", AppError.FORBIDDEN);
  }
  const page = Math.max(1, Number(filters.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(filters.limit) || 20));
  const offset = (page - 1) * limit;
  const where = [];
  const params = [];

  if (!isAdmin(user)) {
    const [memberships] = await db().query(
      `SELECT companyUniqueId FROM CompanyMembership
        WHERE userUniqueId = ? AND membershipStatus = 'active' AND membershipDeletedAt IS NULL`,
      [user?.userUniqueId],
    );
    let companyIds = memberships.map((m) => m.companyUniqueId).filter(Boolean);
    if (filters.companyUniqueId) {
      if (!companyIds.includes(filters.companyUniqueId)) {
        throw new AppError("Access denied for this company", AppError.FORBIDDEN);
      }
      companyIds = [filters.companyUniqueId];
    }
    if (!companyIds.length) {
      return { message: "success", data: [], pagination: { page, limit, total: 0 } };
    }
    where.push(`companyUniqueId IN (${companyIds.map(() => "?").join(",")})`);
    params.push(...companyIds);
  } else if (filters.companyUniqueId) {
    where.push("companyUniqueId = ?");
    params.push(filters.companyUniqueId);
  }

  if (filters.receiptStatus) {
    where.push("receiptStatus = ?");
    params.push(filters.receiptStatus);
  }
  if (filters.jobSource) {
    where.push("jobSource = ?");
    params.push(filters.jobSource);
  }
  if (filters.journeyUniqueId) {
    where.push("jobUniqueId = ? AND jobType = 'TRANSPORT_JOURNEY'");
    params.push(filters.journeyUniqueId);
  }
  if (filters.companyIncomeUniqueId) {
    where.push("companyIncomeUniqueId = ?");
    params.push(filters.companyIncomeUniqueId);
  }
  if (filters.fromDate) {
    where.push("jobCompletedAt >= ?");
    params.push(new Date(filters.fromDate));
  }
  if (filters.toDate) {
    where.push("jobCompletedAt <= ?");
    params.push(new Date(filters.toDate));
  }

  const sortColumns = {
    createdAt: "createdAt",
    jobCompletedAt: "jobCompletedAt",
    issuedAt: "issuedAt",
  };
  const sortColumn = sortColumns[filters.sortBy] || "createdAt";
  const sortOrder = String(filters.sortOrder || "DESC").toUpperCase() === "ASC" ? "ASC" : "DESC";

  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const [countRows] = await db().query(
    `SELECT COUNT(*) AS total FROM JobRecite ${whereSql}`,
    params,
  );
  const [rows] = await db().query(
    `SELECT JobRecite.*,
            (SELECT sr.shipperRequestId
               FROM ShipperRequest sr
              WHERE sr.shipperRequestUniqueId =
                    JSON_UNQUOTE(JSON_EXTRACT(JobRecite.serviceSnapshot, '$.shipperRequestUniqueId'))
              LIMIT 1) AS shipperRequestId,
            (SELECT srb.batchId
               FROM ShipperRequestBatch srb
              WHERE srb.batchUniqueId =
                    JSON_UNQUOTE(JSON_EXTRACT(JobRecite.serviceSnapshot, '$.batchUniqueId'))
                 OR srb.batchUniqueId =
                    JSON_UNQUOTE(JSON_EXTRACT(JobRecite.serviceSnapshot, '$.shipperRequestBatchUniqueId'))
              LIMIT 1) AS batchId
       FROM JobRecite ${whereSql}
      ORDER BY ${sortColumn} ${sortOrder}, jobReciteUniqueId DESC
      LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );
  return {
    message: "success",
    data: rows.map(toReceiptResponse),
    pagination: { page, limit, total: Number(countRows?.[0]?.total || 0) },
  };
}

/**
 * Completed platform journeys for one company that have no receipt yet
 * (journeyReceiptIssued = 0). Uses the Journey pending-receipt index so issued
 * journeys are never scanned.
 */
async function listPendingJourneyReceipts(filters, user) {
  if (!isAdmin(user) && !isCompanyAdmin(user)) {
    throw new AppError("Access denied", AppError.FORBIDDEN);
  }
  const companyUniqueId = await resolveCompanyUniqueIdForUser(
    user,
    filters.companyUniqueId,
  );
  const page = Math.max(1, Number(filters.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(filters.limit) || 20));
  const offset = (page - 1) * limit;

  const baseFrom = `
      FROM Journey j
      JOIN JourneyDecisions jd ON jd.journeyDecisionUniqueId = j.journeyDecisionUniqueId
      JOIN DriverRequest dr ON dr.driverRequestId = jd.driverRequestId
      JOIN ShipperRequest sr ON sr.shipperRequestId = jd.shipperRequestId
      LEFT JOIN ShipperRequestBatch srb ON srb.batchUniqueId = sr.shipperRequestBatchUniqueId
      LEFT JOIN Users u ON u.userUniqueId = dr.userUniqueId
      LEFT JOIN (
        SELECT cm.userUniqueId, cm.companyUniqueId
          FROM CompanyMembership cm
          JOIN (
            SELECT userUniqueId, MIN(membershipId) AS firstId
              FROM CompanyMembership
             WHERE membershipStatus = 'active' AND membershipDeletedAt IS NULL
             GROUP BY userUniqueId
          ) first_m ON first_m.userUniqueId = cm.userUniqueId AND first_m.firstId = cm.membershipId
      ) driver_cm ON driver_cm.userUniqueId = dr.userUniqueId
      LEFT JOIN CompanyBidVehicleAssignment cbva
        ON cbva.assignmentUniqueId = (
          SELECT a.assignmentUniqueId
            FROM CompanyBidVehicleAssignment a
           WHERE a.journeyDecisionUniqueId = jd.journeyDecisionUniqueId
             AND a.shipperRequestUniqueId = sr.shipperRequestUniqueId
             AND a.driverUserUniqueId = dr.userUniqueId
             AND a.assignmentDeletedAt IS NULL
             AND a.assignmentStatus NOT IN
               ('rejected_by_driver', 'cancelled_by_company',
                'cancelled_by_shipper', 'cancelled_by_driver')
           ORDER BY a.assignmentId DESC
           LIMIT 1
        )
      LEFT JOIN CompanyBidRequest cbr
        ON cbr.companyBidRequestUniqueId = cbva.companyBidRequestUniqueId
      LEFT JOIN Vehicle av ON av.vehicleUniqueId = cbva.vehicleUniqueId
      LEFT JOIN Vehicle dv
        ON dv.vehicleUniqueId = (
          SELECT vd.vehicleUniqueId
            FROM VehicleDriver vd
           WHERE vd.driverUserUniqueId = dr.userUniqueId
             AND vd.driverLinkStatus = 'active'
             AND vd.vehicleDriverDeletedAt IS NULL
             AND (vd.assignmentEndDate IS NULL OR vd.assignmentEndDate >= NOW())
           ORDER BY vd.assignmentStartDate DESC, vd.vehicleDriverId DESC
           LIMIT 1
        )
      LEFT JOIN VehicleOwnership vo
        ON vo.ownershipId = (
          SELECT MAX(vo2.ownershipId)
            FROM VehicleOwnership vo2
           WHERE vo2.vehicleUniqueId = COALESCE(cbva.vehicleUniqueId, dv.vehicleUniqueId)
             AND vo2.ownershipEndDate IS NULL
             AND vo2.vehicleOwnershipDeletedAt IS NULL
        )
      LEFT JOIN Users ownerUser
        ON ownerUser.userUniqueId = vo.ownerUniqueId AND vo.roleId IN (2, 4)
      LEFT JOIN TransportCompany ownerCo
        ON ownerCo.companyUniqueId = vo.ownerUniqueId AND vo.roleId = 8
     WHERE j.journeyStatusId = ?
       AND j.journeyReceiptIssued = 0
       AND j.journeyDeletedAt IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM JobRecite off_jr
          WHERE off_jr.jobType = 'TRANSPORT_JOURNEY'
            AND off_jr.jobSource = 'OFF_PLATFORM'
            AND off_jr.transactionType = 'JOB_COMPLETION'
            AND off_jr.receiptStatus <> 'voided'
            AND JSON_UNQUOTE(JSON_EXTRACT(off_jr.serviceSnapshot, '$.journeyUniqueId')) = j.journeyUniqueId
       )
       AND (
         sr.targetCompanyUniqueId = ?
         OR srb.targetCompanyUniqueId = ?
         OR cbr.companyUniqueId = ?
         OR driver_cm.companyUniqueId = ?
       )`;
  const params = [
    Number(journeyStatusMap.journeyCompleted),
    companyUniqueId,
    companyUniqueId,
    companyUniqueId,
    companyUniqueId,
  ];

  const journeySelect = `
      SELECT
        'JOURNEY' AS pendingType,
        j.journeyUniqueId, j.journeyDecisionUniqueId, j.journeyCompletedAt,
        jd.shippingCostByDriver, sr.shippingCost,
        sr.shipperRequestId, sr.shipperRequestUniqueId,
        sr.originPlace, sr.destinationPlace,
        sr.shippableItemName, sr.shippableItemQtyInQuintal,
        srb.batchId, srb.batchUniqueId, srb.shippableItemName AS batchItemName,
        srb.shippableItemQtyInQuintal AS batchItemQty,
        COALESCE(NULLIF(u.fullName, ''), u.phoneNumber) AS driverName,
        u.phoneNumber AS driverPhone,
        COALESCE(cbva.vehicleUniqueId, dv.vehicleUniqueId) AS vehicleUniqueId,
        COALESCE(av.licensePlate, dv.licensePlate) AS vehiclePlate,
        vo.roleId AS vehicleOwnerRoleId,
        COALESCE(
          NULLIF(ownerCo.companyName, ''),
          NULLIF(ownerUser.fullName, ''),
          ownerUser.phoneNumber
        ) AS vehicleOwnerName,
        NULL AS companyIncomeUniqueId, NULL AS incomeTypeName,
        NULL AS incomeReference, NULL AS incomeCommissionRatePercent,
        NULL AS incomeCurrency
       ${baseFrom}`;
  const incomeSelect = `
      SELECT
        'INCOME' AS pendingType,
        NULL AS journeyUniqueId, NULL AS journeyDecisionUniqueId,
        i.incomeDate AS journeyCompletedAt,
        NULL AS shippingCostByDriver, i.grossAmount AS shippingCost,
        NULL AS shipperRequestId, NULL AS shipperRequestUniqueId,
        NULL AS originPlace, NULL AS destinationPlace,
        COALESCE(NULLIF(t.incomeTypeName, ''), 'Income') AS shippableItemName,
        NULL AS shippableItemQtyInQuintal,
        NULL AS batchId, NULL AS batchUniqueId,
        NULL AS batchItemName, NULL AS batchItemQty,
        NULL AS driverName, NULL AS driverPhone,
        NULL AS vehicleUniqueId, NULL AS vehiclePlate,
        NULL AS vehicleOwnerRoleId, NULL AS vehicleOwnerName,
        i.companyIncomeUniqueId, t.incomeTypeName,
        i.reference AS incomeReference,
        i.commissionRatePercent AS incomeCommissionRatePercent,
        i.currency AS incomeCurrency
       FROM CompanyIncome i
       JOIN CompanyIncomeType t
         ON t.companyIncomeTypeUniqueId = i.companyIncomeTypeUniqueId
      WHERE i.companyUniqueId = ?
        AND i.deletedAt IS NULL
        AND i.sourceType = 'MANUAL'
        AND i.settlementStatus <> 'REVERSED'
        AND NOT EXISTS (
          SELECT 1 FROM JobRecite jr
           WHERE jr.companyIncomeUniqueId = i.companyIncomeUniqueId
             AND jr.transactionType = 'JOB_COMPLETION'
             AND jr.receiptStatus <> 'voided'
        )`;
  const unionSql = `${journeySelect} UNION ALL ${incomeSelect}`;
  const allParams = [...params, companyUniqueId];

  const [countRows] = await db().query(
    `SELECT COUNT(*) AS total FROM (${unionSql}) pending`,
    allParams,
  );
  const [rows] = await db().query(
    `SELECT * FROM (${unionSql}) pending
      ORDER BY pending.journeyCompletedAt DESC
      LIMIT ? OFFSET ?`,
    [...allParams, limit, offset],
  );
  return {
    message: "success",
    data: (rows || []).map((row) => ({
      pendingType: row.pendingType === "INCOME" ? "INCOME" : "JOURNEY",
      companyIncomeUniqueId: row.companyIncomeUniqueId || null,
      journeyUniqueId: row.journeyUniqueId || null,
      journeyDecisionUniqueId: row.journeyDecisionUniqueId || null,
      journeyCompletedAt: row.journeyCompletedAt,
      shipperRequestId: row.shipperRequestId ?? null,
      batchId: row.batchId ?? null,
      shipperRequestUniqueId: row.shipperRequestUniqueId,
      batchUniqueId: row.batchUniqueId || null,
      originPlace: row.originPlace || null,
      destinationPlace: row.destinationPlace || null,
      itemName: row.shippableItemName || row.batchItemName || null,
      incomeTypeName: row.incomeTypeName || null,
      incomeReference: row.incomeReference || null,
      incomeCommissionRatePercent:
        row.incomeCommissionRatePercent === null ||
        row.incomeCommissionRatePercent === undefined
          ? null
          : Number(row.incomeCommissionRatePercent),
      currency: row.incomeCurrency || null,
      quantity: row.shippableItemQtyInQuintal ?? row.batchItemQty ?? null,
      amount:
        row.shippingCostByDriver ?? row.shippingCost ?? null,
      driverName: row.driverName || null,
      driverPhone: row.driverPhone || null,
      vehicleUniqueId: row.vehicleUniqueId || null,
      vehiclePlate: row.vehiclePlate || null,
      vehicleOwnerType:
        row.vehicleOwnerRoleId === null || row.vehicleOwnerRoleId === undefined
          ? null
          : Number(row.vehicleOwnerRoleId) === 8
            ? "COMPANY"
            : "SUPPORTER",
      vehicleOwnerName: row.vehicleOwnerName || null,
    })),
    pagination: {
      page,
      limit,
      total: Number(countRows?.[0]?.total || 0),
    },
  };
}

async function getReceipt(jobReciteUniqueId, user) {
  const row = await getReceiptByUniqueId(jobReciteUniqueId);
  if (!row) throw new AppError("Receipt not found", AppError.NOT_FOUND);
  await assertCompanyAccessForUser(user, row.companyUniqueId);
  return { message: "success", data: toReceiptResponse(row) };
}

async function voidReceipt(jobReciteUniqueId, reason, user) {
  assertSystemAdmin(user);
  const row = await getReceiptByUniqueId(jobReciteUniqueId);
  if (!row) throw new AppError("Receipt not found", AppError.NOT_FOUND);
  if (row.receiptStatus === "voided") {
    return { message: "Receipt already voided", data: toReceiptResponse(row) };
  }
  const now = currentDate();
  await db().query(
    `UPDATE JobRecite
        SET receiptStatus = 'voided', voidedAt = ?, voidedByUserUniqueId = ?,
            voidReason = ?, updatedAt = ?, updatedBy = ?
      WHERE jobReciteUniqueId = ?`,
    [now, user?.userUniqueId || null, reason, now, user?.userUniqueId || null, jobReciteUniqueId],
  );

  // A voided platform receipt returns the completed journey to the company's
  // pending list (journeyReceiptIssued = 0). Journey status never changes.
  // Off-platform receipts keep the flag set: that job is issued again from the
  // Generate receipt form, never from the pending list, so it must not come
  // back as a platform job with new fields.
  if (row.jobType === "TRANSPORT_JOURNEY" && row.jobSource === "PLATFORM_JOURNEY" && row.jobUniqueId) {
    await markJourneyReceiptIssued(db(), row.jobUniqueId, false);
  }

  // Voiding a receipt reverses the company income accrued at issue
  // (best-effort: a failure is logged and never blocks the void). An
  // off-platform receipt stores the ShipperRequest id in jobUniqueId, so its
  // income is found through the receipt's own income link.
  if (row.jobType === "TRANSPORT_JOURNEY") {
    try {
      let income = null;
      if (row.companyIncomeUniqueId) {
        const [linkedRows] = await db().query(
          `SELECT companyIncomeUniqueId, settlementStatus
             FROM CompanyIncome
            WHERE companyIncomeUniqueId = ? AND deletedAt IS NULL
            LIMIT 1`,
          [row.companyIncomeUniqueId],
        );
        income = linkedRows?.[0] || null;
      }
      if (!income && row.jobSource === "PLATFORM_JOURNEY" && row.jobUniqueId) {
        const [incomeRows] = await db().query(
          `SELECT companyIncomeUniqueId, settlementStatus
             FROM CompanyIncome
            WHERE journeyUniqueId = ? AND companyUniqueId = ? AND deletedAt IS NULL
            ORDER BY companyIncomeId DESC LIMIT 1`,
          [row.jobUniqueId, row.companyUniqueId],
        );
        income = incomeRows?.[0] || null;
      }
      if (income && income.settlementStatus !== "REVERSED") {
        const {
          reverseCompanyIncome,
        } = require("../CompanyFinance/companyFinance.service");
        await reverseCompanyIncome(
          income.companyIncomeUniqueId,
          {
            reason: `Receipt ${row.receiptNumber || jobReciteUniqueId} voided: ${reason}`,
          },
          user,
        );
      }
    } catch (incomeError) {
      logger.error("Failed to reverse company income after receipt void", {
        jobReciteUniqueId,
        error: incomeError.message,
      });
    }
  }

  const updated = await getReceiptByUniqueId(jobReciteUniqueId);
  return { message: "Receipt voided", data: toReceiptResponse(updated) };
}

async function getDriverVehiclePlate(data, user) {
  const companyUniqueId = await resolveCompanyUniqueIdForUser(
    user,
    data?.companyUniqueId,
  );
  await assertCanIssueCompanyReceipt(user, companyUniqueId);
  const vehiclePlate = await getActiveCompanyVehiclePlateByDriverPhone(
    companyUniqueId,
    data?.driverPhone,
  );
  return { message: "success", data: { vehiclePlate: vehiclePlate || null } };
}

async function searchCompanyDriverVehicles(data, user) {
  const companyUniqueId = await resolveCompanyUniqueIdForUser(
    user,
    data?.companyUniqueId,
  );
  await assertCanIssueCompanyReceipt(user, companyUniqueId);
  const phone = String(data?.driverPhone || "").trim();
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 5) {
    return { message: "success", data: [] };
  }
  const [rows] = await db().query(
    `SELECT u.phoneNumber AS driverPhone, u.fullName AS driverName,
            MAX(v.licensePlate) AS vehiclePlate,
            MAX(CASE WHEN vo.roleId = 8 AND vo.ownerUniqueId = cm.companyUniqueId
                     THEN 1 ELSE 0 END) AS companyOwnedVehicle
       FROM Users u
       JOIN CompanyMembership cm ON cm.userUniqueId = u.userUniqueId
       JOIN CompanyRoles cr ON cr.companyRoleUniqueId = cm.companyRoleUniqueId
       LEFT JOIN VehicleDriver vd
         ON vd.driverUserUniqueId = u.userUniqueId
        AND vd.driverLinkStatus = 'active'
        AND vd.vehicleDriverDeletedAt IS NULL
        AND (vd.assignmentEndDate IS NULL OR vd.assignmentEndDate >= NOW())
       LEFT JOIN Vehicle v ON v.vehicleUniqueId = vd.vehicleUniqueId
        AND v.vehicleDeletedAt IS NULL
       LEFT JOIN VehicleOwnership vo
         ON vo.ownershipId = (
           SELECT MAX(vo2.ownershipId)
             FROM VehicleOwnership vo2
            WHERE vo2.vehicleUniqueId = v.vehicleUniqueId
              AND vo2.ownershipEndDate IS NULL
              AND vo2.vehicleOwnershipDeletedAt IS NULL
         )
       LEFT JOIN CompanyVehicle cv
         ON cv.vehicleUniqueId = v.vehicleUniqueId
        AND cv.companyUniqueId = ?
        AND cv.approvalStatus = 'approved'
        AND cv.fleetAvailabilityStatus = 'active'
        AND cv.companyVehicleDeletedAt IS NULL
        AND (cv.assignmentEndDate IS NULL OR cv.assignmentEndDate >= NOW())
      WHERE u.phoneNumber LIKE ?
        AND u.isDeleted = 0
        AND cm.companyUniqueId = ?
        AND cm.membershipStatus = 'active'
        AND cm.membershipDeletedAt IS NULL
        AND (cm.membershipEndDate IS NULL OR cm.membershipEndDate >= NOW())
        AND cr.companyRoleName = 'driver'
        AND cr.companyRoleDeletedAt IS NULL
      GROUP BY u.phoneNumber, u.fullName
      ORDER BY u.phoneNumber ASC
      LIMIT 20`,
    [companyUniqueId, `%${digits}%`, companyUniqueId],
  );
  const items = (rows || []).map((r) => ({
    driverPhone: r.driverPhone,
    driverName: r.driverName,
    vehiclePlate: r.vehiclePlate || null,
    // Company-owned vehicles always use a 100% commission rate.
    companyOwnedVehicle: Number(r.companyOwnedVehicle) === 1,
  }));
  return { message: "success", data: items };
}

module.exports = {
  assertSystemAdmin,
  assertCompanyAccessForUser,
  generateReceipt,
  listReceipts,
  listPendingJourneyReceipts,
  getReceipt,
  voidReceipt,
  recordCompletionReceiptTrigger,
  getDriverVehiclePlate,
  searchCompanyDriverVehicles,
};
