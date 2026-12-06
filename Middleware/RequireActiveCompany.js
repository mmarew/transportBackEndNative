"use strict";

const AppError = require("../Utils/AppError");
const { syncCompanyStatus } = require("../Services/CompanyStatus.service");

async function requireActiveCompany(req, res, next) {
  try {
    const companyUniqueId =
      req.params?.companyUniqueId || req.body?.companyUniqueId;
    if (!companyUniqueId) {
      throw new AppError("Company ID is required", AppError.BAD_REQUEST);
    }

    const status = await syncCompanyStatus(
      companyUniqueId,
      req.user?.userUniqueId,
    );
    if (status.status !== "active") {
      throw new AppError(
        status.reason || "Company is not active",
        AppError.FORBIDDEN,
      );
    }

    req.companyStatus = status;
    return next();
  } catch (error) {
    return next(error);
  }
}

module.exports = { requireActiveCompany };
