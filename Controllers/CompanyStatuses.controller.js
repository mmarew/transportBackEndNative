"use strict";

const companyStatuses = require("../Services/CompanyStatuses.service");
const ServerResponder = require("../Utils/ServerResponder");
const { executeInTransaction } = require("../Utils/DatabaseTransaction");

exports.createCompanyStatus = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      companyStatuses.createCompanyStatus({
        ...req.body,
        user: req.user,
      }),
    );
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.updateCompanyStatus = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      companyStatuses.updateCompanyStatus(req.params.statusUniqueId, {
        ...req.body,
        user: req.user,
      }),
    );
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.deleteCompanyStatus = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      companyStatuses.deleteCompanyStatus(req.params.statusUniqueId, req.user),
    );
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.getCompanyStatuses = async (req, res, next) => {
  try {
    ServerResponder(res, await companyStatuses.getCompanyStatuses(req.query));
  } catch (error) {
    next(error);
  }
};
