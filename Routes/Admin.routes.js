const Router = require("express").Router();
const AdminController = require("../Controllers/Admin.controller");
const SystemUploadsController = require("../Controllers/SystemUploads.controller");
const UserRoleStatusController = require("../Controllers/UserRoleStatus.controller");
const {
  verifyTokenOfAxios,
  verifyIfUserIsAdminOrSupperAdmin,
} = require("../Middleware/VerifyToken");
const { verifyAdminsIdentity } = require("../Middleware/VerifyUsersIdentity");
const { validator } = require("../Middleware/Validator");
const { adminDriverParams } = require("../Validations/Admin.schema");
const { ADMIN_ENDPOINTS } = require("./EndPoints/admin.endpoints");
const {
  getUserRoleStatusQuery,
} = require("../Validations/UserRoleStatus.schema");
const {
  uploadFilenameParams,
} = require("../Validations/SystemUploads.schema");

Router.get(
  ADMIN_ENDPOINTS.GET_ONLINE_DRIVERS,
  verifyTokenOfAxios,
  verifyAdminsIdentity,
  validator(adminDriverParams, "query"),
  AdminController.getOnlineDrivers,
);

// route to get offline drivers.
Router.get(
  ADMIN_ENDPOINTS.GET_OFFLINE_DRIVERS,
  verifyTokenOfAxios,
  verifyAdminsIdentity,
  validator(adminDriverParams, "query"),
  AdminController.getOfflineDrivers,
);

// route to get all active drivers
Router.get(
  ADMIN_ENDPOINTS.GET_ALL_ACTIVE_DRIVERS,
  verifyTokenOfAxios,
  verifyAdminsIdentity,
  validator(adminDriverParams, "query"),
  AdminController.getAllActiveDrivers,
);

// Get unauthorized drivers
Router.get(
  ADMIN_ENDPOINTS.GET_UNAUTHORIZED_DRIVER,
  verifyTokenOfAxios,
  verifyAdminsIdentity,
  validator(adminDriverParams, "query"),
  AdminController.getUnAuthorizedDriver,
);

// Get current user role status with filters
Router.get(
  ADMIN_ENDPOINTS.GET_USER_ROLE_STATUS_CURRENT,
  verifyTokenOfAxios,
  verifyAdminsIdentity,
  validator(getUserRoleStatusQuery, "query"),
  UserRoleStatusController.getUserRoleStatusCurrent,
);

/**
 * System Logs Viewer
 * Note: This route is protected by a query-string SECRET_KEY check inside the controller
 * to allow for easy browser access without needing JWT headers.
 */
Router.get(
  ADMIN_ENDPOINTS.SYSTEM_LOGS,
  verifyTokenOfAxios,
  verifyIfUserIsAdminOrSupperAdmin,
  AdminController.getSystemLogs,
);

/**
 * GET /api/admin/system/uploads
 * Lists all uploaded files (Admin/SuperAdmin only).
 */
Router.get(
  ADMIN_ENDPOINTS.SYSTEM_UPLOADS,
  verifyTokenOfAxios,
  verifyIfUserIsAdminOrSupperAdmin,
  AdminController.getUploadedFiles,
);

/**
 * Uploads file management (Admin/SuperAdmin only).
 * GET    /api/admin/system/uploads/files             → JSON list
 * GET    /api/admin/system/uploads/files/:filename   → download one file
 * DELETE /api/admin/system/uploads/files/:filename   → delete one file
 * DELETE /api/admin/system/uploads/files             → delete all files
 */
Router.get(
  ADMIN_ENDPOINTS.SYSTEM_UPLOAD_FILES,
  verifyTokenOfAxios,
  verifyIfUserIsAdminOrSupperAdmin,
  SystemUploadsController.listUploadedFiles,
);
Router.get(
  ADMIN_ENDPOINTS.SYSTEM_UPLOAD_FILE,
  verifyTokenOfAxios,
  verifyIfUserIsAdminOrSupperAdmin,
  validator(uploadFilenameParams, "params"),
  SystemUploadsController.getUploadedFile,
);
Router.delete(
  ADMIN_ENDPOINTS.SYSTEM_UPLOAD_FILE,
  verifyTokenOfAxios,
  verifyIfUserIsAdminOrSupperAdmin,
  validator(uploadFilenameParams, "params"),
  SystemUploadsController.deleteUploadedFile,
);
Router.delete(
  ADMIN_ENDPOINTS.SYSTEM_UPLOAD_FILES,
  verifyTokenOfAxios,
  verifyIfUserIsAdminOrSupperAdmin,
  SystemUploadsController.deleteAllUploadedFiles,
);

/**
 * GET /api/admin/dashboard/organizationCounts
 * @desc    Aggregate statistics for the admin dashboard cards
 * @access  Private (Admin / SuperAdmin only)
 */
Router.get(
  ADMIN_ENDPOINTS.DASHBOARD_ORGANIZATION_COUNTS,
  verifyTokenOfAxios,
  verifyIfUserIsAdminOrSupperAdmin,
  AdminController.getOrganizationCounts,
);

module.exports = Router;
