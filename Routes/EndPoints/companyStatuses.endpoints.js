"use strict";

const COMPANY_STATUSES_ENDPOINTS = {
  MOUNT: "/api/admin/companyStatuses",
  CREATE: "/",
  UPDATE: "/:statusUniqueId",
  DELETE: "/:statusUniqueId",
  GET_ALL: "/",
};

module.exports = { COMPANY_STATUSES_ENDPOINTS };
