const express = require("express");
const router = express.Router();
const journeyStatusController = require("../Controllers/JourneyStatus.controller");
const { verifyTokenOfAxios } = require("../Middleware/VerifyToken");
const { verifyAdminsIdentity } = require("../Middleware/VerifyUsersIdentity");

// Create a new journey status
const { validator } = require("../Middleware/Validator");
const {
  createJourneyStatus,
  updateJourneyStatus,
  journeyStatusParams,
  getJourneyStatusQuery,
} = require("../Validations/JourneyStatus.schema");
const { JOURNEY_STATUS_ENDPOINTS } = require("./EndPoints/journeyStatus.endpoints");

// CWE-862: this whole /api/admin/* router is admin-only. Enforce it once here
// so every route it mounts — present and future — is covered.
router.use(verifyTokenOfAxios, verifyAdminsIdentity);

// Create a new journey status
router.post(
  JOURNEY_STATUS_ENDPOINTS.CREATE_JOURNEY_STATUS,
  validator(createJourneyStatus),
  journeyStatusController.createJourneyStatus,
);

// Get journey statuses (filterable + paginated)
router.get(
  JOURNEY_STATUS_ENDPOINTS.GET_ALL_JOURNEY_STATUSES,
  validator(getJourneyStatusQuery, "query"),
  journeyStatusController.getAllJourneyStatuses,
);

// Update a journey status by ID
router.put(
  JOURNEY_STATUS_ENDPOINTS.UPDATE_JOURNEY_STATUS,
  validator(journeyStatusParams, "params"),
  validator(updateJourneyStatus),
  journeyStatusController.updateJourneyStatus,
);

// Delete a journey status by ID
router.delete(
  JOURNEY_STATUS_ENDPOINTS.DELETE_JOURNEY_STATUS,
  validator(journeyStatusParams, "params"),
  journeyStatusController.deleteJourneyStatus,
);

module.exports = router;
