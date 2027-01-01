"use strict";

const express = require("express");
const router = express.Router();
const controller = require("../../Controllers/CompanyRole.controller");
const { verifyTokenOfAxios, verifyIfUserIsAdminOrSupperAdmin } = require("../../Middleware/VerifyToken");
const { validator } = require("../../Middleware/Validator");
const {
  createCompanyRole,
  updateCompanyRole,
  companyRoleParams,
  getAllCompanyRolesQuery,
} = require("../../Validations/CompanyRole.schema");
const { COMPANY_ROLE_ENDPOINTS: EP } = require("../EndPoints/companyRole.endpoints");

// All company role routes require a valid token
router.use(verifyTokenOfAxios);

/**
 * @route   POST /api/company/roles
 * @desc    Create a new company role
 * @access  Private
 */
router.post(EP.ROUTER.CREATE_COMPANY_ROLE, verifyIfUserIsAdminOrSupperAdmin, validator(createCompanyRole), controller.createCompanyRole);

/**
 * @route   GET /api/company/roles
 * @desc    Get all available company roles
 * @access  Private
 */
router.get(EP.ROUTER.GET_ALL_COMPANY_ROLES, validator(getAllCompanyRolesQuery, "query"), controller.getCompanyRoles);

/**
 * @route   GET /api/company/roles/:companyRoleUniqueId
 * @desc    Get a specific company role by unique ID
 * @access  Private
 */
router.get(EP.ROUTER.GET_COMPANY_ROLE_BY_UNIQUE_ID, validator(companyRoleParams, "params"), controller.getCompanyRole);

/**
 * @route   PUT /api/company/roles/:companyRoleUniqueId
 * @desc    Update a specific company role by unique ID
 * @access  Private
 */
router.put(EP.ROUTER.UPDATE_COMPANY_ROLE, verifyIfUserIsAdminOrSupperAdmin, validator(companyRoleParams, "params"), validator(updateCompanyRole), controller.updateCompanyRole);

/**
 * @route   DELETE /api/company/roles/:companyRoleUniqueId
 * @desc    Soft-delete a specific company role by unique ID
 * @access  Private
 */
router.delete(EP.ROUTER.DELETE_COMPANY_ROLE, verifyIfUserIsAdminOrSupperAdmin, validator(companyRoleParams, "params"), controller.deleteCompanyRole);

module.exports = router;
