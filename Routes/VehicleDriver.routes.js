const express = require("express");
const router = express.Router();
const { verifyTokenOfAxios } = require("../Middleware/VerifyToken");
const { requireVehicleDriverAccess } = require("../Middleware/RequireResourceAccess");
const ctrl = require("../Controllers/VehicleDriver.controller");

const { validator } = require("../Middleware/Validator");
const {
  createVehicleDriver,
  updateVehicleDriver,
  deleteVehicleDriver,
  vehicleDriverQuery,
  vehicleDriverParams,
} = require("../Validations/VehicleDriver.schema");
const { VEHICLE_DRIVER_ENDPOINTS } = require("./EndPoints/vehicleDriver.endpoints");

// Create
router.post(
  VEHICLE_DRIVER_ENDPOINTS.CREATE_VEHICLE_DRIVER,
  verifyTokenOfAxios,
  validator(createVehicleDriver),
  requireVehicleDriverAccess(),
  ctrl.createVehicleDriverController,
);

// Consolidated GET with filters + pagination
router.get(
  VEHICLE_DRIVER_ENDPOINTS.GET_ALL_VEHICLE_DRIVERS,
  verifyTokenOfAxios,
  validator(vehicleDriverQuery, "query"),
  requireVehicleDriverAccess(),
  ctrl.getVehicleDriversController,
);

// Update
router.put(
  VEHICLE_DRIVER_ENDPOINTS.UPDATE_VEHICLE_DRIVER,
  verifyTokenOfAxios,
  validator(vehicleDriverParams, "params"),
  validator(updateVehicleDriver),
  requireVehicleDriverAccess(),
  ctrl.updateVehicleDriverController,
);

// Delete
router.delete(
  VEHICLE_DRIVER_ENDPOINTS.DELETE_VEHICLE_DRIVER,
  verifyTokenOfAxios,
  validator(vehicleDriverParams, "params"),
  validator(deleteVehicleDriver),
  requireVehicleDriverAccess(),
  ctrl.deleteVehicleDriverController,
);

module.exports = router;
