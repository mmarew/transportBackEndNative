"use strict";

const COMPANY_STATUS_CURRENT_ENDPOINTS = {
  MOUNT: "/api/admin/companyStatusCurrent",
  LIST: "/",
  GET: "/:companyUniqueId",
  HISTORY: "/:companyUniqueId/history",
  REFRESH: "/:companyUniqueId/refresh",
};

module.exports = { COMPANY_STATUS_CURRENT_ENDPOINTS };
