const express = require("express");
const router = express.Router();
const userRoleStatusController = require("../Controllers/UserRoleStatus.controller");
const { verifyTokenOfAxios } = require("../Middleware/VerifyToken");
const { validator } = require("../Middleware/Validator");
const { getUserRoleStatusQuery } = require("../Validations/UserRoleStatus.schema");

// Read-only access to the current user role status for any authenticated user.
router.use(verifyTokenOfAxios);

router.get(
  "/",
  validator(getUserRoleStatusQuery, "query"),
  userRoleStatusController.getUserRoleStatusCurrent,
);

module.exports = router;
