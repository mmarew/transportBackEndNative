"use strict";

const { v4: uuidv4 } = require("uuid");
const { pool } = require("../../Middleware/Database.config");
const { transactionStorage } = require("../../Utils/TransactionContext");
const { insertData } = require("../../CRUD/Create/CreateData");
const { currentDate } = require("../../Utils/CurrentDate");
const AppError = require("../../Utils/AppError");
const logger = require("../../Utils/logger");
const {
  usersRoles,
  companyRoles,
  companyExpenseTypeList,
  companyIncomeTypeList,
} = require("../../Utils/ListOfSeedData");

const db = () => transactionStorage.getStore() || pool;

function isPlatformAdmin(user) {
  const roleId = Number(user?.roleId);
  return (
    roleId === Number(usersRoles.adminRoleId) ||
    roleId === Number(usersRoles.supperAdminRoleId)
  );
}

const MANAGER_COMPANY_ROLE_IDS = [
  companyRoles.ownerUniqueId,
  companyRoles.managerUniqueId,
];

async function assertCompanyAccessForUser(user, companyUniqueId, { requireManager = false } = {}) {
  if (!companyUniqueId) throw new AppError("Company not found", AppError.NOT_FOUND);
  if (isPlatformAdmin(user)) return companyUniqueId;
  const [rows] = await db().query(
    `SELECT companyRoleUniqueId FROM CompanyMembership
      WHERE userUniqueId = ? AND companyUniqueId = ?
        AND membershipStatus = 'active' AND membershipDeletedAt IS NULL
      LIMIT 1`,
    [user?.userUniqueId, companyUniqueId],
  );
  if (
    !rows?.length ||
    (requireManager && !MANAGER_COMPANY_ROLE_IDS.includes(rows[0].companyRoleUniqueId))
  ) {
    throw new AppError("Access denied for this company", AppError.FORBIDDEN);
  }
  return companyUniqueId;
}

async function resolveCompanyUniqueIdForUser(user, requestedCompanyUniqueId, options = {}) {
  if (requestedCompanyUniqueId) {
    return assertCompanyAccessForUser(user, requestedCompanyUniqueId, options);
  }
  if (isPlatformAdmin(user)) {
    throw new AppError("companyUniqueId is required", AppError.BAD_REQUEST);
  }
  const [rows] = await db().query(
    `SELECT companyUniqueId, companyRoleUniqueId FROM CompanyMembership
      WHERE userUniqueId = ? AND membershipStatus = 'active' AND membershipDeletedAt IS NULL`,
    [user?.userUniqueId],
  );
  const eligible = rows.filter(
    (r) => !options.requireManager || MANAGER_COMPANY_ROLE_IDS.includes(r.companyRoleUniqueId),
  );
  const ids = eligible.map((r) => r.companyUniqueId).filter(Boolean);
  if (!ids.length) throw new AppError("No active company membership", AppError.FORBIDDEN);
  if (ids.length > 1) {
    throw new AppError(
      "companyUniqueId is required because you belong to more than one company",
      AppError.BAD_REQUEST,
    );
  }
  return ids[0];
}

const ensureSeededLookups = async (executor, tableName, idCol, rows, keyCol, nameCol, descCol) => {
  for (const row of rows) {
    const uniqueId = row[idCol];
    const [existing] = await executor.query(
      `SELECT ${idCol} FROM ${tableName} WHERE ${idCol} = ? OR ${keyCol} = ? LIMIT 1`,
      [uniqueId, row[keyCol]],
    );
    if (existing?.length) continue;
    await executor.query(
      `INSERT INTO ${tableName} (${idCol}, ${keyCol}, ${nameCol}, ${descCol}, isActive, createdAt)
       VALUES (?, ?, ?, ?, 1, ?)`,
      [uniqueId, row[keyCol], row[nameCol], row.description || null, currentDate()],
    );
  }
};

