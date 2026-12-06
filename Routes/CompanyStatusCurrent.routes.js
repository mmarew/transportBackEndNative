"use strict";

const express = require("express");
const controller = require("../Controllers/CompanyStatusCurrent.controller");
const schema = require("../Validations/CompanyStatusCurrent.schema");
const { validator } = require("../Middleware/Validator");
const {
  verifyTokenOfAxios,
  verifyIfUserIsAdminOrSupperAdmin,
} = require("../Middleware/VerifyToken");
const {
  COMPANY_STATUS_CURRENT_ENDPOINTS: EP,
} = require("./EndPoints/companyStatusCurrent.endpoints");

const router = express.Router();
router.use(verifyTokenOfAxios, verifyIfUserIsAdminOrSupperAdmin);

router.get(
  EP.LIST,
  validator(schema.companyStatusCurrentQuery, "query"),
  controller.getCompanyStatusCurrentList,
);
router.get(
  EP.HISTORY,
  validator(schema.companyStatusCurrentParams, "params"),
  validator(schema.companyStatusHistoryQuery, "query"),
  controller.getCompanyStatusHistory,
);
router.get(
  EP.GET,
  validator(schema.companyStatusCurrentParams, "params"),
  controller.getCompanyStatusCurrent,
);
router.post(
  EP.REFRESH,
  validator(schema.companyStatusCurrentParams, "params"),
  controller.refreshCompanyStatus,
);

module.exports = router;
