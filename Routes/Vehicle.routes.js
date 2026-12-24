const express = require("express");
const router = express.Router();
const {
  createVehicleController,
  updateVehicleController,
  assignVehicleCompanyController,
  deleteVehicleController,
  getVehiclesController,
} = require("../Controllers/Vehicle.controller");

const { verifyTokenOfAxios } = require("../Middleware/VerifyToken");

const { validator } = require("../Middleware/Validator");
const {
  createVehicle,
  updateVehicle,
  assignVehicleCompany,
  vehicleUniqueIdParam,
  driverUserUniqueIdParam,
  getVehiclesQuery,
} = require("../Validations/Vehicle.schema");
const { VEHICLE_ENDPOINTS } = require("./EndPoints/vehicle.endpoints");

router.post(
  VEHICLE_ENDPOINTS.CREATE_VEHICLE,
  verifyTokenOfAxios,
  validator(driverUserUniqueIdParam, "params"),
  validator(createVehicle),
  createVehicleController,
);

// Consolidated GET with filters & pagination
router.get(
  VEHICLE_ENDPOINTS.GET_ALL_VEHICLES,
  verifyTokenOfAxios,
  validator(getVehiclesQuery, "query"),
  getVehiclesController,
);

// Update vehicle
router.put(
  VEHICLE_ENDPOINTS.UPDATE_VEHICLE,
  verifyTokenOfAxios,
  validator(vehicleUniqueIdParam, "params"),
  validator(updateVehicle),
  updateVehicleController,
);

// Driver chooses or changes company fleet for an existing vehicle (pending approval)
router.put(
  VEHICLE_ENDPOINTS.UPDATE_VEHICLE_COMPANY,
  verifyTokenOfAxios,
  validator(vehicleUniqueIdParam, "params"),
  validator(assignVehicleCompany),
  assignVehicleCompanyController,
);

router.delete(
  VEHICLE_ENDPOINTS.DELETE_VEHICLE,
  verifyTokenOfAxios,
  validator(vehicleUniqueIdParam, "params"),
  deleteVehicleController,
); 

module.exports = router;
