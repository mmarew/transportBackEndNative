// routes/userRoutes.js
const express = require("express");
const controller = require("../Controllers/User");
const { verifyTokenOfAxios } = require("../Middleware/VerifyToken");
const {
  verifyIfUserIsAdminOrSupperAdmin,
} = require("../Middleware/VerifyToken");
const {
  verifyIfOperationIsAllowedByUserDriver,
  verifyUpdateUserAuthorization,
} = require("../Middleware/VerifyUsersIdentity");
const { USER_ENDPOINTS } = require("./EndPoints/user.endpoints");
const upload = require("../Config/MulterConfig");

const { validator } = require("../Middleware/Validator");

const {
  updateUser,
  userIdParams,
  ownerUserIdParams,
  getUserFilter,
  restoreUser: restoreUserSchema,
} = require("../Validations/User.schema");

const router = express.Router();

router.put(
  USER_ENDPOINTS.UPDATE_USER,
  verifyTokenOfAxios,
  verifyIfOperationIsAllowedByUserDriver,
  validator(ownerUserIdParams, "params"),
  verifyUpdateUserAuthorization,
  upload.any(),
  validator(updateUser), // Body validation (note: might conflict with multipart/form-data if not handled carefully, typically Joi runs on req.body which multer populates)
  controller.updateUser,
);

router.delete(
  USER_ENDPOINTS.GET_USER_BY_ID,
  verifyTokenOfAxios,
  validator(userIdParams, "params"),
  controller.deleteUser,
);

router.get(
  USER_ENDPOINTS.GET_USER_BY_FILTER_DETAILED,
  verifyTokenOfAxios,
  validator(getUserFilter, "query"),
  controller.getUserByFilterDetailed,
);

/**
 * @route   GET /api/user/self
 * @desc    Get the authenticated user's own profile (rich: includes role, status, etc.)
 * @access  Private
 */
router.get(
  USER_ENDPOINTS.GET_SELF,
  verifyTokenOfAxios,
  validator(getUserFilter, "query"),
  (req, res, next) => {
    req.query.userUniqueId = "self";
    controller.getUserByFilterDetailed(req, res, next);
  },
);

/**
 * @route   GET /api/user/users/:userUniqueId/profileHistory
 * @desc    Audit log of user PROFILE changes only (fullName, phone, email).
 *          NOT journey/job history — separate concern.
 *          One row per field per event, newest first.
 * @access  Private (Admin or the user themselves)
 * @query   page?, limit?, fieldName? (e.g. 'phoneNumber'), source? (e.g. 'profile_update')
 */
router.get(
  USER_ENDPOINTS.GET_USER_PROFILE_HISTORY,
  verifyTokenOfAxios,
  validator(userIdParams, "params"),
  controller.getUserProfileHistory,
);

/**
 * @route   DELETE /api/admin/users/:userUniqueId/sessions
 * @desc    Force sign-out every device for a user (admin / super admin).
 * @access  Private (Admin or Super Admin)
 */
router.delete(
  USER_ENDPOINTS.REVOKE_USER_SESSIONS,
  verifyTokenOfAxios,
  verifyIfUserIsAdminOrSupperAdmin,
  validator(userIdParams, "params"),
  controller.revokeUserSessionsByAdmin,
);

/**
 * @route   POST /api/user/restoreUser
 * @desc    Undo an accidental soft delete, addressed by phone number.
 *          Clears Users.isDeleted/userDeletedAt, puts every role back on a
 *          real status (history first, never a ban), writes the audit row and
 *          revokes the sessions that outlived the deletion.
 * @access  Private (Admin or Super Admin)
 */
router.post(
  USER_ENDPOINTS.RESTORE_USER,
  verifyTokenOfAxios,
  verifyIfUserIsAdminOrSupperAdmin,
  validator(restoreUserSchema),
  controller.restoreUser,
);

module.exports = router;
