"use strict";

const express = require("express");
const router = express.Router();
const controller = require("../Controllers/Receipts.controller");
const { verifyTokenOfAxios } = require("../Middleware/VerifyToken");
const { validator } = require("../Middleware/Validator");
const schema = require("../Validations/Receipts.schema");

router.use(verifyTokenOfAxios);

router.get("/", controller.getTaxProfile);

router.put("/", validator(schema.updateTaxProfile), controller.updateTaxProfile);

module.exports = router;
