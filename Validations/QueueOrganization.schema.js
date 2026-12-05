"use strict";
const Joi = require("joi");
const { DOMAIN, PAGINATION } = require("../Utils/Constants");
const { usersRoles } = require("../Utils/ListOfSeedData");
const { uuidSchema } = require("../Middleware/Validator");

// Single source of truth for the org-type enum; mirrors the MySQL ENUM.
const QUEUE_ORGANIZATION_TYPES = DOMAIN.QUEUE_ORGANIZATION_TYPES;

// CWE-20: organization contact numbers are validated on the server, not only
// in the UI. 9-15 digits, with an optional leading + country code and spaces
// or hyphens as separators. This accepts +251912345678, 0912345678 and
// +251 91 234 5678, but rejects letters such as +2519-ASFDASFSAD.
const MIN_PHONE_DIGITS = DOMAIN.PHONE_NUMBER_LENGTH;
const MAX_PHONE_DIGITS = 15; // E.164 maximum

const queueOrganizationPhoneSchema = Joi.string()
  .trim()
  .max(DOMAIN.MAX_PHONE_LENGTH)
  .custom((value, helpers) => {
    if (value === "") return value;
    if (!/^\+?[0-9][0-9\s-]*[0-9]$/.test(value)) {
      return helpers.error("string.pattern.base");
    }
    const digits = value.replace(/[^0-9]/g, "");
    if (digits.length < MIN_PHONE_DIGITS || digits.length > MAX_PHONE_DIGITS) {
      return helpers.error("string.pattern.base");
    }
    return value;
  })
  .optional()
  .allow("", null)
  .messages({
    "string.pattern.base":
      "queueOrganizationPhone must be a valid phone number with 9-15 digits, an optional + country code, and only spaces or hyphens as separators",
  });

/**
 * Schema for POST /api/queueOrganization (create).
 *
 * checkinRadiusKm controls the maximum distance (in km) a driver can be from
 * the organization's latitude/longitude to successfully check in. It is NOT
 * NULLable and defaults to 15 km.
 * - omitted → default 15
 * - integer 1–1000  → driver must be within this many km of the org
 *
 * Requires latitude/longitude to be meaningful — if both are null the radius
 * check is effectively skipped at runtime.
 */
exports.createQueueOrganization = Joi.object({
  queueOrganizationName: Joi.string().max(DOMAIN.MAX_VARCHAR_LENGTH).required(),
  queueOrganizationType: Joi.string()
    .valid(...QUEUE_ORGANIZATION_TYPES)
    .default("other"),
  queueOrganizationPhone: queueOrganizationPhoneSchema,
  queueOrganizationAddress: Joi.string().max(DOMAIN.MAX_COMMENT_LENGTH).optional().allow("", null),
  latitude: Joi.number().min(DOMAIN.LATITUDE_MIN).max(DOMAIN.LATITUDE_MAX).optional().allow(null),
  longitude: Joi.number().min(DOMAIN.LONGITUDE_MIN).max(DOMAIN.LONGITUDE_MAX).optional().allow(null),
  checkinRadiusKm: Joi.number().integer().min(1).max(1000).default(15), // eslint-disable-line no-magic-numbers -- default check-in radius (km)
}).unknown(true);

/**
 * Schema for PATCH /api/queueOrganization/:id (update).
 *
 * checkinRadiusKm can be set or updated at any time (min 1 km). It cannot be
 * nulled — the column is NOT NULL and defaults to 15 km.
 */
exports.updateQueueOrganization = Joi.object({
  queueOrganizationName: Joi.string().max(DOMAIN.MAX_VARCHAR_LENGTH).optional(),
  queueOrganizationType: Joi.string()
    .valid(...QUEUE_ORGANIZATION_TYPES)
    .optional(),
  queueOrganizationPhone: queueOrganizationPhoneSchema,
  queueOrganizationAddress: Joi.string().max(DOMAIN.MAX_COMMENT_LENGTH).optional().allow("", null),
  latitude: Joi.number().min(DOMAIN.LATITUDE_MIN).max(DOMAIN.LATITUDE_MAX).optional().allow(null),
  longitude: Joi.number().min(DOMAIN.LONGITUDE_MIN).max(DOMAIN.LONGITUDE_MAX).optional().allow(null),
  checkinRadiusKm: Joi.number().integer().min(1).max(1000).optional(),
}).unknown(true);

exports.approveQueueOrganization = Joi.object({
  approvalStatus: Joi.string()
    .valid("approved", "rejected", "suspended")
    .required(),
  approvalReason: Joi.string().max(DOMAIN.MAX_COMMENT_LENGTH).optional().allow("", null),
  queueEnabled: Joi.boolean().optional(),
}).unknown(true);

exports.queueOrgParams = Joi.object({
  queueOrganizationUniqueId: uuidSchema.required(),
});

exports.getQueueOrganizationsQuery = Joi.object({
  queueOrganizationUniqueId: uuidSchema.optional(),
  queueOrganizationType: Joi.string()
    .valid(...QUEUE_ORGANIZATION_TYPES)
    .optional(),
  approvalStatus: Joi.string()
    .valid("pending", "approved", "rejected", "suspended")
    .optional(),
  queueEnabled: Joi.boolean().optional(),
  page: Joi.number().integer().min(1).default(1).optional(),
  limit: Joi.number().integer().min(1).max(PAGINATION.MAX_PAGE_SIZE).default(PAGINATION.DEFAULT_PAGE_SIZE).optional(),
}).unknown(true);

exports.addMember = Joi.object({
  userUniqueId: uuidSchema.required(),
  roleId: Joi.number().integer().valid(usersRoles.queueOrgAdminRoleId, usersRoles.queueDispatcherRoleId).required(),
  isActive: Joi.boolean().default(true).optional(),
}).unknown(true);

exports.getMembersQuery = Joi.object({
  roleId: Joi.number().integer().valid(usersRoles.queueOrgAdminRoleId, usersRoles.queueDispatcherRoleId).optional(),
  isActive: Joi.boolean().optional(),
}).unknown(true);

exports.memberLifecycleParams = Joi.object({
  queueOrganizationUniqueId: uuidSchema.required(),
  queueOrganizationMembershipUniqueId: uuidSchema.required(),
});

exports.memberParams = Joi.object({
  queueOrganizationUniqueId: uuidSchema.required(),
  userUniqueId: uuidSchema.required(),
});

exports.userParam = Joi.object({
  userUniqueId: uuidSchema.required(),
});
