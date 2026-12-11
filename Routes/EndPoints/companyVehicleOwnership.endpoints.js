const COMPANY_VEHICLE_OWNERSHIP_ENDPOINTS = {
  // Full path — used by clients/E2E to build request URLs
  DELETE_VEHICLE_OWNERSHIP: "/api/company/vehicleOwnerships/:ownershipUniqueId",

  // Relative path — used by the Express router (mounted at /vehicleOwnerships)
  ROUTER: {
    DELETE_VEHICLE_OWNERSHIP: "/:ownershipUniqueId",
  },

  // Mount prefix — used by Routes/company/index.js
  MOUNT: "/vehicleOwnerships",
};

module.exports = {
  COMPANY_VEHICLE_OWNERSHIP_ENDPOINTS,
};
