"use strict";

const express = require("express");
const router = express.Router();
const controller = require("../../Controllers/VehicleOwnership.controller");
const { validator } = require("../../Middleware/Validator");
const { verifyTokenOfAxios } = require("../../Middleware/VerifyToken");
const {
  ownershipParams,
} = require("../../Validations/VehicleOwnership.schema");
const {
  COMPANY_VEHICLE_OWNERSHIP_ENDPOINTS: EP,
} = require("../EndPoints/companyVehicleOwnership.endpoints");

router.use(verifyTokenOfAxios);

/**
 * @route   DELETE /api/company/vehicleOwnerships/:ownershipUniqueId
 * @desc    Delete a company-owned VehicleOwnership row. The caller must be an
 *          owner/manager of the owning company.
 */
router.delete(
  EP.ROUTER.DELETE_VEHICLE_OWNERSHIP,
  validator(ownershipParams, "params"),
  controller.deleteCompanyVehicleOwnershipController,
);

module.exports = router;
