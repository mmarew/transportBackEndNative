"use strict";

const express = require("express");
const router = express.Router();
const controller = require("../../Controllers/CompanyVehicle.controller");
const schema = require("../../Validations/CompanyVehicle.schema");
const { validator } = require("../../Middleware/Validator");
const { verifyTokenOfAxios } = require("../../Middleware/VerifyToken");
const { COMPANY_VEHICLE_ENDPOINTS: EP } = require("../EndPoints/companyVehicle.endpoints");

router.use(verifyTokenOfAxios);

/**
 * @route   POST /api/company/fleet
 */
router.post(EP.ROUTER.ASSIGN_VEHICLE, validator(schema.assignVehicle), controller.assignVehicle);

/**
 * @route   GET /api/company/fleet
 */
router.get(
  EP.ROUTER.GET_COMPANY_VEHICLES,
  validator(schema.getCompanyVehiclesQuery, "query"),
  controller.getCompanyVehicles,
);

/**
 * @route   PUT /api/company/fleet?userUniqueId=self
 */
router.put(EP.ROUTER.MOVE_VEHICLE, validator(schema.moveVehicle), controller.moveVehicle);

/**
 * @route   PATCH /api/company/fleet/:companyVehicleUniqueId
 * @desc    Partially update a fleet assignment's status and/or dates.
 */
router.patch(
  EP.ROUTER.UPDATE_VEHICLE,
  validator(schema.companyVehicleParams, "params"),
  validator(schema.updateCompanyVehicle),
  controller.updateCompanyVehicle,
);

/**
 * @route   PATCH /api/company/fleet/:companyVehicleUniqueId/approval
 * @desc    Approve or reject a driver-submitted company vehicle link (Owner/Manager only).
 */
/**
 * @route   POST /api/company/fleet/:companyVehicleUniqueId/replace-driver
 * @desc    Replace the driver linked to a fleet vehicle in one transaction.
 *          Owner/Manager/Dispatcher of the company, or a platform admin.
 */
router.post(
  EP.ROUTER.REPLACE_DRIVER,
  validator(schema.companyVehicleParams, "params"),
  validator(schema.replaceFleetDriver),
  controller.replaceFleetDriver,
);

/**
 * @route   PATCH /api/company/fleet/:companyVehicleUniqueId/approval
 */
router.patch(
  EP.ROUTER.APPROVE_OR_REJECT_VEHICLE,
  validator(schema.companyVehicleParams, "params"),
  validator(schema.approveCompanyVehicle),
  controller.updateCompanyVehicleApproval,
);

/**
 * @route   DELETE /api/company/fleet/:companyVehicleUniqueId
 */
router.delete(
  EP.ROUTER.REMOVE_VEHICLE,
  validator(schema.companyVehicleParams, "params"),
  controller.removeVehicle,
);

module.exports = router;