const ensureCompanyFinanceLookups = async (executor = db()) => {
  await ensureSeededLookups(
    executor,
    "CompanyExpenseType",
    "companyExpenseTypeUniqueId",
    companyExpenseTypeList,
    "expenseTypeKey",
    "expenseTypeName",
    "description",
  );
  await ensureSeededLookups(
    executor,
    "CompanyIncomeType",
    "companyIncomeTypeUniqueId",
    companyIncomeTypeList,
    "incomeTypeKey",
    "incomeTypeName",
    "description",
  );
};

const listExpenseTypes = async () => {
  await ensureCompanyFinanceLookups().catch(() => null);
  const [rows] = await db().query(
    `SELECT companyExpenseTypeUniqueId, expenseTypeKey, expenseTypeName, description, isActive
       FROM CompanyExpenseType WHERE deletedAt IS NULL ORDER BY companyExpenseTypeId ASC`,
  );
  return { message: "success", data: rows };
};

const listIncomeTypes = async () => {
  await ensureCompanyFinanceLookups().catch(() => null);
  const [rows] = await db().query(
    `SELECT companyIncomeTypeUniqueId, incomeTypeKey, incomeTypeName, description, isActive
       FROM CompanyIncomeType WHERE deletedAt IS NULL ORDER BY companyIncomeTypeId ASC`,
  );
  return { message: "success", data: rows };
};

const resolveExpenseType = async (expenseTypeInput) => {
  await ensureCompanyFinanceLookups().catch(() => null);
  const [rows] = await db().query(
    `SELECT * FROM CompanyExpenseType
      WHERE deletedAt IS NULL AND isActive = 1
        AND (companyExpenseTypeUniqueId = ? OR expenseTypeKey = ?)
      LIMIT 1`,
    [expenseTypeInput, expenseTypeInput],
  );
  if (!rows?.length) {
    throw new AppError("Valid companyExpenseType is required", AppError.BAD_REQUEST);
  }
  return rows[0];
};

const resolveIncomeType = async (incomeTypeInput) => {
  await ensureCompanyFinanceLookups().catch(() => null);
  const [rows] = await db().query(
    `SELECT * FROM CompanyIncomeType
      WHERE deletedAt IS NULL AND isActive = 1
        AND (companyIncomeTypeUniqueId = ? OR incomeTypeKey = ?)
      LIMIT 1`,
    [incomeTypeInput, incomeTypeInput],
  );
  if (!rows?.length) {
    throw new AppError("Valid companyIncomeType is required", AppError.BAD_REQUEST);
  }
  return rows[0];
};

const createExpense = async (body, user) => {
  const companyUniqueId = await resolveCompanyUniqueIdForUser(user, body.companyUniqueId, {
    requireManager: true,
  });
  const expenseType = await resolveExpenseType(
    body.companyExpenseTypeUniqueId || body.expenseTypeKey || body.expenseType,
  );
  const record = {
    companyExpenseUniqueId: uuidv4(),
    companyUniqueId,
    companyExpenseTypeUniqueId: expenseType.companyExpenseTypeUniqueId,
    amount: Number(body.amount),
    currency: (body.currency || "ETB").toUpperCase(),
    expenseDate: body.expenseDate ? new Date(body.expenseDate) : new Date(),
    vehicleUniqueId: body.vehicleUniqueId || null,
    driverUserUniqueId: body.driverUserUniqueId || null,
    journeyUniqueId: body.journeyUniqueId || null,
    reference: body.reference || null,
    note: body.note || null,
    recordedByUserUniqueId: user?.userUniqueId || null,
    createdAt: currentDate(),
  };
  await insertData({ tableName: "CompanyExpense", colAndVal: record });
  return {
    message: "Company expense recorded",
    data: { ...record, expenseTypeKey: expenseType.expenseTypeKey },
  };
};

