"use strict";

const Joi = require("joi");
const { PAGINATION } = require("../Utils/Constants");

const companyUniqueId = Joi.string().guid({ version: ["uuidv4"] });
const pagination = {
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number()
    .integer()
    .min(1)
    .max(PAGINATION.MAX_PAGE_SIZE)
    .default(PAGINATION.DEFAULT_PAGE_SIZE),
};

exports.companyStatusCurrentParams = Joi.object({
  companyUniqueId: companyUniqueId.required(),
});

exports.companyStatusCurrentQuery = Joi.object({
  ...pagination,
  companyUniqueId: companyUniqueId.optional(),
  statusName: Joi.string().trim().max(100).optional(),
  search: Joi.string().allow("").optional(),
});

exports.companyStatusHistoryQuery = Joi.object(pagination);
