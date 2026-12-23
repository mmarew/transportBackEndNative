"use strict";

const Joi = require("joi");
const { uuidSchema } = require("../Middleware/Validator");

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
  note: Joi.string().trim().max(2000).allow("", null).optional(),
}).or("companyExpenseTypeUniqueId", "expenseTypeKey", "expenseType");

exports.listExpensesQuery = listQuery.keys({
  companyExpenseTypeUniqueId: typeRef.optional(),
});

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
}).or("companyIncomeTypeUniqueId", "incomeTypeKey", "incomeType");

exports.listIncomesQuery = listQuery.keys({
  companyIncomeTypeUniqueId: typeRef.optional(),
  sourceType: Joi.string().valid("JOURNEY_SETTLEMENT", "MANUAL").optional(),
  settlementStatus: Joi.string()
    .valid("ACCRUED", "SETTLED", "REVERSED")
    .optional(),
  paymentUniqueId: uuidSchema.optional(),
});

exports.incomeParams = Joi.object({
  companyIncomeUniqueId: uuidSchema.required(),
});

exports.settleIncome = Joi.object({
  paymentUniqueId: uuidSchema.allow(null).optional(),
  settledAt: Joi.date().iso().optional(),
  settlementReference: Joi.string().trim().max(120).allow("", null).optional(),
});

exports.reverseIncome = Joi.object({
  reason: Joi.string().trim().min(2).max(500).required(),
});
