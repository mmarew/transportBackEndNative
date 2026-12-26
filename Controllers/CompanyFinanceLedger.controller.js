"use strict";

const ServerResponder = require("../Utils/ServerResponder");
const { executeInTransaction } = require("../Utils/DatabaseTransaction");
const companyFinance = require("../Services/CompanyFinance/companyFinance.service");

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
