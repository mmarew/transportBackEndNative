"use strict";

const RECEIPTS_ENDPOINTS = {
  GENERATE_RECEIPT: "/api/transportCompany/receipts/generate",
  GET_RECEIPTS: "/api/transportCompany/receipts",
  GET_RECEIPT_BY_ID: "/api/transportCompany/receipts/:jobReciteUniqueId",
  DOWNLOAD_RECEIPT: "/api/transportCompany/receipts/:jobReciteUniqueId/download",
  VOID_RECEIPT: "/api/transportCompany/receipts/:jobReciteUniqueId/void",

  ROUTER: {
    GENERATE_RECEIPT: "/generate",
    GET_RECEIPTS: "/",
    GET_RECEIPT_BY_ID: "/:jobReciteUniqueId",
    DOWNLOAD_RECEIPT: "/:jobReciteUniqueId/download",
    VOID_RECEIPT: "/:jobReciteUniqueId/void",
  },

  MOUNT: "/api/transportCompany/receipts",
};

module.exports = { RECEIPTS_ENDPOINTS };
