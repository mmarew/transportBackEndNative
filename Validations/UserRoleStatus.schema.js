const Joi = require("joi");
const { uuidSchema } = require("../Middleware/Validator");
const { PAGINATION } = require("../Utils/Constants");

const USER_ROLE_STATUS_SEARCH_MAX = 100;

// Reject SQL/application wildcard characters in free-text search fields.
const rejectWildcard = (value, helpers) => {
  if (typeof value === "string" && /[*%_]/.test(value)) {
    return helpers.error("string.wildcard");
  }
  return value;
};

const wildcardMessage = "must not contain wildcard characters (*, %, _)";

exports.createUserRoleStatus = Joi.object({
  userUniqueId: uuidSchema.required(),
  roleId: Joi.alternatives().try(Joi.number(), Joi.string()).required(),
  // Check other required fields for status creation
}).unknown(true);

exports.updateUserRoleStatus = Joi.object({
  status: Joi.string().optional(),
  reason: Joi.string().optional().allow(""),
}).unknown(true);

exports.userRoleStatusParams = Joi.object({
  userRoleStatusUniqueId: uuidSchema.optional(),
  userUniqueId: uuidSchema.optional(),
}).unknown(true);

exports.getUserRoleStatusQuery = Joi.object({
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number()
    .integer()
    .min(1)
    .max(PAGINATION.MAX_PAGE_SIZE)
    .default(PAGINATION.DEFAULT_PAGE_SIZE),
  userUniqueId: Joi.alternatives()
    .try(Joi.string().valid("self"), uuidSchema)
    .optional(),
  userRoleId: Joi.alternatives()
    .try(Joi.number(), Joi.string())
    .optional(),
  statusId: Joi.number().integer().optional(),
  userRoleStatusCreatedBy: uuidSchema.optional(),
  userRoleStatusCurrentVersion: Joi.number().integer().optional(),
  roleId: Joi.alternatives().try(Joi.number(), Joi.string()).optional(),
  roleName: Joi.string()
    .trim()
    .max(USER_ROLE_STATUS_SEARCH_MAX)
    .custom(rejectWildcard)
    .messages({ "string.wildcard": `roleName ${wildcardMessage}` })
    .optional()
    .allow(""),
  statusName: Joi.string()
    .trim()
    .max(USER_ROLE_STATUS_SEARCH_MAX)
    .custom(rejectWildcard)
    .messages({ "string.wildcard": `statusName ${wildcardMessage}` })
    .optional()
    .allow(""),
  startDate: Joi.date().iso().optional(),
  endDate: Joi.date().iso().min(Joi.ref("startDate")).optional(),
  includeHistory: Joi.boolean().optional(),
  sortBy: Joi.string()
    .valid(
      "userRoleStatusId",
      "userRoleStatusUniqueId",
      "userRoleStatusCreatedAt",
      "userRoleStatusUpdatedAt",
      "userRoleStatusCurrentVersion",
      "statusId",
      "userRoleId",
      "createdAt",
      "updatedAt",
    )
    .optional(),
  sortOrder: Joi.string().valid("ASC", "DESC", "asc", "desc").optional(),
  search: Joi.string()
    .trim()
    .max(USER_ROLE_STATUS_SEARCH_MAX)
    .custom(rejectWildcard)
    .messages({ "string.wildcard": `search ${wildcardMessage}` })
    .optional()
    .allow(""),
}).unknown(false);
