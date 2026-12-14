"use strict";
const Joi = require("joi");
const { uuidSchema } = require("../Middleware/Validator");
const { PAGINATION, DOMAIN } = require("../Utils/Constants");
const { moneySchema, dateAfter } = require("./Common.schema");

// ── CompanyBidRequest ─────────────────────────────────────────────────────────

exports.submitBid = Joi.object({
  shipperRequestBatchUniqueId: uuidSchema.required(),
  companyUniqueId: uuidSchema.required(),
  numberOfVehiclesOffered: Joi.number().integer().min(1).optional(),
  vehicleTypeUniqueId: uuidSchema.optional(),
  proposedCostPerVehicle: moneySchema("proposedCostPerVehicle", { min: 0 })
    .positive()
    .required(),
  proposedTotalCost: moneySchema("proposedTotalCost", { min: 0 })
    .optional()
    .allow(null),
  proposedShippingDate: Joi.date().iso().optional().allow(null),
  proposedDeliveryDate: dateAfter(
    "proposedDeliveryDate",
    "proposedShippingDate",
    "proposedDeliveryDate must be on or after proposedShippingDate",
  )
    .optional()
    .allow(null),
  bidNotes: Joi.string().max(DOMAIN.MAX_LONG_TEXT_LENGTH).optional().allow("", null),
}).unknown(true);

exports.updateBidStatus = Joi.object({
  bidStatus: Joi.string()
    .valid(
      "accepted_by_shipper",
      "rejected_by_shipper",
      "cancelled_by_company",
      "expired",
    )
    .required(),
}).unknown(true);

exports.bidParams = Joi.object({
  companyBidRequestUniqueId: uuidSchema.required(),
});

exports.getBidsCountsQuery = Joi.object({
  companyUniqueId: uuidSchema.optional(),
}).unknown(true);

exports.getBidsQuery = Joi.object({
  companyBidRequestUniqueId: uuidSchema.optional(),
  shipperRequestBatchUniqueId: uuidSchema.optional(),
  // Alias for shipperRequestBatchUniqueId — the same id the /shipperRequestBatch
  // list returns (batchUniqueId). Normalized to shipperRequestBatchUniqueId by getBids.
  batchUniqueId: uuidSchema.optional(),
  companyUniqueId: uuidSchema.optional(),
  // Queue-staff (11/12) org context: resolved via active memberships
  // (single-membership auto-resolve; required when a staffer belongs to 2+ orgs).
  queueOrganizationUniqueId: uuidSchema.optional(),
  bidSubmittedByUserUniqueId: uuidSchema.optional(),
  numberOfVehiclesOffered: Joi.number().integer().min(1).optional(),
  vehicleTypeUniqueId: uuidSchema.optional(),
  journeyStatusId: Joi.alternatives()
    .try(Joi.number().integer(), Joi.string())
    .optional(),
  journeyStatusName: Joi.string().optional(),
  bidStatus: Joi.string()
    .valid(
      "submitted",
      "accepted_by_shipper",
      "rejected_by_shipper",
      "cancelled_by_company",
      "expired",
      "completed", // auto-set when all assignments reach a terminal state
    )
    .optional(),
  bidStatusExclude: Joi.string().optional(),
  isCancellationSeenByCompany: Joi.string()
    .valid("not seen by company yet", "seen by company")
    .optional(),
  shipperUserUniqueId: uuidSchema.optional(),
  target: Joi.string()
    .valid("available", "submitted", "summary", "grouped")
    .default("grouped")
    .optional(),
  page: Joi.number().integer().min(1).default(1).optional(),
  limit: Joi.number().integer().min(1).max(PAGINATION.MAX_PAGE_SIZE).default(PAGINATION.DEFAULT_PAGE_SIZE).optional(),
}).unknown(true);
