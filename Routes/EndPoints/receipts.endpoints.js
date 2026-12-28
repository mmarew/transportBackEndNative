"use strict";

const RECEIPTS_ENDPOINTS = {
  GENERATE_RECEIPT: "/api/transportCompany/receipts/generate",
  GET_RECEIPTS: "/api/transportCompany/receipts",
  GET_PENDING_JOURNEY_RECEIPTS: "/api/transportCompany/receipts/pending-journeys",
  GET_TAX_RATES: "/api/transportCompany/receipts/tax-rates",
  GET_DRIVER_VEHICLE_PLATE: "/api/transportCompany/receipts/driver-vehicle",
  SEARCH_DRIVER_VEHICLES: "/api/transportCompany/receipts/driver-vehicles/search",
  GET_RECEIPT_BY_ID: "/api/transportCompany/receipts/:jobReciteUniqueId",
  DOWNLOAD_RECEIPT: "/api/transportCompany/receipts/:jobReciteUniqueId/download",
  SUBMIT_RECEIPT_TO_EIMS: "/api/transportCompany/receipts/:jobReciteUniqueId/submit-eims",
  GET_RECEIPT_EVENTS: "/api/transportCompany/receipts/:jobReciteUniqueId/events",
  VOID_RECEIPT: "/api/transportCompany/receipts/:jobReciteUniqueId/void",

  ROUTER: {
    GENERATE_RECEIPT: "/generate",
    GET_RECEIPTS: "/",
    GET_PENDING_JOURNEY_RECEIPTS: "/pending-journeys",
    GET_TAX_RATES: "/tax-rates",
    GET_DRIVER_VEHICLE_PLATE: "/driver-vehicle",
    SEARCH_DRIVER_VEHICLES: "/driver-vehicles/search",
    GET_RECEIPT_BY_ID: "/:jobReciteUniqueId",
    DOWNLOAD_RECEIPT: "/:jobReciteUniqueId/download",
    SUBMIT_RECEIPT_TO_EIMS: "/:jobReciteUniqueId/submit-eims",
    GET_RECEIPT_EVENTS: "/:jobReciteUniqueId/events",
    VOID_RECEIPT: "/:jobReciteUniqueId/void",
  },

  MOUNT: "/api/transportCompany/receipts",
};

module.exports = { RECEIPTS_ENDPOINTS };
