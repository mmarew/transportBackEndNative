"use strict";

const express = require("express");
const controller = require("../Controllers/CompanyStatuses.controller");
const schema = require("../Validations/CompanyStatuses.schema");
const { validator } = require("../Middleware/Validator");
const {
  verifyTokenOfAxios,
  verifyIfUserIsAdminOrSupperAdmin,
} = require("../Middleware/VerifyToken");
const {
  COMPANY_STATUSES_ENDPOINTS: EP,
} = require("./EndPoints/companyStatuses.endpoints");

const router = express.Router();
router.use(verifyTokenOfAxios, verifyIfUserIsAdminOrSupperAdmin);

router.post(
  EP.CREATE,
  validator(schema.createCompanyStatus),
  controller.createCompanyStatus,
);
router.put(
  EP.UPDATE,
  validator(schema.companyStatusParams, "params"),
  validator(schema.updateCompanyStatus),
  controller.updateCompanyStatus,
);
router.delete(
  EP.DELETE,
  validator(schema.companyStatusParams, "params"),
  controller.deleteCompanyStatus,
);
router.get(
  EP.GET_ALL,
  validator(schema.getCompanyStatusesQuery, "query"),
  controller.getCompanyStatuses,
);

module.exports = router;
