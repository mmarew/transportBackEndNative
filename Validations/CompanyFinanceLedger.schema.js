"use strict";

const Joi = require("joi");
const { uuidSchema } = require("../Middleware/Validator");

const LICENSE_PLATE_MAX = 50;
const DRIVER_SEARCH_MAX = 150;
const typeRef = Joi.alternatives().try(uuidSchema, Joi.string().trim().min(2).max(80));

const listQuery = Joi.object({
  companyUniqueId: uuidSchema.optional(),
  fromDate: Joi.date().iso().optional(),
  toDate: Joi.date().iso().optional(),
  page: Joi.number().integer().min(1).optional(),
  limit: Joi.number().integer().min(1).max(100).optional(),
});

exports.createExpense = Joi.object({
  companyUniqueId: uuidSchema.optional(),
  companyExpenseTypeUniqueId: typeRef.optional(),
  expenseTypeKey: typeRef.optional(),
  expenseType: typeRef.optional(),
  amount: Joi.number().positive().precision(2).required(),
  currency: Joi.string().trim().length(3).uppercase().default("ETB"),
  expenseDate: Joi.date().iso().optional(),
  vehicleUniqueId: uuidSchema.optional(),
  driverUserUniqueId: uuidSchema.optional(),
  journeyUniqueId: uuidSchema.optional(),
  reference: Joi.string().trim().max(120).allow("", null).optional(),
  attachmentUrl: Joi.string().trim().max(1000).allow("", null).optional(),
  accountUniqueId: uuidSchema.allow(null).optional(),
  accountNumber: Joi.string().trim().max(64).allow("", null).optional(),
  note: Joi.string().trim().max(2000).allow("", null).optional(),
}).or("companyExpenseTypeUniqueId", "expenseTypeKey", "expenseType");

exports.listExpensesQuery = listQuery.keys({
  companyExpenseTypeUniqueId: typeRef.optional(),
  journeyUniqueId: uuidSchema.optional(),
  driverUserUniqueId: uuidSchema.optional(),
  vehicleUniqueId: uuidSchema.optional(),
});

exports.expenseParams = Joi.object({
  companyExpenseUniqueId: uuidSchema.required(),
});

exports.updateExpense = Joi.object({
  companyExpenseTypeUniqueId: typeRef.optional(),
  expenseTypeKey: typeRef.optional(),
  expenseType: typeRef.optional(),
  amount: Joi.number().positive().precision(2).optional(),
  currency: Joi.string().trim().length(3).uppercase().optional(),
  expenseDate: Joi.date().iso().optional(),
  vehicleUniqueId: uuidSchema.allow(null).optional(),
  driverUserUniqueId: uuidSchema.allow(null).optional(),
  journeyUniqueId: uuidSchema.allow(null).optional(),
  reference: Joi.string().trim().max(120).allow("", null).optional(),
  attachmentUrl: Joi.string().trim().max(1000).allow("", null).optional(),
  accountUniqueId: uuidSchema.allow(null).optional(),
  accountNumber: Joi.string().trim().max(64).allow("", null).optional(),
  note: Joi.string().trim().max(2000).allow("", null).optional(),
}).min(1);

exports.createIncome = Joi.object({
  companyUniqueId: uuidSchema.optional(),
  companyIncomeTypeUniqueId: typeRef.optional(),
  incomeTypeKey: typeRef.optional(),
  incomeType: typeRef.optional(),
  grossAmount: Joi.number().positive().precision(2).required(),
  companyIncomeAmount: Joi.number().min(0).precision(2).optional(),
  supporterPayoutAmount: Joi.number().min(0).precision(2).allow(null).optional(),
  commissionRatePercent: Joi.number().min(0).max(100).precision(2).allow(null).optional(),
  vehicleRelation: Joi.string().valid("OWN", "SUPPORTER", "UNKNOWN").optional(),
  jobSource: Joi.string()
    .valid("COMPANY_ASSIGNED", "SUPPORTER_DIRECT", "MANUAL", "UNKNOWN")
    .optional(),
  currency: Joi.string().trim().length(3).uppercase().default("ETB"),
  incomeDate: Joi.date().iso().optional(),
  settlementStatus: Joi.string().valid("ACCRUED", "SETTLED").default("SETTLED"),
  paymentUniqueId: uuidSchema.allow(null).optional(),
  settledAt: Joi.date().iso().allow(null).optional(),
  settlementReference: Joi.string().trim().max(120).allow("", null).optional(),
  journeyUniqueId: uuidSchema.optional(),
  journeyDecisionUniqueId: uuidSchema.optional(),
  assignmentUniqueId: uuidSchema.optional(),
  vehicleUniqueId: uuidSchema.optional(),
  driverUserUniqueId: uuidSchema.optional(),
  reference: Joi.string().trim().max(120).allow("", null).optional(),
  idempotencyKey: Joi.string().trim().max(191).allow("", null).optional(),
  note: Joi.string().trim().max(2000).allow("", null).optional(),
  receiptNumber: Joi.string().trim().min(1).max(60).required().messages({
    "any.required": "Receipt number is required",
    "string.empty": "Receipt number is required",
    "string.max": "Receipt number must be 60 characters or less",
  }),
  vatRate: Joi.number().min(0).max(100).precision(2).optional(),
  customerTin: Joi.string()
    .trim()
    .pattern(/^\d{10}$/)
    .allow("", null)
    .optional()
    .messages({ "string.pattern.base": "customerTin must be a 10-digit TIN" }),
  customerName: Joi.string().trim().max(150).allow("", null).optional(),
  accountUniqueId: uuidSchema.allow(null).optional(),
  accountNumber: Joi.string().trim().max(64).allow("", null).optional(),
}).or("companyIncomeTypeUniqueId", "incomeTypeKey", "incomeType");

