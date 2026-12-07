const express = require("express");
const router = express.Router();
const userDelinquencyController = require("../Controllers/UserDelinquency.controller");
const {
  verifyTokenOfAxios,
} = require("../Middleware/VerifyToken");
const { verifyAdminsIdentity } = require("../Middleware/VerifyUsersIdentity");
const { registerRoutes } = require("../Utils/RouteUtils");

const { validator } = require("../Middleware/Validator");
const {
  createUserDelinquency,
  userDelinquencyParams,
  userRoleParams,
  updateDelinquencyBody,
} = require("../Validations/UserDelinquency.schema");
const { USER_DELINQUENCY_ENDPOINTS } = require("./EndPoints/userDelinquency.endpoints");

// Every route on this router exposes platform-wide driver-conduct dossiers and
// mutates enforcement records (create/update/delete + automatic-ban checks).
// This is platform-level data about every driver, not a company's own records,
// so only platform admins (3) and super admins (6) may use it. Company admins
// (7) are deliberately excluded: they may only operate on their own company's
// resources through the company-scoped routes. Guarding the router itself
// (rather than each route) means a route added later cannot be mounted
// unauthenticated. `verifyAdminsIdentity` is the database-backed check the
// sibling /api/admin routes use (it resolves the caller's role from UserRole
// and requires an active admin status), so this router can no longer drift
// from the rest of the admin surface.
// Regression: INSA finding "Broken Function-Level Authorization — Single-Role
// Shipper Reads Full User-Delinquency List" (CWE-862), where a roleId 1 shipper
// token could read the full list.
const adminOnly = [verifyTokenOfAxios, verifyAdminsIdentity];

router.use(...adminOnly);

const routes = [
  {
    path: USER_DELINQUENCY_ENDPOINTS.CREATE_DELINQUENCY,
    method: "post",
    middleware: [validator(createUserDelinquency)],
    handler: userDelinquencyController.createUserDelinquency,
  },
  {
    path: USER_DELINQUENCY_ENDPOINTS.GET_ALL_DELINQUENCIES,
    method: "get",
    middleware: [],
    handler: userDelinquencyController.getUserDelinquencies,
  },
  {
    path: USER_DELINQUENCY_ENDPOINTS.UPDATE_DELINQUENCY,
    method: "put",
    middleware: [
      validator(userDelinquencyParams, "params"),
      validator(updateDelinquencyBody),
    ],
    handler: userDelinquencyController.updateUserDelinquency,
  },
  {
    path: USER_DELINQUENCY_ENDPOINTS.DELETE_DELINQUENCY,
    method: "delete",
    middleware: [validator(userDelinquencyParams, "params")],
    handler: userDelinquencyController.deleteUserDelinquency,
  },
  {
    path: "/check-automatic-ban/:userUniqueId/:roleId",
    method: "get",
    middleware: [validator(userRoleParams, "params")],
    handler: userDelinquencyController.checkAutomaticBan,
  },
];

registerRoutes(router, routes);
module.exports = router;
