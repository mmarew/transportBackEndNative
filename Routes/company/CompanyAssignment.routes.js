"use strict";

const express = require("express");
const router = express.Router();
const controller = require("../../Controllers/CompanyAssignment.controller");
const schema = require("../../Validations/CompanyAssignment.schema");
const { validator } = require("../../Middleware/Validator");
const {
  verifyTokenOfAxios,
  verifyIfUserIsAdminSuperAdminCompanyAdminOrDispatcher,
} = require("../../Middleware/VerifyToken");
const { COMPANY_ASSIGNMENT_ENDPOINTS: EP } = require("../EndPoints/companyAssignment.endpoints");

router.use(verifyTokenOfAxios);

// Creating an assignment (single, bulk or auto) dispatches the company's own
// fleet, so it is reserved for platform admins and the company's admin/dispatcher.
// Driver confirmation lives on PATCH /:assignmentUniqueId/status and is NOT gated.
const mayAssignDrivers = verifyIfUserIsAdminSuperAdminCompanyAdminOrDispatcher;

/**
 * @route   POST /api/company/assignments
 */
router.post(
  EP.ROUTER.CREATE_ASSIGNMENT,
  mayAssignDrivers,
  validator(schema.createAssignment),
  controller.createAssignment,
);

/**
 * @route   POST /api/company/assignments/bulk
 */
router.post(
  EP.ROUTER.BULK_ASSIGN,
  mayAssignDrivers,
  validator(schema.bulkAssign),
  controller.createBulkAssignments,
);

/**
 * @route   POST /api/company/assignments/auto
 * @body    { "companyBidRequestUniqueId": "UUID" }
 * @returns { "summary": "...", "assignedCount": 45, "unassignedCount": 15 }
 * @note    Best-effort operation — assigns as many drivers as are currently free.
 */
router.post(
  EP.ROUTER.AUTO_ASSIGN,
  mayAssignDrivers,
  validator(schema.autoAssign),
  controller.autoAssignBatch,
);

/**
 * @route   GET /api/company/assignments/availability
 * @query   {companyUniqueId} companyUniqueId (required)
 * @query   {vehicleTypeUniqueId} vehicleTypeUniqueId (optional)
 * @query   {availability} free|reserved|notAssignable (optional; returns only that bucket as an array, counts include all buckets)
 * @desc    Get fleet drivers split by free/reserved/notAssignable with status details
 */
router.get(
  EP.ROUTER.AVAILABILITY,
  mayAssignDrivers,
  validator(schema.getAvailabilityQuery, "query"),
  controller.getAssignmentAvailability,
);

/**
 * @route   GET /api/company/assignments
 */
router.get(EP.ROUTER.GET_ASSIGNMENTS, validator(schema.getAssignmentsQuery, "query"), controller.getAssignments);

/**
 * @route   GET /api/company/assignments/driver-exit
 */
router.get(
  EP.ROUTER.GET_DRIVER_EXIT_ASSIGNMENTS,
  mayAssignDrivers,
  validator(schema.getDriverExitAssignmentsQuery, "query"),
  controller.getDriverExitAssignments,
);

/**
 * @route   GET /api/company/assignments/counts
 */
router.get(
  EP.ROUTER.GET_ASSIGNMENTS_COUNTS,
  mayAssignDrivers,
  validator(schema.getAssignmentCountsQuery, "query"),
  controller.getAssignmentCounts,
);

/**
 * @route   PATCH /api/company/assignments/:assignmentUniqueId/status
 */
router.patch(
  EP.ROUTER.UPDATE_ASSIGNMENT_STATUS,
  validator(schema.assignmentParams, "params"),
  validator(schema.updateAssignmentStatus),
  controller.updateAssignmentStatus,
);

/**
 * @route   POST /api/company/assignments/:assignmentUniqueId/replace
 * @body    { "driverUserUniqueId": "UUID", "vehicleUniqueId": "UUID" }
 * @note    Swap the driver on a live assignment in one transaction: old row →
 *          `cancelled_by_company` (old driver + truck released), new row →
 *          `reassigned` on the same slot. Dispatchers only — same gate as create.
 */
router.post(
  EP.ROUTER.REPLACE_ASSIGNMENT,
  mayAssignDrivers,
  validator(schema.assignmentParams, "params"),
  validator(schema.replaceAssignment),
  controller.replaceAssignment,
);

/**
 * @route   DELETE /api/company/assignments/:assignmentUniqueId
 * @note    Recall: while the assignment is live it is terminalized as
 *          `cancelled_by_company` (driver released, slot freed) before the row
 *          is soft-deleted — so it is gated exactly like the create paths.
 */
router.delete(
  EP.ROUTER.DELETE_ASSIGNMENT,
  mayAssignDrivers,
  validator(schema.assignmentParams, "params"),
  controller.deleteAssignment,
);

/**
 * @route   PATCH /api/company/assignments/driver-exit-seen/all
 * Marks all unseen driver-exit (rejection/cancellation) assignments as seen.
 */
router.patch(
  EP.ROUTER.MARK_ALL_DRIVER_EXIT_AS_SEEN,
  mayAssignDrivers,
  controller.markAllDriverExitAsSeen,
);

/**
 * @route   PATCH /api/company/assignments/:assignmentUniqueId/driver-exit-seen
 */
router.patch(
  EP.ROUTER.MARK_DRIVER_EXIT_AS_SEEN,
  mayAssignDrivers,
  validator(schema.assignmentParams, "params"),
  controller.markDriverExitAsSeen,
);

module.exports = router;
