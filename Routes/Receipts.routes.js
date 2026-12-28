"use strict";

const express = require("express");
const router = express.Router();
const controller = require("../Controllers/Receipts.controller");
const { verifyTokenOfAxios } = require("../Middleware/VerifyToken");
const { validator } = require("../Middleware/Validator");
const schema = require("../Validations/Receipts.schema");
const { RECEIPTS_ENDPOINTS: EP } = require("./EndPoints/receipts.endpoints");

router.use(verifyTokenOfAxios);

router.post(
  EP.ROUTER.GENERATE_RECEIPT,
  validator(schema.generateReceipt),
  controller.generateReceipt,
);

router.get(
  EP.ROUTER.GET_RECEIPTS,
  validator(schema.listReceiptsQuery, "query"),
  controller.listReceipts,
);

router.get(
  EP.ROUTER.DOWNLOAD_RECEIPT,
  validator(schema.receiptParams, "params"),
  controller.downloadReceipt,
);

router.post(
  EP.ROUTER.SUBMIT_RECEIPT_TO_EIMS,
  validator(schema.receiptParams, "params"),
  controller.submitReceiptToEims,
);

router.get(
  EP.ROUTER.GET_RECEIPT_EVENTS,
  validator(schema.receiptParams, "params"),
  controller.getReceiptFiscalEvents,
);

router.get(
  EP.ROUTER.GET_PENDING_JOURNEY_RECEIPTS,
  validator(schema.listPendingJourneyReceiptsQuery, "query"),
  controller.listPendingJourneyReceipts,
);

router.get(EP.ROUTER.GET_TAX_RATES, controller.listTaxRates);

router.get(EP.ROUTER.GET_DRIVER_VEHICLE_PLATE, controller.getDriverVehiclePlate);

router.get(
  EP.ROUTER.SEARCH_DRIVER_VEHICLES,
  controller.searchCompanyDriverVehicles,
);

router.get(
  EP.ROUTER.GET_RECEIPT_BY_ID,
  validator(schema.receiptParams, "params"),
  controller.getReceipt,
);

router.post(
  EP.ROUTER.VOID_RECEIPT,
  validator(schema.receiptParams, "params"),
  validator(schema.voidReceipt),
  controller.voidReceipt,
);

module.exports = router;
