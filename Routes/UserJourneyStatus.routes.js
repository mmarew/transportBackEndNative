const express = require("express");
const router = express.Router();
const journeyStatusController = require("../Controllers/JourneyStatus.controller");
const { verifyTokenOfAxios } = require("../Middleware/VerifyToken");

const { validator } = require("../Middleware/Validator");
const { getJourneyStatusQuery } = require("../Validations/JourneyStatus.schema");

// Read-only access to the journey status reference list for any authenticated user.
// Shippers, drivers, companies and queue roles all need this lookup map.
// Mutations stay admin-only under /api/admin/journeyStatus.
router.use(verifyTokenOfAxios);

router.get(
  "/",
  validator(getJourneyStatusQuery, "query"),
  journeyStatusController.getAllJourneyStatuses,
);

module.exports = router;
