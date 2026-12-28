"use strict";

const ServerResponder = require("../Utils/ServerResponder");
const { executeInTransaction } = require("../Utils/DatabaseTransaction");
const companyFinance = require("../Services/CompanyFinance/companyFinance.service");
const companyFinanceReports = require("../Services/CompanyFinance/companyFinanceReports.service");
const companyFinanceControl = require("../Services/CompanyFinance/companyFinanceControl.service");
const companyFinanceAccounts = require("../Services/CompanyFinance/companyFinanceAccounts.service");

exports.listExpenseTypes = async (req, res, next) => {
  try {
    ServerResponder(res, await companyFinance.listExpenseTypes());
  } catch (error) {
    next(error);
  }
};

exports.listIncomeTypes = async (req, res, next) => {
  try {
    ServerResponder(res, await companyFinance.listIncomeTypes());
  } catch (error) {
    next(error);
  }
};

exports.createExpense = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      companyFinance.createExpense(req.body, req.user),
    );
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.listExpenses = async (req, res, next) => {
  try {
    ServerResponder(res, await companyFinance.listExpenses(req.query, req.user));
  } catch (error) {
    next(error);
  }
};

exports.createIncome = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      companyFinance.createManualIncome(req.body, req.user),
    );
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.updateExpense = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      companyFinance.updateExpense(
        req.params.companyExpenseUniqueId,
        req.body,
        req.user,
      ),
    );
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.deleteExpense = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      companyFinance.deleteExpense(req.params.companyExpenseUniqueId, req.user),
    );
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.updateManualIncome = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      companyFinance.updateManualIncome(
        req.params.companyIncomeUniqueId,
        req.body,
        req.user,
      ),
    );
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.listIncomes = async (req, res, next) => {
  try {
    ServerResponder(res, await companyFinance.listIncomes(req.query, req.user));
  } catch (error) {
    next(error);
  }
};

exports.getBalance = async (req, res, next) => {
  try {
    ServerResponder(res, await companyFinance.getCompanyLedgerBalance(req.query, req.user));
  } catch (error) {
    next(error);
  }
};

exports.getBalanceHistory = async (req, res, next) => {
  try {
    ServerResponder(res, await companyFinance.getCompanyBalanceHistory(req.query, req.user));
  } catch (error) {
    next(error);
  }
};

exports.rebuildBalance = async (req, res, next) => {
  try {
    companyFinance.assertSystemAdmin(req.user);
    const balance = await executeInTransaction(() =>
      companyFinance.rebuildCompanyBalancePostings(req.body.companyUniqueId),
    );
    ServerResponder(res, { message: "Company balance postings rebuilt", data: balance });
  } catch (error) {
    next(error);
  }
};

exports.settleIncome = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      companyFinance.settleCompanyIncome(
        req.params.companyIncomeUniqueId,
        req.body,
        req.user,
      ),
    );
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.listCommissionRates = async (req, res, next) => {
  try {
    ServerResponder(
      res,
      await companyFinance.listCommissionRates(req.query, req.user),
    );
  } catch (error) {
    next(error);
  }
};

exports.createCommissionRate = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      companyFinance.createCommissionRate(req.body, req.user),
    );
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.updateCommissionRate = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      companyFinance.updateCommissionRate(
        req.params.companyIncomeCommissionUniqueId,
        req.body,
        req.user,
      ),
    );
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.markSupporterPayoutPaid = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      companyFinance.markSupporterPayoutPaid(
        req.params.companyIncomeUniqueId,
        req.body,
        req.user,
      ),
    );
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.getReport = async (req, res, next) => {
  try {
    ServerResponder(
      res,
      await companyFinanceReports.getFinanceReports(req.query, req.user),
    );
  } catch (error) {
    next(error);
  }
};

exports.exportReport = async (req, res, next) => {
  try {
    const { filename, csv } = await companyFinanceReports.exportFinanceReportCsv(
      req.query,
      req.user,
    );
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.send(csv);
  } catch (error) {
    next(error);
  }
};

exports.listAuditLogs = async (req, res, next) => {
  try {
    ServerResponder(
      res,
      await companyFinanceControl.listFinanceAuditLogs(req.query, req.user),
    );
  } catch (error) {
    next(error);
  }
};

exports.getPeriodLock = async (req, res, next) => {
  try {
    ServerResponder(
      res,
      await companyFinanceControl.getPeriodLock(req.query, req.user),
    );
  } catch (error) {
    next(error);
  }
};

exports.updatePeriodLock = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      companyFinanceControl.setPeriodLock(req.body, req.user),
    );
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.listInstitutions = async (req, res, next) => {
  try {
    ServerResponder(
      res,
      await companyFinanceAccounts.listInstitutions(req.query),
    );
  } catch (error) {
    next(error);
  }
};

exports.listAccounts = async (req, res, next) => {
  try {
    ServerResponder(
      res,
      await companyFinanceAccounts.listAccounts(req.query, req.user),
    );
  } catch (error) {
    next(error);
  }
};

exports.createAccount = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      companyFinanceAccounts.createAccount(req.body, req.user),
    );
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.updateAccount = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      companyFinanceAccounts.updateAccount(
        req.params.accountUniqueId,
        req.body,
        req.user,
      ),
    );
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.deleteAccount = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      companyFinanceAccounts.deleteAccount(req.params.accountUniqueId, req.user),
    );
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.listTransfers = async (req, res, next) => {
  try {
    ServerResponder(
      res,
      await companyFinanceAccounts.listTransfers(req.query, req.user),
    );
  } catch (error) {
    next(error);
  }
};

exports.createTransfer = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      companyFinanceAccounts.createTransfer(req.body, req.user),
    );
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.reverseIncome = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      companyFinance.reverseCompanyIncome(
        req.params.companyIncomeUniqueId,
        req.body,
        req.user,
      ),
    );
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};
