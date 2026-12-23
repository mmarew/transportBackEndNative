"use strict";

const express = require("express");
const router = express.Router();
const controller = require("../Controllers/CompanyFinanceLedger.controller");
const { verifyTokenOfAxios } = require("../Middleware/VerifyToken");
const { validator } = require("../Middleware/Validator");
const schema = require("../Validations/CompanyFinanceLedger.schema");
const { COMPANY_FINANCE_LEDGER_ENDPOINTS: EP } = require("./EndPoints/companyFinanceLedger.endpoints");

router.use(verifyTokenOfAxios);

router.get(EP.ROUTER.LIST_EXPENSE_TYPES, controller.listExpenseTypes);
router.get(EP.ROUTER.LIST_INCOME_TYPES, controller.listIncomeTypes);

router.post(
  EP.ROUTER.CREATE_EXPENSE,
  validator(schema.createExpense),
  controller.createExpense,
);
router.get(
  EP.ROUTER.LIST_EXPENSES,
  validator(schema.listExpensesQuery, "query"),
  controller.listExpenses,
);

router.post(
  EP.ROUTER.CREATE_INCOME,
  validator(schema.createIncome),
  controller.createIncome,
);
router.get(
  EP.ROUTER.LIST_INCOMES,
  validator(schema.listIncomesQuery, "query"),
  controller.listIncomes,
);

router.post(
  EP.ROUTER.SETTLE_INCOME,
  validator(schema.incomeParams, "params"),
  validator(schema.settleIncome, "body", { allowEmptyBody: true }),
  controller.settleIncome,
);

router.post(
  EP.ROUTER.REVERSE_INCOME,
  validator(schema.incomeParams, "params"),
  validator(schema.reverseIncome),
  controller.reverseIncome,
);

module.exports = router;
