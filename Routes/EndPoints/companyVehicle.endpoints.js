const COMPANY_VEHICLE_ENDPOINTS = {
  // Full paths — used by E2E tests to build request URLs
  ASSIGN_VEHICLE: "/api/company/fleet",
  GET_COMPANY_VEHICLES: "/api/company/fleet",
  MOVE_VEHICLE: "/api/company/fleet",
  UPDATE_VEHICLE: "/api/company/fleet/:companyVehicleUniqueId",
  APPROVE_OR_REJECT_VEHICLE: "/api/company/fleet/:companyVehicleUniqueId/approval",
  REPLACE_DRIVER: "/api/company/fleet/:companyVehicleUniqueId/replace-driver",
  REMOVE_VEHICLE: "/api/company/fleet/:companyVehicleUniqueId",
  BULK_REMOVE: "/api/company/fleet/bulk-remove",
  BULK_DEACTIVATE: "/api/company/fleet/bulk-deactivate",
  REPORT: "/api/company/fleet/report",
  LOCATION: "/api/company/fleet/:companyVehicleUniqueId/location",
  MAINTENANCE: "/api/company/fleet/:companyVehicleUniqueId/maintenance",
  MAINTENANCE_BY_ID:
    "/api/company/fleet/:companyVehicleUniqueId/maintenance/:maintenanceUniqueId",
  MAINTENANCE_REMINDERS: "/api/company/fleet/maintenance/reminders",
  MAINTENANCE_REMINDERS_RUN: "/api/company/fleet/maintenance/reminders/run",
  DOCUMENT_EXPIRY_REMINDERS: "/api/company/fleet/documents/expiry/reminders",
  DOCUMENT_EXPIRY_REMINDERS_RUN: "/api/company/fleet/documents/expiry/reminders/run",
  FLEET_AUDIT_HISTORY: "/api/company/fleet/:companyVehicleUniqueId/history",

  // Relative paths — used by Express router (already mounted at /api/company/fleet)
  ROUTER: {
    ASSIGN_VEHICLE: "/",
    GET_COMPANY_VEHICLES: "/",
    MOVE_VEHICLE: "/",
    UPDATE_VEHICLE: "/:companyVehicleUniqueId",
    APPROVE_OR_REJECT_VEHICLE: "/:companyVehicleUniqueId/approval",
    REPLACE_DRIVER: "/:companyVehicleUniqueId/replace-driver",
    REMOVE_VEHICLE: "/:companyVehicleUniqueId",
    BULK_REMOVE: "/bulk-remove",
    BULK_DEACTIVATE: "/bulk-deactivate",
    REPORT: "/report",
    LOCATION: "/:companyVehicleUniqueId/location",
    MAINTENANCE: "/:companyVehicleUniqueId/maintenance",
    MAINTENANCE_BY_ID:
      "/:companyVehicleUniqueId/maintenance/:maintenanceUniqueId",
    MAINTENANCE_REMINDERS: "/maintenance/reminders",
    MAINTENANCE_REMINDERS_RUN: "/maintenance/reminders/run",
    DOCUMENT_EXPIRY_REMINDERS: "/documents/expiry/reminders",
    DOCUMENT_EXPIRY_REMINDERS_RUN: "/documents/expiry/reminders/run",
    FLEET_AUDIT_HISTORY: "/:companyVehicleUniqueId/history",
  },

  // Mount prefix — used by company/index.js
  MOUNT: "/fleet",
};

module.exports = {
  COMPANY_VEHICLE_ENDPOINTS,
};
