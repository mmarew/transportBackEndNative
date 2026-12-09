"use strict";

const express = require("express");
const router = express.Router();
const controller = require("../../Controllers/CompanyFinance.controller");
const { verifyTokenOfAxios } = require("../../Middleware/VerifyToken");
const { validator } = require("../../Middleware/Validator");
const {
  requireYagoutPayEnabled,
} = require("../../Middleware/RequireYagoutPayEnabled");
const schema = require("../../Validations/CompanyFinance.schema");
const {
  COMPANY_FINANCE_ENDPOINTS: EP,
} = require("../EndPoints/companyFinance.endpoints");

// Every company finance route requires an authenticated member of the company.
router.use(verifyTokenOfAxios);

router.post(
  EP.ROUTER.CREATE_COMPANY_DEPOSIT,
  validator(schema.companyParams, "params"),
  validator(schema.createCompanyDeposit),
  controller.createCompanyDeposit,
);

router.get(
  EP.ROUTER.GET_COMPANY_DEPOSITS,
  validator(schema.companyParams, "params"),
  validator(schema.companyListQuery, "query"),
  controller.getCompanyDeposits,
);

router.post(
  EP.ROUTER.INITIATE_COMPANY_SANTIM_PAY,
  validator(schema.companyParams, "params"),
  validator(schema.initiateCompanySantimPay),
  controller.initiateCompanySantimPay,
);

// Switched off for now (YAGOUTPAY_ENABLED unset): SantimPay is the live rail.
router.post(
  EP.ROUTER.INITIATE_COMPANY_YAGOUT_PAY,
  requireYagoutPayEnabled,
  validator(schema.companyParams, "params"),
  validator(schema.initiateCompanyYagoutPay),
  controller.initiateCompanyYagoutPay,
);

// On-demand reconciliation for a hosted checkout whose webhook never arrived
// (for example the payer cancelled the USSD prompt). Only terminal gateway
// results are applied, and the lookup is scoped to the company in the URL.
router.post(
  EP.ROUTER.RECONCILE_COMPANY_DEPOSITS,
  validator(schema.companyParams, "params"),
  validator(schema.reconcileCompanyDeposits, "body", { allowEmptyBody: true }),
  controller.reconcileCompanyDeposits,
);

router.get(
  EP.ROUTER.GET_COMPANY_BALANCE,
  validator(schema.companyParams, "params"),
  validator(schema.companyListQuery, "query"),
  controller.getCompanyBalance,
);

router.post(
  EP.ROUTER.CREATE_COMPANY_SUBSCRIPTION,
  validator(schema.companyParams, "params"),
  validator(schema.createCompanySubscription),
  controller.createCompanySubscription,
);

router.get(
  EP.ROUTER.GET_COMPANY_ACCOUNT_STATUS,
  validator(schema.companyParams, "params"),
  controller.getCompanyAccountStatus,
);

router.get(
  EP.ROUTER.GET_COMPANY_SUBSCRIPTIONS,
  validator(schema.companyParams, "params"),
  validator(schema.companyListQuery, "query"),
  controller.getCompanySubscriptions,
);

router.get(
  EP.ROUTER.GET_COMPANY_SUBSCRIPTION_HISTORY,
  validator(schema.companyParams, "params"),
  validator(schema.companyListQuery, "query"),
  controller.getCompanySubscriptionHistory,
);

module.exports = router;
