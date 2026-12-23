"use strict";

const express = require("express");
const router = express.Router();
const controller = require("../Controllers/Receipts.controller");
const { verifyTokenOfAxios } = require("../Middleware/VerifyToken");
const { verifyAdminsIdentity } = require("../Middleware/VerifyUsersIdentity");
const { validator } = require("../Middleware/Validator");
const schema = require("../Validations/Receipts.schema");

router.use(verifyTokenOfAxios, verifyAdminsIdentity);

router.get("/", controller.getTaxProfile);
router.put("/", validator(schema.updateTaxProfile), controller.updateTaxProfile);
router.get("/eims-status", async (req, res, next) => {
  try {
    const { getEimsStatus } = require("../Services/Receipts/eimsSubmission.service");
    const result = await getEimsStatus();
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
});
router.post(
  "/eims-verify",
  validator(schema.eimsVerify),
  controller.verifyReceiptInEims,
);

module.exports = router;
