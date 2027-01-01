// routes/vehicleStatusType.routes.js
const express = require("express");
const router = express.Router();
const vehicleStatusTypeController = require("../Controllers/VehicleStatusType.controller");
const { verifyTokenOfAxios, verifyIfUserIsAdminOrSupperAdmin } = require("../Middleware/VerifyToken");
const { validator } = require("../Middleware/Validator");

const {
  createVehicleStatusType,
  updateVehicleStatusType,
  vehicleStatusTypeParams,
  vehicleStatusTypeQuery,
} = require("../Validations/VehicleStatusType.schema");
const { VEHICLE_STATUS_TYPE_ENDPOINTS } = require("./EndPoints/vehicleStatusType.endpoints");

// Define routes for CRUD operations
router.post(
  VEHICLE_STATUS_TYPE_ENDPOINTS.CREATE_VEHICLE_STATUS_TYPE,
  verifyTokenOfAxios,
  verifyIfUserIsAdminOrSupperAdmin,
  validator(createVehicleStatusType),
  vehicleStatusTypeController.createVehicleStatusType,
);

router.get(
  VEHICLE_STATUS_TYPE_ENDPOINTS.GET_ALL_VEHICLE_STATUS_TYPES,
  verifyTokenOfAxios,
  validator(vehicleStatusTypeQuery, "query"),
  vehicleStatusTypeController.getAllVehicleStatusTypes,
);

router.put(
  VEHICLE_STATUS_TYPE_ENDPOINTS.UPDATE_VEHICLE_STATUS_TYPE,
  verifyTokenOfAxios,
  verifyIfUserIsAdminOrSupperAdmin,
  validator(vehicleStatusTypeParams, "params"),
  validator(updateVehicleStatusType),
  vehicleStatusTypeController.updateVehicleStatusType,
);

router.delete(
  VEHICLE_STATUS_TYPE_ENDPOINTS.DELETE_VEHICLE_STATUS_TYPE,
  verifyTokenOfAxios,
  verifyIfUserIsAdminOrSupperAdmin,
  validator(vehicleStatusTypeParams, "params"),
  vehicleStatusTypeController.deleteVehicleStatusType,
);

module.exports = router;
