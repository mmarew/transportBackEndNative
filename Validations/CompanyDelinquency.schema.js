const Joi = require("joi");
const { uuidSchema } = require("../Middleware/Validator");
const { PAGINATION, DOMAIN } = require("../Utils/Constants");
const { optionalTextSchema, requiredTextSchema } = require("./Common.schema");

const DELINQUENCY_DESCRIPTION_MAX = DOMAIN.MAX_LONG_TEXT_LENGTH;
const BAN_REASON_MAX = DOMAIN.MAX_LONG_TEXT_LENGTH;

// POST /api/admin/company-delinquency
exports.createCompanyDelinquency = Joi.object({
  companyUniqueId:          uuidSchema.required(),
  delinquencyTypeUniqueId:  uuidSchema.required(),
  delinquencyDescription:   optionalTextSchema(
    "delinquencyDescription",
    DELINQUENCY_DESCRIPTION_MAX,
  ),
  journeyDecisionUniqueId:  uuidSchema.optional(),
  companyBidRequestUniqueId: uuidSchema.optional(),
  skipDuplicateCheck:       Joi.boolean().optional(),
}).unknown(true);

// GET /api/admin/company-delinquency (query)
exports.getCompanyDelinquenciesQuery = Joi.object({
  companyUniqueId:            uuidSchema.optional(),
  companyDelinquencyUniqueId: uuidSchema.optional(),
  delinquencyTypeUniqueId:    uuidSchema.optional(),
  delinquencySeverity:        Joi.string().valid("LOW","MEDIUM","HIGH","CRITICAL").optional(),
  journeyDecisionUniqueId:    uuidSchema.optional(),
  companyBidRequestUniqueId:  uuidSchema.optional(),
  startDate:                  Joi.string().optional(),
  endDate:                    Joi.string().optional(),
  page:                       Joi.number().integer().min(1).optional(),
  limit:                      Joi.number().integer().min(1).max(PAGINATION.MAX_PAGE_SIZE).optional(),
  sortBy:                     Joi.string().optional(),
  sortOrder:                  Joi.string().valid("ASC","DESC").optional(),
}).unknown(true);

// Params: /:companyDelinquencyUniqueId
exports.companyDelinquencyParams = Joi.object({
  companyDelinquencyUniqueId: uuidSchema.required(),
});

// GET /api/company/delinquency/pending (query)
exports.pendingDelinquenciesQuery = Joi.object({
  companyUniqueId: uuidSchema.required(),
  page:  Joi.number().integer().min(1).optional(),
  limit: Joi.number().integer().min(1).max(PAGINATION.MAX_PAGE_SIZE).optional(),
}).unknown(true);

// POST /api/admin/company-ban
exports.banCompany = Joi.object({
  companyUniqueId:              uuidSchema.required(),
  companyDelinquencyUniqueId:   uuidSchema.required(),
  banReason:                    requiredTextSchema("banReason", BAN_REASON_MAX),
  banDurationDays:              Joi.number().integer().min(1).required(),
}).unknown(true);

// GET /api/admin/company-ban (query)
exports.getCompanyBansQuery = Joi.object({
  companyUniqueId:   uuidSchema.optional(),
  companyBanUniqueId: uuidSchema.optional(),
  isActive:          Joi.alternatives().try(Joi.boolean(), Joi.string().valid("true","false")).optional(),
  startDate:         Joi.string().optional(),
  endDate:           Joi.string().optional(),
  page:              Joi.number().integer().min(1).optional(),
  limit:             Joi.number().integer().min(1).max(PAGINATION.MAX_PAGE_SIZE).optional(),
  sortOrder:         Joi.string().valid("ASC","DESC").optional(),
}).unknown(true);

// Params: /:companyBanUniqueId
exports.companyBanParams = Joi.object({
  companyBanUniqueId: uuidSchema.required(),
});
