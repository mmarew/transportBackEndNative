"use strict";

const express = require("express");
const router = express.Router();
const controller = require("../../Controllers/CompanyVehicle.controller");
const schema = require("../../Validations/CompanyVehicle.schema");
const maintenanceSchema = require("../../Validations/VehicleMaintenance.schema");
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
 * @route   GET /api/company/fleet/report
 * @desc    Per-vehicle utilization and cost for a date range.
 */
router.get(
  EP.ROUTER.REPORT,
  validator(schema.getFleetReportQuery, "query"),
  controller.getFleetReport,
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
 * @route   GET /api/company/fleet/:companyVehicleUniqueId/location
 */
router.get(
  EP.ROUTER.LOCATION,
  validator(maintenanceSchema.maintenanceByVehicleParams, "params"),
  controller.getVehicleLocation,
);

/**
 * @route   GET /api/company/fleet/:companyVehicleUniqueId/maintenance
 */
router.get(
  EP.ROUTER.MAINTENANCE,
  validator(maintenanceSchema.maintenanceByVehicleParams, "params"),
  controller.listMaintenance,
);

/**
 * @route   POST /api/company/fleet/:companyVehicleUniqueId/maintenance
 */
router.post(
  EP.ROUTER.MAINTENANCE,
  validator(maintenanceSchema.maintenanceByVehicleParams, "params"),
  validator(maintenanceSchema.createMaintenance),
  controller.createMaintenance,
);

/**
 * @route   PATCH /api/company/fleet/:companyVehicleUniqueId/maintenance/:maintenanceUniqueId
 */
router.patch(
  EP.ROUTER.MAINTENANCE_BY_ID,
  validator(maintenanceSchema.maintenanceByIdParams, "params"),
  validator(maintenanceSchema.updateMaintenance),
  controller.updateMaintenance,
);

/**
 * @route   DELETE /api/company/fleet/:companyVehicleUniqueId/maintenance/:maintenanceUniqueId
 */
router.delete(
  EP.ROUTER.MAINTENANCE_BY_ID,
  validator(maintenanceSchema.maintenanceByIdParams, "params"),
  controller.deleteMaintenance,
);

/**
 * @route   GET /api/company/fleet/maintenance/reminders
 */
router.get(
  EP.ROUTER.MAINTENANCE_REMINDERS,
  controller.getMaintenanceReminders,
);

/**
 * @route   POST /api/company/fleet/maintenance/reminders/run
 */
router.post(
  EP.ROUTER.MAINTENANCE_REMINDERS_RUN,
  controller.runMaintenanceReminders,
);

/**
 * @route   GET /api/company/fleet/documents/expiry/reminders
 */
router.get(
  EP.ROUTER.DOCUMENT_EXPIRY_REMINDERS,
  controller.getDocumentExpiryReminders,
);

/**
 * @route   POST /api/company/fleet/documents/expiry/reminders/run
 */
router.post(
  EP.ROUTER.DOCUMENT_EXPIRY_REMINDERS_RUN,
  controller.runDocumentExpiryReminders,
);

/**
 * @route   GET /api/company/fleet/:companyVehicleUniqueId/history
 */
router.get(
  EP.ROUTER.FLEET_AUDIT_HISTORY,
  validator(maintenanceSchema.maintenanceByVehicleParams, "params"),
  controller.getFleetAuditHistory,
);

/**
 * @route   POST /api/company/fleet/bulk-remove
 */
router.post(
  EP.ROUTER.BULK_REMOVE,
  validator(schema.bulkFleetIds),
  controller.bulkRemoveVehicles,
);

/**
 * @route   POST /api/company/fleet/bulk-deactivate
 */
router.post(
  EP.ROUTER.BULK_DEACTIVATE,
  validator(schema.bulkFleetIds),
  controller.bulkDeactivateVehicles,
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
