"use strict";

const RECEIPTS_ENDPOINTS = {
  GENERATE_RECEIPT: "/generate",
  GET_RECEIPTS: "/",
  GET_RECEIPT_BY_ID: "/:jobReciteUniqueId",
  DOWNLOAD_RECEIPT: "/:jobReciteUniqueId/download",
  VOID_RECEIPT: "/:jobReciteUniqueId/void",

  ROUTER: {
    GENERATE_RECEIPT: "/generate",
    GET_RECEIPTS: "/",
    GET_RECEIPT_BY_ID: "/:jobReciteUniqueId",
    DOWNLOAD_RECEIPT: "/:jobReciteUniqueId/download",
    VOID_RECEIPT: "/:jobReciteUniqueId/void",
  },

  MOUNT: "/api/receipts",
};

module.exports = { RECEIPTS_ENDPOINTS };
