const COMPANY_ASSIGNMENT_ENDPOINTS = {
  // Full paths — used by E2E tests to build request URLs
  CREATE_ASSIGNMENT: "/api/company/assignments",
  BULK_ASSIGN: "/api/company/assignments/bulk",
  AUTO_ASSIGN: "/api/company/assignments/auto",
  AVAILABILITY: "/api/company/assignments/availability",
  GET_ASSIGNMENTS: "/api/company/assignments",
  GET_DRIVER_EXIT_ASSIGNMENTS: "/api/company/assignments/driver-exit",
  GET_ASSIGNMENTS_COUNTS: "/api/company/assignments/counts",
  UPDATE_ASSIGNMENT_STATUS: "/api/company/assignments/:assignmentUniqueId/status",
  REPLACE_ASSIGNMENT: "/api/company/assignments/:assignmentUniqueId/replace",
  DELETE_ASSIGNMENT: "/api/company/assignments/:assignmentUniqueId",
  MARK_DRIVER_EXIT_AS_SEEN: "/api/company/assignments/:assignmentUniqueId/driver-exit-seen",
  MARK_ALL_DRIVER_EXIT_AS_SEEN: "/api/company/assignments/driver-exit-seen/all",

  // Relative paths — used by Express router (already mounted at /api/company/assignments)
  ROUTER: {
    CREATE_ASSIGNMENT: "/",
    BULK_ASSIGN: "/bulk",
    AUTO_ASSIGN: "/auto",
    AVAILABILITY: "/availability",
    GET_ASSIGNMENTS: "/",
    GET_DRIVER_EXIT_ASSIGNMENTS: "/driver-exit",
    GET_ASSIGNMENTS_COUNTS: "/counts",
    UPDATE_ASSIGNMENT_STATUS: "/:assignmentUniqueId/status",
    REPLACE_ASSIGNMENT: "/:assignmentUniqueId/replace",
    DELETE_ASSIGNMENT: "/:assignmentUniqueId",
    MARK_DRIVER_EXIT_AS_SEEN: "/:assignmentUniqueId/driver-exit-seen",
    MARK_ALL_DRIVER_EXIT_AS_SEEN: "/driver-exit-seen/all",
  },

  // Mount prefix — used by company/index.js
  MOUNT: "/assignments",
};

module.exports = {
  COMPANY_ASSIGNMENT_ENDPOINTS,
};
