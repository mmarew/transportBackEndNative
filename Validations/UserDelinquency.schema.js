const Joi = require("joi");
const { uuidSchema } = require("../Middleware/Validator");
const { DOMAIN } = require("../Utils/Constants");
const { optionalTextSchema } = require("./Common.schema");

const DELINQUENCY_DESCRIPTION_MAX = DOMAIN.MAX_LONG_TEXT_LENGTH;

exports.createUserDelinquency = Joi.object({
  userUniqueId: uuidSchema.required(),
  delinquencyTypeUniqueId: uuidSchema.required(),
  roleId: Joi.number().required(),
  delinquencyDescription: optionalTextSchema(
    "delinquencyDescription",
    DELINQUENCY_DESCRIPTION_MAX,
  ),
  journeyDecisionUniqueId: uuidSchema.optional(),
  isDelinquencySeenByAdmin: Joi.boolean().optional(),
  // When provided, the linked delivery confirmation is auto-disputed (status → DISPUTED).
  // Works for any status: PENDING → DISPUTED, CONFIRMED → DISPUTED, or idempotent if already DISPUTED.
  deliveryConfirmationUniqueId: uuidSchema.optional(),
}).unknown(true);

exports.userDelinquencyParams = Joi.object({
  userDelinquencyUniqueId: uuidSchema.required(),
});

exports.userRoleParams = Joi.object({
  userUniqueId: uuidSchema.required(),
  roleId: Joi.number().required(),
});

exports.updateDelinquencyBody = Joi.object({
  delinquencyDescription: optionalTextSchema(
    "delinquencyDescription",
    DELINQUENCY_DESCRIPTION_MAX,
  ),
  delinquencySeverity: Joi.string().valid("LOW", "MEDIUM", "HIGH", "CRITICAL").optional(),
  delinquencyPoints: Joi.number().integer().min(0).optional(),
  isDelinquencySeenByAdmin: Joi.boolean().optional(),
  responseDeadline: Joi.date().iso().optional(),
}).min(1); // at least one field required
