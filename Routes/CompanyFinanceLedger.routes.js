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
router.patch(
  EP.ROUTER.UPDATE_EXPENSE,
  validator(schema.expenseParams, "params"),
  validator(schema.updateExpense),
  controller.updateExpense,
);
router.delete(
  EP.ROUTER.DELETE_EXPENSE,
  validator(schema.expenseParams, "params"),
  controller.deleteExpense,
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
router.patch(
  EP.ROUTER.UPDATE_INCOME,
  validator(schema.incomeParams, "params"),
  validator(schema.updateManualIncome),
  controller.updateManualIncome,
);

router.get(
  EP.ROUTER.GET_BALANCE,
  validator(schema.getBalanceQuery, "query"),
  controller.getBalance,
);

router.get(
  EP.ROUTER.GET_BALANCE_HISTORY,
  validator(schema.getBalanceHistoryQuery, "query"),
  controller.getBalanceHistory,
);
// Backwards-compatible alias for the earlier /balance/daily path.
router.get(
  EP.ROUTER.GET_BALANCE_HISTORY_LEGACY,
  validator(schema.getBalanceHistoryQuery, "query"),
  controller.getBalanceHistory,
);

router.post(
  EP.ROUTER.REBUILD_BALANCE,
  validator(schema.rebuildBalance),
  controller.rebuildBalance,
);

router.post(
  EP.ROUTER.SETTLE_INCOME,
  validator(schema.incomeParams, "params"),
  validator(schema.settleIncome, "body", { allowEmptyBody: true }),
  controller.settleIncome,
);

router.post(
  EP.ROUTER.MARK_SUPPORTER_PAYOUT_PAID,
  validator(schema.incomeParams, "params"),
  validator(schema.supporterPayout, "body", { allowEmptyBody: true }),
  controller.markSupporterPayoutPaid,
);

router.post(
  EP.ROUTER.REVERSE_INCOME,
  validator(schema.incomeParams, "params"),
  validator(schema.reverseIncome),
  controller.reverseIncome,
);

router.get(
  EP.ROUTER.GET_REPORT,
  validator(schema.listReportsQuery, "query"),
  controller.getReport,
);
router.get(
  EP.ROUTER.EXPORT_REPORT,
  validator(schema.listReportsQuery, "query"),
  controller.exportReport,
);

router.get(
  EP.ROUTER.LIST_AUDIT_LOGS,
  validator(schema.listAuditLogsQuery, "query"),
  controller.listAuditLogs,
);
router.get(
  EP.ROUTER.GET_PERIOD_LOCK,
  validator(schema.periodLockQuery, "query"),
  controller.getPeriodLock,
);
router.put(
  EP.ROUTER.UPDATE_PERIOD_LOCK,
  validator(schema.updatePeriodLock),
  controller.updatePeriodLock,
);

router.get(
  EP.ROUTER.LIST_INSTITUTIONS,
  validator(schema.listInstitutionsQuery, "query"),
  controller.listInstitutions,
);
router.get(
  EP.ROUTER.LIST_ACCOUNTS,
  validator(schema.accountsQuery, "query"),
  controller.listAccounts,
);
router.post(
  EP.ROUTER.CREATE_ACCOUNT,
  validator(schema.createAccount),
  controller.createAccount,
);
router.patch(
  EP.ROUTER.UPDATE_ACCOUNT,
  validator(schema.accountParams, "params"),
  validator(schema.updateAccount),
  controller.updateAccount,
);
router.delete(
  EP.ROUTER.DELETE_ACCOUNT,
  validator(schema.accountParams, "params"),
  controller.deleteAccount,
);
router.get(
  EP.ROUTER.LIST_TRANSFERS,
  validator(schema.listTransfersQuery, "query"),
  controller.listTransfers,
);
router.post(
  EP.ROUTER.CREATE_TRANSFER,
  validator(schema.createTransfer),
  controller.createTransfer,
);

router.get(
  EP.ROUTER.LIST_COMMISSIONS,
  validator(schema.listCommissionsQuery, "query"),
  controller.listCommissionRates,
);
router.post(
  EP.ROUTER.CREATE_COMMISSION,
  validator(schema.createCommissionRate),
  controller.createCommissionRate,
);
router.patch(
  EP.ROUTER.UPDATE_COMMISSION,
  validator(schema.commissionParams, "params"),
  validator(schema.updateCommissionRate),
  controller.updateCommissionRate,
);

module.exports = router;