const listExpenses = async (filters, user) => {
  const companyUniqueId = await resolveCompanyUniqueIdForUser(user, filters.companyUniqueId);
  const conditions = ["e.companyUniqueId = ?", "e.deletedAt IS NULL"];
  const params = [companyUniqueId];
  if (filters.companyExpenseTypeUniqueId) {
    conditions.push(
      "(e.companyExpenseTypeUniqueId = ? OR t.expenseTypeKey = ?)",
    );
    params.push(filters.companyExpenseTypeUniqueId, filters.companyExpenseTypeUniqueId);
  }
  if (filters.fromDate) {
    conditions.push("e.expenseDate >= ?");
    params.push(new Date(filters.fromDate));
  }
  if (filters.toDate) {
    conditions.push("e.expenseDate <= ?");
    params.push(new Date(filters.toDate));
  }
  const page = Math.max(1, Number(filters.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(filters.limit) || 20));
  const offset = (page - 1) * limit;
  const where = `WHERE ${conditions.join(" AND ")}`;
  const [countRows] = await db().query(
    `SELECT COUNT(*) AS total
       FROM CompanyExpense e
       JOIN CompanyExpenseType t ON t.companyExpenseTypeUniqueId = e.companyExpenseTypeUniqueId
       ${where}`,
    params,
  );
  const [rows] = await db().query(
    `SELECT e.*, t.expenseTypeKey, t.expenseTypeName
       FROM CompanyExpense e
       JOIN CompanyExpenseType t ON t.companyExpenseTypeUniqueId = e.companyExpenseTypeUniqueId
       ${where}
       ORDER BY e.expenseDate DESC, e.companyExpenseId DESC
       LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );
  return {
    message: "success",
    data: rows,
    pagination: { page, limit, total: Number(countRows?.[0]?.total || 0) },
  };
};

const roundMoney = (value) => Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;

const createManualIncome = async (body, user) => {
  const companyUniqueId = await resolveCompanyUniqueIdForUser(user, body.companyUniqueId, {
    requireManager: true,
  });
  const incomeType = await resolveIncomeType(
    body.companyIncomeTypeUniqueId || body.incomeTypeKey || body.incomeType,
  );
  const grossAmount = roundMoney(body.grossAmount ?? body.amount);
  const companyIncomeAmount = roundMoney(body.companyIncomeAmount ?? grossAmount);
  const record = {
    companyIncomeUniqueId: uuidv4(),
    companyUniqueId,
    companyIncomeTypeUniqueId: incomeType.companyIncomeTypeUniqueId,
    sourceType: "MANUAL",
    journeyUniqueId: body.journeyUniqueId || null,
    journeyDecisionUniqueId: body.journeyDecisionUniqueId || null,
    assignmentUniqueId: body.assignmentUniqueId || null,
    vehicleUniqueId: body.vehicleUniqueId || null,
    driverUserUniqueId: body.driverUserUniqueId || null,
    grossAmount,
    companyIncomeAmount,
    supporterPayoutAmount:
      body.supporterPayoutAmount === undefined || body.supporterPayoutAmount === null
        ? null
        : roundMoney(body.supporterPayoutAmount),
    commissionRatePercent:
      body.commissionRatePercent === undefined || body.commissionRatePercent === null
        ? null
        : Number(body.commissionRatePercent),
    vehicleRelation: body.vehicleRelation || "UNKNOWN",
    jobSource: body.jobSource || "MANUAL",
    // Manual income normally records money actually received; ACCRUED can be
    // requested explicitly when booking before collection.
    settlementStatus: body.settlementStatus || "SETTLED",
    paymentUniqueId: body.paymentUniqueId || null,
    settledAt:
      (body.settlementStatus || "SETTLED") === "SETTLED"
        ? body.settledAt
          ? new Date(body.settledAt)
          : new Date()
        : null,
    settlementReference: body.settlementReference || null,
    currency: (body.currency || "ETB").toUpperCase(),
    incomeDate: body.incomeDate ? new Date(body.incomeDate) : new Date(),
    reference: body.reference || null,
    idempotencyKey: body.idempotencyKey || null,
    note: body.note || null,
    recordedByUserUniqueId: user?.userUniqueId || null,
    createdAt: currentDate(),
  };
  try {
    await insertData({ tableName: "CompanyIncome", colAndVal: record });
  } catch (error) {
    if (error?.code === "ER_DUP_ENTRY" && record.idempotencyKey) {
      const [rows] = await db().query(
        `SELECT * FROM CompanyIncome WHERE idempotencyKey = ? LIMIT 1`,
        [record.idempotencyKey],
      );
      return { message: "Company income already recorded", data: rows?.[0] || null };
    }
    throw error;
  }
  return {
    message: "Company income recorded",
    data: { ...record, incomeTypeKey: incomeType.incomeTypeKey },
  };
};

const listIncomes = async (filters, user) => {
  const companyUniqueId = await resolveCompanyUniqueIdForUser(user, filters.companyUniqueId);
  const conditions = ["i.companyUniqueId = ?", "i.deletedAt IS NULL"];
  const params = [companyUniqueId];
  if (filters.companyIncomeTypeUniqueId) {
    conditions.push(
      "(i.companyIncomeTypeUniqueId = ? OR t.incomeTypeKey = ?)",
    );
    params.push(filters.companyIncomeTypeUniqueId, filters.companyIncomeTypeUniqueId);
  }
  if (filters.sourceType) {
    conditions.push("i.sourceType = ?");
    params.push(filters.sourceType);
  }
  if (filters.settlementStatus) {
    conditions.push("i.settlementStatus = ?");
    params.push(filters.settlementStatus);
  }
  if (filters.paymentUniqueId) {
    conditions.push("i.paymentUniqueId = ?");
    params.push(filters.paymentUniqueId);
  }
  if (filters.fromDate) {
    conditions.push("i.incomeDate >= ?");
    params.push(new Date(filters.fromDate));
  }
  if (filters.toDate) {
    conditions.push("i.incomeDate <= ?");
    params.push(new Date(filters.toDate));
  }
  const page = Math.max(1, Number(filters.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(filters.limit) || 20));
  const offset = (page - 1) * limit;
  const where = `WHERE ${conditions.join(" AND ")}`;
  const [countRows] = await db().query(
    `SELECT COUNT(*) AS total
       FROM CompanyIncome i
       JOIN CompanyIncomeType t ON t.companyIncomeTypeUniqueId = i.companyIncomeTypeUniqueId
       ${where}`,
    params,
  );
  const [rows] = await db().query(
    `SELECT i.*, t.incomeTypeKey, t.incomeTypeName
       FROM CompanyIncome i
       JOIN CompanyIncomeType t ON t.companyIncomeTypeUniqueId = i.companyIncomeTypeUniqueId
       ${where}
       ORDER BY i.incomeDate DESC, i.companyIncomeId DESC
       LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );
  return {
    message: "success",
    data: rows,
    pagination: { page, limit, total: Number(countRows?.[0]?.total || 0) },
  };
};

