const express = require("express");
const router = express.Router();
const bannedUsersController = require("../Controllers/BannedUsers.controller");
const { verifyTokenOfAxios } = require("../Middleware/VerifyToken");
const { verifyAdminsIdentity } = require("../Middleware/VerifyUsersIdentity");
const { registerRoutes } = require("../Utils/RouteUtils");

const { validator } = require("../Middleware/Validator");
const {
  banUser,
  updateBan,
  banParams,
  getBannedUsersQuery,
} = require("../Validations/BannedUsers.schema");
const { BANNED_USERS_ENDPOINTS } = require("./EndPoints/bannedUsers.endpoints");

// Every route on this router exposes or mutates platform-wide ban records:
// banned users' PII, ban reasons/durations, the banning admin's identity, and
// the ban lifecycle itself. This is platform-level enforcement data, not a
// company's own records, so only platform admins (3) and super admins (6) may
// use it. Company admins (7) are deliberately excluded: they operate on their
// own company's bans through the company-scoped routes. Guarding the router
// itself (rather than each route) means a route added later cannot be mounted
// without the admin check.
//
// Regression: INSA finding "Missing Authorization — Shipper Reads Full
// Banned-Users List" (CWE-862), where a roleId 1 shipper token could read the
// complete banned-user dossier, including admin attribution.
const adminOnly = [verifyTokenOfAxios, verifyAdminsIdentity];

router.use(...adminOnly);

const routes = [
  {
    path: BANNED_USERS_ENDPOINTS.BAN_USER,
    method: "post",
    middleware: [validator(banUser)],
    handler: bannedUsersController.banUser,
  },
  {
    path: BANNED_USERS_ENDPOINTS.GET_BANNED_USERS,
    method: "get",
    middleware: [validator(getBannedUsersQuery, "query")],
    handler: bannedUsersController.getBannedUsers,
  },
  {
    path: BANNED_USERS_ENDPOINTS.UPDATE_BANNED_USER,
    method: "put",
    middleware: [
      validator(banParams, "params"),
      validator(updateBan),
    ],
    handler: bannedUsersController.updateBannedUser,
  },
  {
    path: BANNED_USERS_ENDPOINTS.UNBAN_USER,
    method: "delete",
    middleware: [], // Usually delete by ID, but route is path root? check controller later. Assuming body or query for now, leaving as is to avoid breaking without deeper check.
    handler: bannedUsersController.unbanUser,
  },
  {
    path: BANNED_USERS_ENDPOINTS.DEACTIVATE_BAN,
    method: "patch",
    middleware: [validator(banParams, "params")],
    handler: bannedUsersController.deactivateBan,
  },
];

registerRoutes(router, routes);
module.exports = router;
