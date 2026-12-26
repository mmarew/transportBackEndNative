"use strict";

const COMPANY_FINANCE_LEDGER_ENDPOINTS = {
  MOUNT: "/api/company-finance",
  ROUTER: {
    LIST_EXPENSE_TYPES: "/expense-types",
    LIST_INCOME_TYPES: "/income-types",
    CREATE_EXPENSE: "/expenses",
    LIST_EXPENSES: "/expenses",
    UPDATE_EXPENSE: "/expenses/:companyExpenseUniqueId",
    DELETE_EXPENSE: "/expenses/:companyExpenseUniqueId",
    CREATE_INCOME: "/incomes",
    LIST_INCOMES: "/incomes",
    UPDATE_INCOME: "/incomes/:companyIncomeUniqueId",
    GET_BALANCE: "/balance",
    GET_BALANCE_HISTORY: "/balance/postings",
    GET_BALANCE_HISTORY_LEGACY: "/balance/daily",
    REBUILD_BALANCE: "/balance/rebuild",
    SETTLE_INCOME: "/incomes/:companyIncomeUniqueId/settle",
    REVERSE_INCOME: "/incomes/:companyIncomeUniqueId/reverse",
    LIST_COMMISSIONS: "/commissions",
    CREATE_COMMISSION: "/commissions",
    UPDATE_COMMISSION: "/commissions/:companyIncomeCommissionUniqueId",
  },
};

module.exports = { COMPANY_FINANCE_LEDGER_ENDPOINTS };
