"use strict";

const Joi = require("joi");
const { uuidSchema } = require("../Middleware/Validator");
const { PAGINATION } = require("../Utils/Constants");

exports.generateReceipt = Joi.object({
  jobSource: Joi.string()
    .valid("PLATFORM_JOURNEY", "OFF_PLATFORM", "MANUAL_INCOME")
    .default("PLATFORM_JOURNEY"),
  journeyUniqueId: Joi.when("jobSource", {
    is: "PLATFORM_JOURNEY",
    then: uuidSchema.required(),
    otherwise: Joi.forbidden(),
  }),
  companyIncomeUniqueId: Joi.when("jobSource", {
    is: "MANUAL_INCOME",
    then: uuidSchema.required(),
    otherwise: Joi.forbidden(),
  }),
  customerName: Joi.when("jobSource", {
    is: "MANUAL_INCOME",
    then: Joi.string().trim().max(150).allow("", null).optional(),
    otherwise: Joi.forbidden(),
  }),
  companyUniqueId: Joi.when("jobSource", {
    is: "OFF_PLATFORM",
    then: uuidSchema.optional(),
    otherwise: Joi.forbidden(),
  }),
  jobCompletedAt: Joi.when("jobSource", {
    is: "OFF_PLATFORM",
    then: Joi.date().iso().required(),
    otherwise: Joi.forbidden(),
  }),
  serviceDescription: Joi.when("jobSource", {
    is: "OFF_PLATFORM",
    then: Joi.string().trim().max(2000).required(),
    otherwise: Joi.forbidden(),
  }),
  shipperPhoneNumber: Joi.when("jobSource", {
    is: "OFF_PLATFORM",
    then: Joi.string()
      .trim()
      .pattern(/^\+?[0-9]{7,20}$/)
      .required(),
    otherwise: Joi.forbidden(),
  }),
  originPlace: Joi.when("jobSource", {
    is: "OFF_PLATFORM",
    then: Joi.string().trim().min(1).max(255).required(),
    otherwise: Joi.forbidden(),
  }),
  destinationPlace: Joi.when("jobSource", {
    is: "OFF_PLATFORM",
    then: Joi.string().trim().max(255).allow("", null).optional(),
    otherwise: Joi.forbidden(),
  }),
  originLatitude: Joi.when("jobSource", {
    is: "OFF_PLATFORM",
    then: Joi.number().min(-90).max(90).precision(8).optional(),
    otherwise: Joi.forbidden(),
  }),
  originLongitude: Joi.when("jobSource", {
    is: "OFF_PLATFORM",
    then: Joi.number().min(-180).max(180).precision(8).optional(),
    otherwise: Joi.forbidden(),
  }),
  destinationLatitude: Joi.when("jobSource", {
    is: "OFF_PLATFORM",
    then: Joi.number().min(-90).max(90).precision(8).optional(),
    otherwise: Joi.forbidden(),
  }),
  destinationLongitude: Joi.when("jobSource", {
    is: "OFF_PLATFORM",
    then: Joi.number().min(-180).max(180).precision(8).optional(),
    otherwise: Joi.forbidden(),
  }),
  amount: Joi.when("jobSource", {
    is: "OFF_PLATFORM",
    then: Joi.number().positive().precision(2).required(),
    otherwise: Joi.forbidden(),
  }),
  driverPhone: Joi.when("jobSource", {
    is: "OFF_PLATFORM",
    then: Joi.string()
      .trim()
      .pattern(/^\+?[0-9]{7,20}$/)
      .required(),
    otherwise: Joi.forbidden(),
  }),
  vehiclePlate: Joi.when("jobSource", {
    is: "OFF_PLATFORM",
    then: Joi.string().trim().max(100).allow("", null).optional(),
    otherwise: Joi.forbidden(),
  }),
  externalJobReference: Joi.when("jobSource", {
    is: "OFF_PLATFORM",
    then: Joi.string().trim().max(100).allow("", null).optional(),
    otherwise: Joi.forbidden(),
  }),
  idempotencyKey: Joi.when("jobSource", {
    is: "OFF_PLATFORM",
    then: Joi.string().trim().max(128).allow("", null).optional(),
    otherwise: Joi.forbidden(),
  }),
  commissionRatePercent: Joi.number().min(0).max(100).precision(2).optional(),
  vatRate: Joi.number().min(0).max(100).precision(2).optional(),
  accountUniqueId: uuidSchema.allow(null, "").optional(),
  receiptNumber: Joi.string().trim().min(1).max(60).required().messages({
    "any.required": "Receipt number is required",
    "string.empty": "Receipt number is required",
    "string.max": "Receipt number must be 60 characters or less",
  }),
  customerTin: Joi.when("jobSource", {
    is: "PLATFORM_JOURNEY",
    then: Joi.string()
      .trim()
      .pattern(/^(shipper_dont_have_tin|\d{10})$/)
      .required()
      .messages({
        "string.pattern.base":
          "customerTin must be a 10-digit TIN or shipper_dont_have_tin",
      }),
    otherwise: Joi.string()
      .trim()
      .pattern(/^\d{10}$/)
      .allow("", null)
      .optional()
      .messages({
        "string.pattern.base": "customerTin must be a 10-digit TIN",
      }),
  }),
})
  .and("originLatitude", "originLongitude")
  .and("destinationLatitude", "destinationLongitude")
  .unknown(false);

