const Joi = require("joi");
const { PAGINATION, DOMAIN } = require("../Utils/Constants");
const {
  requiredTextSchema,
  optionalTextSchema,
} = require("./Common.schema");

const uuidSchema = Joi.string().pattern(
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
);

const nullTokenSchema = Joi.string().valid("null", "notNull");

// Roles.roleName is VARCHAR(50); roleDescription is VARCHAR(255).
const ROLE_NAME_MAX = 50;
const ROLE_DESCRIPTION_MAX = DOMAIN.MAX_VARCHAR_LENGTH;

exports.createRole = Joi.object({
  roleName: requiredTextSchema("roleName", ROLE_NAME_MAX),
  description: optionalTextSchema("description", ROLE_DESCRIPTION_MAX),
}).unknown(true);

exports.updateRole = Joi.object({
  roleName: optionalTextSchema("roleName", ROLE_NAME_MAX),
  description: optionalTextSchema("description", ROLE_DESCRIPTION_MAX),
}).unknown(true);

exports.roleParams = Joi.object({
  roleUniqueId: uuidSchema.required(),
});

exports.getAllRolesQuery = Joi.object({
  roleId: Joi.number().integer().optional(),
  roleUniqueId: uuidSchema.optional(),
  roleName: Joi.string().optional(),
  roleDescription: Joi.string().optional().allow(""),
  roleCreatedBy: uuidSchema.optional(),
  roleUpdatedBy: uuidSchema.optional(),
  roleDeletedBy: uuidSchema.optional(),
  roleCreatedAt: Joi.date().iso().optional(),
  roleUpdatedAt: Joi.date().iso().optional(),
  roleDeletedAt: Joi.alternatives()
    .try(Joi.date().iso(), nullTokenSchema)
    .optional(),
  page: Joi.number().integer().min(1).default(1).optional(),
  limit: Joi.number().integer().min(1).max(PAGINATION.MAX_PAGE_SIZE).default(30).optional(),
}).unknown(true);