const getJourneySettlementContext = async (journeyUniqueId) => {
  const [rows] = await db().query(
    `SELECT
        j.journeyUniqueId, j.journeyDecisionUniqueId, j.journeyStatusId,
        j.journeyCompletedAt, j.fare,
        jd.driverRequestId, jd.shipperRequestId, jd.shippingCostByDriver,
        dr.userUniqueId AS driverUserUniqueId,
        sr.shippingCost AS shipperShippingCost, sr.shipperRequestUniqueId,
        cbva.assignmentUniqueId, cbva.vehicleUniqueId AS assignedVehicleUniqueId,
        cbr.companyUniqueId AS assignedCompanyUniqueId
       FROM Journey j
       JOIN JourneyDecisions jd ON jd.journeyDecisionUniqueId = j.journeyDecisionUniqueId
       JOIN DriverRequest dr ON dr.driverRequestId = jd.driverRequestId
       JOIN ShipperRequest sr ON sr.shipperRequestId = jd.shipperRequestId
       LEFT JOIN CompanyBidVehicleAssignment cbva
         ON cbva.journeyDecisionUniqueId = jd.journeyDecisionUniqueId
        AND cbva.assignmentDeletedAt IS NULL
       LEFT JOIN CompanyBidRequest cbr
         ON cbr.companyBidRequestUniqueId = cbva.companyBidRequestUniqueId
      WHERE j.journeyUniqueId = ?
      LIMIT 1`,
    [journeyUniqueId],
  );
  return rows?.[0] || null;
};

