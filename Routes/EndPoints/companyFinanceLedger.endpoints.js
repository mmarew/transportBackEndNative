"use strict";

const COMPANY_FINANCE_LEDGER_ENDPOINTS = {
  MOUNT: "/api/company-finance",
  ROUTER: {
    LIST_EXPENSE_TYPES: "/expense-types",
    LIST_INCOME_TYPES: "/income-types",
    CREATE_EXPENSE: "/expenses",
    LIST_EXPENSES: "/expenses",
    CREATE_INCOME: "/incomes",
    LIST_INCOMES: "/incomes",
    SETTLE_INCOME: "/incomes/:companyIncomeUniqueId/settle",
    REVERSE_INCOME: "/incomes/:companyIncomeUniqueId/reverse",
  },
};

module.exports = { COMPANY_FINANCE_LEDGER_ENDPOINTS };