exports.updateManualIncome = Joi.object({
  companyIncomeTypeUniqueId: typeRef.optional(),
  incomeTypeKey: typeRef.optional(),
  incomeType: typeRef.optional(),
  grossAmount: Joi.number().positive().precision(2).optional(),
  companyIncomeAmount: Joi.number().min(0).precision(2).optional(),
  supporterPayoutAmount: Joi.number().min(0).precision(2).allow(null).optional(),
  commissionRatePercent: Joi.number().min(0).max(100).precision(2).allow(null).optional(),
  vehicleRelation: Joi.string().valid("OWN", "SUPPORTER", "UNKNOWN").optional(),
  jobSource: Joi.string()
    .valid("COMPANY_ASSIGNED", "SUPPORTER_DIRECT", "MANUAL", "UNKNOWN")
    .optional(),
  currency: Joi.string().trim().length(3).uppercase().optional(),
  incomeDate: Joi.date().iso().optional(),
  vehicleUniqueId: uuidSchema.allow(null).optional(),
  driverUserUniqueId: uuidSchema.allow(null).optional(),
  journeyUniqueId: uuidSchema.allow(null).optional(),
  reference: Joi.string().trim().max(120).allow("", null).optional(),
  note: Joi.string().trim().max(2000).allow("", null).optional(),
  accountUniqueId: uuidSchema.allow(null).optional(),
  accountNumber: Joi.string().trim().max(64).allow("", null).optional(),
}).min(1);

exports.listIncomesQuery = listQuery.keys({
  companyIncomeTypeUniqueId: typeRef.optional(),
  sourceType: Joi.string().valid("JOURNEY_SETTLEMENT", "MANUAL").optional(),
  settlementStatus: Joi.string()
    .valid("ACCRUED", "SETTLED", "REVERSED")
    .optional(),
  paymentUniqueId: uuidSchema.optional(),
});

exports.getBalanceQuery = listQuery;
exports.getBalanceHistoryQuery = listQuery.keys({
  sourceType: Joi.string()
    .valid("INCOME", "EXPENSE", "REVERSAL", "OPENING", "TRANSFER")
    .optional(),
});
exports.rebuildBalance = Joi.object({
  companyUniqueId: uuidSchema.required(),
});

exports.incomeParams = Joi.object({
  companyIncomeUniqueId: uuidSchema.required(),
});

exports.settleIncome = Joi.object({
  paymentUniqueId: uuidSchema.allow(null).optional(),
  settledAt: Joi.date().iso().optional(),
  settlementReference: Joi.string().trim().max(120).allow("", null).optional(),
  amount: Joi.number().positive().precision(2).optional(),
  accountUniqueId: uuidSchema.allow(null, "").optional(),
});

exports.supporterPayout = Joi.object({
  paidAt: Joi.date().iso().optional(),
  reference: Joi.string().trim().max(120).allow("", null).optional(),
}).allow({});

exports.reverseIncome = Joi.object({
  reason: Joi.string().trim().min(2).max(500).required(),
});

const commissionJobSources = [
  "COMPANY_ASSIGNED",
  "SUPPORTER_DIRECT",
  "OTHERS",
];

exports.listCommissionsQuery = Joi.object({
  companyUniqueId: uuidSchema.optional(),
  jobSource: Joi.string().valid(...commissionJobSources).optional(),
});