const getActiveDriverVehicle = async (driverUserUniqueId) => {
  const [rows] = await db().query(
    `SELECT vehicleUniqueId FROM VehicleDriver
      WHERE driverUserUniqueId = ? AND driverLinkStatus = 'active'
        AND vehicleDriverDeletedAt IS NULL
        AND (assignmentEndDate IS NULL OR assignmentEndDate >= NOW())
      ORDER BY assignmentStartDate DESC, vehicleDriverId DESC
      LIMIT 1`,
    [driverUserUniqueId],
  );
  return rows?.[0]?.vehicleUniqueId || null;
};

const getActiveOwnership = async (vehicleUniqueId) => {
  const [rows] = await db().query(
    `SELECT ownerUniqueId, roleId FROM VehicleOwnership
      WHERE vehicleUniqueId = ? AND ownershipEndDate IS NULL
        AND vehicleOwnershipDeletedAt IS NULL
      ORDER BY ownershipStartDate DESC, ownershipId DESC
      LIMIT 1`,
    [vehicleUniqueId],
  );
  return rows?.[0] || null;
};

const getActiveFleetCompany = async (vehicleUniqueId) => {
  const [rows] = await db().query(
    `SELECT companyUniqueId FROM CompanyVehicle
      WHERE vehicleUniqueId = ? AND approvalStatus = 'approved'
        AND fleetAvailabilityStatus = 'active'
        AND companyVehicleDeletedAt IS NULL
      ORDER BY assignmentStartDate DESC, companyVehicleId DESC
      LIMIT 1`,
    [vehicleUniqueId],
  );
  return rows?.[0]?.companyUniqueId || null;
};

const computeCompanyIncome = ({ grossAmount, companyUniqueId, ownership, fleetCompanyUniqueId, assignmentCompanyUniqueId }) => {
  const isOwn =
    ownership &&
    Number(ownership.roleId) === Number(usersRoles.companyRoleId) &&
    ownership.ownerUniqueId === companyUniqueId;
  if (isOwn) {
    return {
      vehicleRelation: "OWN",
      jobSource: assignmentCompanyUniqueId === companyUniqueId ? "COMPANY_ASSIGNED" : "SUPPORTER_DIRECT",
      commissionRatePercent: 100,
      companyIncomeAmount: roundMoney(grossAmount),
      supporterPayoutAmount: roundMoney(0),
      incomeTypeKey: "TRANSPORT_OWN_VEHICLE",
    };
  }

  const isSupporterFleet = !!fleetCompanyUniqueId && fleetCompanyUniqueId === companyUniqueId;
  if (!isSupporterFleet) {
    return null; // not this company's fleet income
  }

  const companyAssigned = assignmentCompanyUniqueId === companyUniqueId;
  const rate = companyAssigned ? 3 : 1.5;
  const companyIncomeAmount = roundMoney((grossAmount * rate) / 100);
  return {
    vehicleRelation: "SUPPORTER",
    jobSource: companyAssigned ? "COMPANY_ASSIGNED" : "SUPPORTER_DIRECT",
    commissionRatePercent: rate,
    companyIncomeAmount,
    supporterPayoutAmount: roundMoney(grossAmount - companyIncomeAmount),
    incomeTypeKey: companyAssigned
      ? "SUPPORTER_COMMISSION_COMPANY_ASSIGNED"
      : "SUPPORTER_COMMISSION_DIRECT",
  };
};

