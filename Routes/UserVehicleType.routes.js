const express = require("express");
const router = express.Router();
const vehicleTypeController = require("../Controllers/VehicleType.controller");
const { verifyTokenOfAxios } = require("../Middleware/VerifyToken");
const { validator } = require("../Middleware/Validator");
const { getVehicleTypesQuery } = require("../Validations/VehicleType.schema");

// Read-only access to vehicle types reference list for any authenticated user.
router.use(verifyTokenOfAxios);

router.get(
  "/",
  validator(getVehicleTypesQuery, "query"),
  vehicleTypeController.getVehicleTypesByfilter,
);

module.exports = router;