exports.createCommissionRate = Joi.object({
  companyUniqueId: uuidSchema.optional(),
  jobSource: Joi.string().valid(...commissionJobSources).required(),
  commissionRatePercent: Joi.number().min(0).max(100).precision(2).required(),
  effectiveFrom: Joi.date().iso().optional(),
  note: Joi.string().trim().max(500).allow("", null).optional(),
});

exports.commissionParams = Joi.object({
  companyIncomeCommissionUniqueId: uuidSchema.required(),
});

exports.updateCommissionRate = Joi.object({
  jobSource: Joi.string().valid(...commissionJobSources).optional(),
  commissionRatePercent: Joi.number().min(0).max(100).precision(2).optional(),
  isActive: Joi.boolean().optional(),
  note: Joi.string().trim().max(500).allow("", null).optional(),
}).min(1);

exports.listReportsQuery = Joi.object({
  companyUniqueId: uuidSchema.optional(),
  fromDate: Joi.date().iso().optional(),
  toDate: Joi.date().iso().optional(),
  breakdown: Joi.string().valid("byVehicle", "byDriver", "byJourney").optional(),
  vehicleUniqueId: Joi.when("breakdown", {
    is: "byVehicle",
    then: uuidSchema.optional(),
    otherwise: Joi.forbidden(),
  }),
  licensePlate: Joi.when("breakdown", {
    is: "byVehicle",
    then: Joi.string().trim().max(LICENSE_PLATE_MAX).optional(),
    otherwise: Joi.forbidden(),
  }),
  driverUserUniqueId: Joi.when("breakdown", {
    is: "byDriver",
    then: uuidSchema.optional(),
    otherwise: Joi.forbidden(),
  }),
  driverSearch: Joi.when("breakdown", {
    is: "byDriver",
    then: Joi.string().trim().max(DRIVER_SEARCH_MAX).optional(),
    otherwise: Joi.forbidden(),
  }),
  journeyUniqueId: Joi.when("breakdown", {
    is: "byJourney",
    then: uuidSchema.optional(),
    otherwise: Joi.forbidden(),
  }),
});

exports.listAuditLogsQuery = listQuery.keys({
  action: Joi.string().trim().max(80).optional(),
  entityType: Joi.string().trim().max(50).optional(),
});

exports.periodLockQuery = Joi.object({
  companyUniqueId: uuidSchema.optional(),
});

exports.updatePeriodLock = Joi.object({
  companyUniqueId: uuidSchema.optional(),
  lockedThroughDate: Joi.date().iso().allow(null, "").required(),
});

exports.accountsQuery = Joi.object({
  companyUniqueId: uuidSchema.optional(),
});

exports.listInstitutionsQuery = Joi.object({
  type: Joi.string().valid("BANK", "MOBILE_MONEY").optional(),
});

exports.createAccount = Joi.object({
  companyUniqueId: uuidSchema.optional(),
  accountName: Joi.string().trim().min(1).max(100).required(),
  accountNumber: Joi.string().trim().max(64).allow("", null).optional(),
  institutionUniqueId: uuidSchema.allow("", null).optional(),
  accountType: Joi.string()
    .valid("CASH", "BANK", "MOBILE_MONEY", "OTHER")
    .default("CASH"),
  openingBalance: Joi.number().min(0).precision(2).optional(),
  openingDate: Joi.date().iso().optional(),
});

exports.accountParams = Joi.object({
  accountUniqueId: uuidSchema.required(),
});

exports.updateAccount = Joi.object({
  accountName: Joi.string().trim().min(1).max(100).optional(),
  accountNumber: Joi.string().trim().max(64).allow("", null).optional(),
  institutionUniqueId: uuidSchema.allow("", null).optional(),
  accountType: Joi.string()
    .valid("CASH", "BANK", "MOBILE_MONEY", "OTHER")
    .optional(),
  openingBalance: Joi.number().min(0).precision(2).optional(),
  openingDate: Joi.date().iso().optional(),
  isActive: Joi.boolean().optional(),
}).min(1);

exports.listTransfersQuery = listQuery;

exports.createTransfer = Joi.object({
  companyUniqueId: uuidSchema.optional(),
  fromAccountUniqueId: uuidSchema.required(),
  toAccountUniqueId: uuidSchema.required(),
  amount: Joi.number().positive().precision(2).required(),
  transferDate: Joi.date().iso().optional(),
  reference: Joi.string().trim().max(120).allow("", null).optional(),
  note: Joi.string().trim().max(500).allow("", null).optional(),
});
