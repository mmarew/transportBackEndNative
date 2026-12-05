const Joi = require("joi");
const { uuidSchema } = require("../Middleware/Validator");
const { PAGINATION, DOMAIN } = require("../Utils/Constants");
const { requiredTextSchema, optionalTextSchema } = require("./Common.schema");

// BannedUsers.banReason is TEXT. A duration is expressed in whole units; a
// fractional/undefined unit would be ambiguous and is rejected here.
const BAN_REASON_MAX = DOMAIN.MAX_LONG_TEXT_LENGTH;

exports.banUser = Joi.object({
  userRoleUniqueId: uuidSchema.required(),
  reason: requiredTextSchema("reason", BAN_REASON_MAX),
  banDuration: Joi.number().integer().min(0).optional(),
  // Check controller or service for exact fields
}).unknown(true);

exports.updateBan = Joi.object({
  reason: optionalTextSchema("reason", BAN_REASON_MAX),
  isActive: Joi.boolean().optional(),
}).unknown(true);

exports.banParams = Joi.object({
  banUniqueId: uuidSchema.required(),
});

exports.getBannedUsersQuery = Joi.object({
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(PAGINATION.MAX_PAGE_SIZE).default(PAGINATION.DEFAULT_PAGE_SIZE),
  userRoleUniqueId: uuidSchema.optional(),
  banUniqueId: uuidSchema.optional(),
  // and other filters
}).unknown(true);
