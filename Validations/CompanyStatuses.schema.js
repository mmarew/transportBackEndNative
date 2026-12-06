"use strict";

const Joi = require("joi");
const { PAGINATION } = require("../Utils/Constants");

const uuid = Joi.string().guid({ version: ["uuidv4"] });

exports.createCompanyStatus = Joi.object({
  statusName: Joi.string().trim().min(1).max(100).required(),
  statusDescription: Joi.string().max(255).allow("", null).optional(),
});

exports.updateCompanyStatus = Joi.object({
  statusName: Joi.string().trim().min(1).max(100).optional(),
  statusDescription: Joi.string().max(255).allow("", null).optional(),
}).min(1);

exports.companyStatusParams = Joi.object({
  statusUniqueId: uuid.required(),
});

exports.getCompanyStatusesQuery = Joi.object({
  statusUniqueId: uuid.optional(),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number()
    .integer()
    .min(1)
    .max(PAGINATION.MAX_PAGE_SIZE)
    .default(PAGINATION.DEFAULT_PAGE_SIZE),
  search: Joi.string().allow("").optional(),
});
