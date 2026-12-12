const ADMIN_ENDPOINTS = {
  GET_ONLINE_DRIVERS: "/api/admin/getOnlineDrivers",
  GET_OFFLINE_DRIVERS: "/api/admin/getOfflineDrivers",
  GET_ALL_ACTIVE_DRIVERS: "/api/admin/getAllActiveDrivers",
  GET_UNAUTHORIZED_DRIVER: "/api/admin/getUnAuthorizedDriver",
  SYSTEM_LOGS: "/api/admin/system/logs",
  SYSTEM_UPLOADS: "/api/admin/system/uploads",
  SYSTEM_UPLOAD_FILES: "/api/admin/system/uploads/files",
  SYSTEM_UPLOAD_FILE: "/api/admin/system/uploads/files/:filename",
  GET_USER_ROLE_STATUS_CURRENT: "/api/admin/userRoleStatusCurrent",
  DASHBOARD_ORGANIZATION_COUNTS: "/api/admin/dashboard/organizationCounts",
};

module.exports = {
  ADMIN_ENDPOINTS,
};
