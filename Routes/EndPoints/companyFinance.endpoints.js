"use strict";

const COMPANY_FINANCE_ENDPOINTS = {
  // Full paths — used by E2E tests to build request URLs
  CREATE_COMPANY_DEPOSIT:
    "/api/finance/company/:companyUniqueId/userDeposit",
  GET_COMPANY_DEPOSITS:
    "/api/finance/company/:companyUniqueId/userDeposit",
  INITIATE_COMPANY_SANTIM_PAY:
    "/api/finance/company/:companyUniqueId/userDeposit/initiateSantimPay",
  INITIATE_COMPANY_YAGOUT_PAY:
    "/api/finance/company/:companyUniqueId/userDeposit/initiateYagoutPay",
  RECONCILE_COMPANY_DEPOSITS:
    "/api/finance/company/:companyUniqueId/userDeposit/reconcile",
  GET_COMPANY_BALANCE:
    "/api/finance/company/:companyUniqueId/userBalance",
  CREATE_COMPANY_SUBSCRIPTION:
    "/api/finance/company/:companyUniqueId/userSubscription",
  GET_COMPANY_SUBSCRIPTIONS:
    "/api/finance/company/:companyUniqueId/userSubscription",
  GET_COMPANY_SUBSCRIPTION_HISTORY:
    "/api/finance/company/:companyUniqueId/userSubscription/history",
  GET_COMPANY_ACCOUNT_STATUS:
    "/api/finance/company/:companyUniqueId/accountStatus",

  // Relative paths — used by the finance leaf router
  ROUTER: {
    CREATE_COMPANY_DEPOSIT: "/:companyUniqueId/userDeposit",
    GET_COMPANY_DEPOSITS: "/:companyUniqueId/userDeposit",
    INITIATE_COMPANY_SANTIM_PAY:
      "/:companyUniqueId/userDeposit/initiateSantimPay",
    INITIATE_COMPANY_YAGOUT_PAY:
      "/:companyUniqueId/userDeposit/initiateYagoutPay",
    RECONCILE_COMPANY_DEPOSITS:
      "/:companyUniqueId/userDeposit/reconcile",
    GET_COMPANY_BALANCE: "/:companyUniqueId/userBalance",
    CREATE_COMPANY_SUBSCRIPTION:
      "/:companyUniqueId/userSubscription",
    GET_COMPANY_SUBSCRIPTIONS: "/:companyUniqueId/userSubscription",
    GET_COMPANY_SUBSCRIPTION_HISTORY:
      "/:companyUniqueId/userSubscription/history",
    GET_COMPANY_ACCOUNT_STATUS: "/:companyUniqueId/accountStatus",
  },

  // Mount prefix — used by finance/index.js
  MOUNT: "/company",
};

module.exports = { COMPANY_FINANCE_ENDPOINTS };
