const Joi = require("joi");
const { uuidSchema } = require("../Middleware/Validator");
const { PAGINATION, DOMAIN } = require("../Utils/Constants");

exports.companyParams = Joi.object({
  companyUniqueId: uuidSchema.required(),
}).unknown(false);

exports.createCompanyDeposit = Joi.object({
  depositAmount: Joi.number().positive().required(),
  depositSourceUniqueId: uuidSchema.optional(),
  accountUniqueId: uuidSchema.required(),
  depositURL: Joi.string().uri({ scheme: ["http", "https"] }).required(),
  externalTransactionId: Joi.string().trim().max(255).optional().allow(null, ""),
  depositTime: Joi.date().iso().optional(),
}).unknown(false);

exports.initiateCompanySantimPay = Joi.object({
  depositAmount: Joi.number().min(DOMAIN.MIN_SANTIMPAY_DEPOSIT).required(),
  phoneNumber: Joi.string().trim().max(20).optional().allow(""),
}).unknown(false);

exports.initiateCompanyYagoutPay = Joi.object({
  depositAmount: Joi.number().min(DOMAIN.MIN_YAGOUTPAY_DEPOSIT).required(),
  phoneNumber: Joi.string().trim().max(20).optional().allow(""),
  description: Joi.string().trim().max(500).optional().allow(""),
}).unknown(false);

exports.createCompanySubscription = Joi.object({
  subscriptionPlanPricingUniqueId: uuidSchema.required(),
}).unknown(false);

exports.companyListQuery = Joi.object({
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number()
    .integer()
    .min(1)
    .max(PAGINATION.MAX_PAGE_SIZE)
    .default(PAGINATION.DEFAULT_PAGE_SIZE),
  depositStatus: Joi.string().optional(),
  isActive: Joi.boolean().optional(),
  fromDate: Joi.date().iso().optional(),
  toDate: Joi.date().iso().optional(),
  sortBy: Joi.string().optional(),
  sortOrder: Joi.string().valid("ASC", "DESC", "asc", "desc").optional(),
}).unknown(true);