async function recordJourneyCompanyIncome(journeyUniqueId, { actorUserUniqueId } = {}) {
  if (!journeyUniqueId) return { message: "No journeyUniqueId", data: null };
  await ensureCompanyFinanceLookups().catch(() => null);

  const ctx = await getJourneySettlementContext(journeyUniqueId);
  if (!ctx) return { message: "Journey not found for settlement", data: null };

  const vehicleUniqueId =
    ctx.assignedVehicleUniqueId || (await getActiveDriverVehicle(ctx.driverUserUniqueId));
  if (!vehicleUniqueId) {
    logger.warn("Journey company income skipped: no vehicle", { journeyUniqueId });
    return { message: "No vehicle found for journey", data: null };
  }

  const ownership = await getActiveOwnership(vehicleUniqueId);
  const fleetCompanyUniqueId = ctx.assignedCompanyUniqueId || (await getActiveFleetCompany(vehicleUniqueId));
  const companyUniqueId = ctx.assignedCompanyUniqueId || fleetCompanyUniqueId || null;
  if (!companyUniqueId) {
    return { message: "No company context for journey income", data: null };
  }

  const grossAmount = roundMoney(
    ctx.shippingCostByDriver ?? ctx.shipperShippingCost ?? ctx.fare ?? 0,
  );
  if (!(grossAmount > 0)) {
    logger.warn("Journey company income skipped: no gross amount", { journeyUniqueId });
    return { message: "No gross amount for journey", data: null };
  }

  const computed = computeCompanyIncome({
    grossAmount,
    companyUniqueId,
    ownership,
    fleetCompanyUniqueId,
    assignmentCompanyUniqueId: ctx.assignedCompanyUniqueId,
  });
  if (!computed) {
    return { message: "Journey is not company fleet income", data: null };
  }

  const incomeType = await resolveIncomeType(computed.incomeTypeKey);
  const idempotencyKey = `journey:${journeyUniqueId}:company:${companyUniqueId}:income`;
  const [existing] = await db().query(
    `SELECT * FROM CompanyIncome WHERE idempotencyKey = ? LIMIT 1`,
    [idempotencyKey],
  );
  if (existing?.length) {
    return { message: "Company income already recorded", data: existing[0] };
  }

  const record = {
    companyIncomeUniqueId: uuidv4(),
    companyUniqueId,
    companyIncomeTypeUniqueId: incomeType.companyIncomeTypeUniqueId,
    sourceType: "JOURNEY_SETTLEMENT",
    journeyUniqueId: ctx.journeyUniqueId,
    journeyDecisionUniqueId: ctx.journeyDecisionUniqueId,
    assignmentUniqueId: ctx.assignmentUniqueId || null,
    vehicleUniqueId,
    driverUserUniqueId: ctx.driverUserUniqueId || null,
    grossAmount,
    companyIncomeAmount: computed.companyIncomeAmount,
    supporterPayoutAmount: computed.supporterPayoutAmount,
    commissionRatePercent: computed.commissionRatePercent,
    vehicleRelation: computed.vehicleRelation,
    jobSource: computed.jobSource,
    // Accrual at delivery completion — never booked as cash; settle later via
    // settleCompanyIncome() with the actual JourneyPayments.paymentUniqueId.
    settlementStatus: "ACCRUED",
    paymentUniqueId: null,
    settledAt: null,
    settlementReference: null,
    currency: "ETB",
    incomeDate: ctx.journeyCompletedAt || new Date(),
    reference: ctx.shipperRequestUniqueId || null,
    idempotencyKey,
    note: `Auto-settled from journey completion (${computed.vehicleRelation}, ${computed.jobSource})`,
    recordedByUserUniqueId: actorUserUniqueId || null,
    createdAt: currentDate(),
  };

  try {
    await insertData({ tableName: "CompanyIncome", colAndVal: record });
  } catch (error) {
    if (error?.code === "ER_DUP_ENTRY") {
      const [rows] = await db().query(
        `SELECT * FROM CompanyIncome WHERE idempotencyKey = ? LIMIT 1`,
        [idempotencyKey],
      );
      return { message: "Company income already recorded", data: rows?.[0] || null };
    }
    throw error;
  }

  logger.info("Company journey income recorded", {
    journeyUniqueId,
    companyUniqueId,
    vehicleRelation: computed.vehicleRelation,
    jobSource: computed.jobSource,
    commissionRatePercent: computed.commissionRatePercent,
    companyIncomeAmount: computed.companyIncomeAmount,
  });

  return { message: "Company income recorded", data: record };
}

