"use strict";

const companyStatusCurrent = require("../Services/CompanyStatusCurrent.service");
const ServerResponder = require("../Utils/ServerResponder");
const { executeInTransaction } = require("../Utils/DatabaseTransaction");

exports.getCompanyStatusCurrentList = async (req, res, next) => {
  try {
    ServerResponder(
      res,
      await companyStatusCurrent.getCompanyStatusCurrentList(req.query),
    );
  } catch (error) {
    next(error);
  }
};

exports.getCompanyStatusCurrent = async (req, res, next) => {
  try {
    ServerResponder(
      res,
      await companyStatusCurrent.getCompanyStatusCurrent(
        req.params.companyUniqueId,
      ),
    );
  } catch (error) {
    next(error);
  }
};

exports.getCompanyStatusHistory = async (req, res, next) => {
  try {
    ServerResponder(
      res,
      await companyStatusCurrent.getCompanyStatusHistory(
        req.params.companyUniqueId,
        req.query,
      ),
    );
  } catch (error) {
    next(error);
  }
};

exports.refreshCompanyStatus = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      companyStatusCurrent.refreshCompanyStatus(
        req.params.companyUniqueId,
        req.user.userUniqueId,
      ),
    );
    ServerResponder(res, {
      message: "Company status refreshed",
      data: result,
    });
  } catch (error) {
    next(error);
  }
};
