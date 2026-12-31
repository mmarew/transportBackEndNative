"use strict";
const Joi = require("joi");
const { uuidSchema } = require("../Middleware/Validator");
const { PAGINATION } = require("../Utils/Constants");
const { dateAfter } = require("./Common.schema");

exports.addMember = Joi.object({
  companyUniqueId: uuidSchema.required(),
  userUniqueId: Joi.alternatives()
    .try(uuidSchema, Joi.string().valid("self"))
    .optional(),
  companyRoleUniqueId: uuidSchema.required(),
  membershipStartDate: Joi.date().iso().required(),
  membershipEndDate: dateAfter(
    "membershipEndDate",
    "membershipStartDate",
    "membershipEndDate must be on or after membershipStartDate",
  )
    .optional()
    .allow(null),
}).unknown(true);

exports.userParam = Joi.object({
  userUniqueId: Joi.alternatives()
    .try(uuidSchema, Joi.string().valid("self"))
    .required(),
});

exports.memberParams = Joi.object({
  membershipUniqueId: uuidSchema.required(),
});

// Partial update (PATCH) — at least one updatable field must be present.
exports.updateMember = Joi.object({
  companyRoleUniqueId: uuidSchema.optional(),
  membershipStartDate: Joi.date().iso().optional(),
  membershipEndDate: dateAfter(
    "membershipEndDate",
    "membershipStartDate",
    "membershipEndDate must be on or after membershipStartDate",
  )
    .optional()
    .allow(null),
})
  .min(1)
  .unknown(false)
  .messages({
    "object.min": "Provide at least one field to update: companyRoleUniqueId, membershipStartDate or membershipEndDate",
    "object.unknown": "Unknown field provided",
  });

exports.getMembersQuery = Joi.object({
  companyUniqueId: uuidSchema.optional(),
  userUniqueId: Joi.alternatives()
    .try(uuidSchema.optional(), Joi.string().valid("self"))
    .optional(),
  companyRoleUniqueId: uuidSchema.optional(),
  // Legacy alias for companyRoleUniqueId.
  membershipRole: uuidSchema.optional(),
  companyRoleName: Joi.string().trim().min(1).optional(),
  // Free-text search over member name, phone number or email.
  search: Joi.string().trim().max(100).optional(),
  membershipStatus: Joi.string().valid("active", "inactive").optional(),
  page: Joi.number().integer().min(1).default(1).optional(),
  limit: Joi.number().integer().min(1).max(PAGINATION.MAX_PAGE_SIZE).default(PAGINATION.DEFAULT_PAGE_SIZE).optional(),
}).unknown(true);
