const express = require("express");
const router = express.Router();
const {
  getAllCancellationReasons,
} = require("../Controllers/Cancellation.controller");
const { verifyTokenOfAxios } = require("../Middleware/VerifyToken");
const { validator } = require("../Middleware/Validator");
const { getCancellationReasonsQuery } = require("../Validations/CancellationReasons.schema");

// Read-only access to cancellation reasons reference list for any authenticated user.
router.use(verifyTokenOfAxios);

router.get(
  "/",
  validator(getCancellationReasonsQuery, "query"),
  getAllCancellationReasons,
);

module.exports = router;