const getCompanyIncomeRow = async (companyIncomeUniqueId) => {
  const [rows] = await db().query(
    `SELECT * FROM CompanyIncome WHERE companyIncomeUniqueId = ? AND deletedAt IS NULL LIMIT 1`,
    [companyIncomeUniqueId],
  );
  return rows?.[0] || null;
};

/**
 * Transition an ACCRUED income row to SETTLED when payment is collected.
 * Links the existing JourneyPayments row instead of inserting a duplicate
 * CompanyIncome record. Idempotent when already SETTLED.
 */
const settleCompanyIncome = async (companyIncomeUniqueId, body = {}, user) => {
  const row = await getCompanyIncomeRow(companyIncomeUniqueId);
  if (!row) throw new AppError("Company income not found", AppError.NOT_FOUND);
  await assertCompanyAccessForUser(user, row.companyUniqueId, {
    requireManager: true,
  });

  if (row.settlementStatus === "SETTLED") {
    return { message: "Company income already settled", data: row };
  }
  if (row.settlementStatus === "REVERSED") {
    throw new AppError("Cannot settle a reversed company income", AppError.BAD_REQUEST);
  }

  const paymentUniqueId = body.paymentUniqueId || row.paymentUniqueId || null;
  const settledAt = body.settledAt
    ? new Date(body.settledAt)
    : new Date();
  const settlementReference =
    body.settlementReference === undefined
      ? row.settlementReference
      : body.settlementReference;

  const [result] = await db().query(
    `UPDATE CompanyIncome
        SET settlementStatus = 'SETTLED',
            paymentUniqueId = ?,
            settledAt = ?,
            settlementReference = ?,
            updatedAt = ?
      WHERE companyIncomeUniqueId = ? AND settlementStatus = 'ACCRUED'`,
    [
      paymentUniqueId,
      settledAt,
      settlementReference || null,
      currentDate(),
      companyIncomeUniqueId,
    ],
  );

  if (!result?.affectedRows) {
    const current = await getCompanyIncomeRow(companyIncomeUniqueId);
    return { message: "Company income already settled", data: current };
  }
  const updated = await getCompanyIncomeRow(companyIncomeUniqueId);
  return { message: "Company income settled", data: updated };
};

/** Mark an accrued/settled income row as REVERSED (e.g. journey voided). */
const reverseCompanyIncome = async (companyIncomeUniqueId, body = {}, user) => {
  const row = await getCompanyIncomeRow(companyIncomeUniqueId);
  if (!row) throw new AppError("Company income not found", AppError.NOT_FOUND);
  await assertCompanyAccessForUser(user, row.companyUniqueId, {
    requireManager: true,
  });

  if (row.settlementStatus === "REVERSED") {
    return { message: "Company income already reversed", data: row };
  }

  const reason = String(body.reason || "Reversed by company finance").trim();
  const note = `[REVERSED] ${reason}`;
  await db().query(
    `UPDATE CompanyIncome
        SET settlementStatus = 'REVERSED',
            updatedAt = ?,
            note = CASE
              WHEN note IS NULL OR note = '' THEN ?
              ELSE CONCAT(note, ' | ', ?)
            END
      WHERE companyIncomeUniqueId = ? AND settlementStatus <> 'REVERSED'`,
    [currentDate(), note, note, companyIncomeUniqueId],
  );
  const updated = await getCompanyIncomeRow(companyIncomeUniqueId);
  return { message: "Company income reversed", data: updated };
};

module.exports = {
  assertCompanyAccessForUser,
  resolveCompanyUniqueIdForUser,
  ensureCompanyFinanceLookups,
  listExpenseTypes,
  listIncomeTypes,
  createExpense,
  listExpenses,
  createManualIncome,
  listIncomes,
  settleCompanyIncome,
  reverseCompanyIncome,
  recordJourneyCompanyIncome,
  computeCompanyIncome,
};
