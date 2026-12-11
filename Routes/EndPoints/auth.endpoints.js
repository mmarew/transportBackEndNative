const AUTH_ENDPOINTS = {
  MOUNT: "/",
  CREATE_USER: `/api/user/createUser`,
  CREATE_USER_BY_ADMIN: `/api/admin/createUserByAdminOrSuperAdmin`,
  CREATE_USER_BY_QUEUE_ADMIN: `/api/queueOrganization/createUserByQueueAdmin`,
  LOGIN_USER: `/api/user/loginUser`,
  VERIFY_USER_BY_OTP: `/api/user/verifyUserByOTP`,
  VERIFY_EMAIL: `/api/user/verify-email`,
  VERIFY_PHONE: `/api/user/verify-phone`,
  REPORT_WRONG_EMAIL: `/api/user/report-wrong-email`,
  VERIFICATION_LINK: `/api/user/verification-link`,
  LOGOUT: `/api/user/logout`,
  REFRESH: `/api/user/refresh`,
  LIST_SESSIONS: `/api/user/sessions`,
  REVOKE_SESSION: `/api/user/sessions/:sessionUniqueId`,
  REVOKE_ALL_SESSIONS: `/api/user/sessions`,
};

module.exports = {
  AUTH_ENDPOINTS,
};

// Mount prefix — used by Routes/auth/index.js (auth routes carry FULL absolute paths, mounted at root)
AUTH_ENDPOINTS.MOUNT = "/";