exports.receiptParams = Joi.object({
  jobReciteUniqueId: uuidSchema.required(),
}).unknown(false);

exports.listReceiptsQuery = Joi.object({
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number()
    .integer()
    .min(1)
    .max(PAGINATION.MAX_PAGE_SIZE)
    .default(PAGINATION.DEFAULT_PAGE_SIZE),
  receiptStatus: Joi.string()
    .valid(
      "awaiting_company",
      "draft",
      "pending_fiscal",
      "issued",
      "fiscal_failed",
      "voided",
    )
    .optional(),
  jobSource: Joi.string()
    .valid("PLATFORM_JOURNEY", "OFF_PLATFORM", "MANUAL_INCOME")
    .optional(),
  companyUniqueId: uuidSchema.optional(),
  journeyUniqueId: uuidSchema.optional(),
  companyIncomeUniqueId: uuidSchema.optional(),
  fromDate: Joi.date().iso().optional(),
  toDate: Joi.date().iso().optional(),
  sortBy: Joi.string().valid("createdAt", "jobCompletedAt", "issuedAt").optional(),
  sortOrder: Joi.string().valid("ASC", "DESC", "asc", "desc").optional(),
}).unknown(false);

exports.listPendingJourneyReceiptsQuery = Joi.object({
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number()
    .integer()
    .min(1)
    .max(PAGINATION.MAX_PAGE_SIZE)
    .default(PAGINATION.DEFAULT_PAGE_SIZE),
  companyUniqueId: uuidSchema.optional(),
}).unknown(false);

exports.voidReceipt = Joi.object({
  reason: Joi.string().trim().max(255).required(),
}).unknown(false);

exports.updateTaxProfile = Joi.object({
  vatRate: Joi.number().min(0).max(100).precision(2).optional(),
  vatMode: Joi.string().valid("inclusive", "exclusive").optional(),
  defaultCurrency: Joi.string().trim().uppercase().length(3).optional(),
  issuerName: Joi.string().trim().max(255).allow("", null).optional(),
  issuerTin: Joi.string().trim().max(50).allow("", null).optional(),
  issuerVatRegistrationNumber: Joi.string().trim().max(100).allow("", null).optional(),
  issuerAddress: Joi.string().trim().max(500).allow("", null).optional(),
  issuerPhone: Joi.string().trim().max(50).allow("", null).optional(),
})
  .min(1)
  .unknown(false);

exports.eimsVerify = Joi.object({
  irn: Joi.string().trim().min(10).max(128).required(),
}).unknown(false);
