const Joi = require("joi");
const { uuidSchema } = require("../Middleware/Validator");
const { PAGINATION, DOMAIN } = require("../Utils/Constants");
const {
  requiredTextSchema,
  optionalTextSchema,
} = require("./Common.schema");

// SubscriptionPlan.planName is VARCHAR(100); description is TEXT.
const PLAN_NAME_MAX = 100;

exports.createSubscriptionPlan = Joi.object({
  planName: requiredTextSchema("planName", PLAN_NAME_MAX),
  description: optionalTextSchema("description", DOMAIN.MAX_LONG_TEXT_LENGTH),
  isFree: Joi.boolean().optional(),
  durationInDays: Joi.number().integer().min(1).required(),

  // Add other plan details
}).unknown(true);

exports.updateSubscriptionPlan = Joi.object({
  planName: optionalTextSchema("planName", PLAN_NAME_MAX),
  description: optionalTextSchema("description", DOMAIN.MAX_LONG_TEXT_LENGTH),
  isFree: Joi.boolean().optional(),
  durationInDays: Joi.number().integer().min(1).optional(),
}).unknown(true);

exports.subscriptionPlanParams = Joi.object({
  uniqueId: uuidSchema.required(),
});

exports.getSubscriptionPlansQuery = Joi.object({
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(PAGINATION.MAX_PAGE_SIZE).default(PAGINATION.DEFAULT_PAGE_SIZE),
}).unknown(true);
