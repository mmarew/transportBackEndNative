/**
 * AuthorizeDocumentAccess.js
 *
 * Middleware factory that enforces who can read/write/delete attached documents.
 *
 * Rules:
 *  - Admin (3) / SuperAdmin (6)  → full access to everything
 *  - User (any role)             → only their own user documents (ownerType='user')
 *  - CompanyAdmin (7) / Dispatcher (10)
 *                                → their own user docs, company docs for
 *                                  companies they are an active member of,
 *                                  and personal docs of drivers linked to one
 *                                  of those companies (membership, fleet or
 *                                  assignment)
 *  - Driver (2)                  → their own user docs AND vehicle docs for
 *                                  vehicles they are actively assigned to
 *                                  CANNOT access company docs
 *
 * Usage in routes:
 *   const { authorizeDocumentAccess } = require('../Middleware/AuthorizeDocumentAccess');
 *   router.get('/api/company/attachedDocuments/:companyUniqueId',
 *     verifyTokenOfAxios,
 *     (req, _res, next) => { req.ownerType = 'company'; req.ownerUniqueIdParam = req.params.companyUniqueId; next(); },
 *     authorizeDocumentAccess(),
 *     controller.getAttachedDocumentsByFilter,
 *   );
 */

const { pool } = require("./Database.config");
const AppError = require("../Utils/AppError");
const { usersRolesList, companyRoles } = require("../Utils/ListOfSeedData");

const COMPANY_MANAGER_ROLES = [
  companyRoles.ownerUniqueId,
  companyRoles.managerUniqueId,
  companyRoles.dispatcherUniqueId,
];

/**
 * A company admin/dispatcher may act on behalf of a driver when both sides are
 * genuinely connected to the SAME company:
 *
 *   Manager: active CompanyMembership with owner/manager/dispatcher role,
 *            the company creator, or the submitter of one of its bids.
 *   Driver:  active CompanyMembership with the driver role, a non-deleted
 *            company-fleet vehicle link, or a non-deleted company bid assignment.
 *
 * Membership alone used to be the only accepted relationship, which rejected
 * real company drivers whose link lives in CompanyVehicle/VehicleDriver or
 * CompanyBidVehicleAssignment. Fleet/assignment links only need to be
 * non-deleted: a temporarily inactive vehicle or driver still has documents
 * the company must manage. Every clause is scoped to one company, so role 7/10
 * cannot upload documents for unrelated drivers.
 */
const companyManagesDriver = async (managerUniqueId, driverUserUniqueId) => {
  const [rows] = await pool.query(
    `SELECT tc.companyUniqueId
       FROM TransportCompany tc
      WHERE (tc.isDeleted = 0 OR tc.isDeleted IS NULL)
        AND (
              EXISTS (
                SELECT 1 FROM CompanyMembership managerCm
                 WHERE managerCm.companyUniqueId = tc.companyUniqueId
                   AND managerCm.userUniqueId = ?
                   AND managerCm.membershipStatus = 'active'
                   AND managerCm.membershipDeletedAt IS NULL
                   AND managerCm.companyRoleUniqueId IN (?, ?, ?)
              )
              OR tc.companyCreatedBy = ?
              OR EXISTS (
                SELECT 1 FROM CompanyBidRequest managerBid
                 WHERE managerBid.companyUniqueId = tc.companyUniqueId
                   AND managerBid.bidSubmittedByUserUniqueId = ?
                   AND managerBid.companyBidRequestDeletedAt IS NULL
              )
        )
        AND (
              EXISTS (
                SELECT 1 FROM CompanyMembership driverCm
                 WHERE driverCm.companyUniqueId = tc.companyUniqueId
                   AND driverCm.userUniqueId = ?
                   AND driverCm.membershipStatus = 'active'
                   AND driverCm.membershipDeletedAt IS NULL
                   AND driverCm.companyRoleUniqueId = ?
              )
              OR EXISTS (
                SELECT 1
                  FROM CompanyVehicle cv
                  INNER JOIN VehicleDriver vd
                     ON vd.vehicleUniqueId = cv.vehicleUniqueId
                 WHERE cv.companyUniqueId = tc.companyUniqueId
                   AND cv.companyVehicleDeletedAt IS NULL
                   AND vd.driverUserUniqueId = ?
                   AND vd.vehicleDriverDeletedAt IS NULL
              )
              OR EXISTS (
                SELECT 1
                  FROM CompanyBidVehicleAssignment cba
                  INNER JOIN CompanyBidRequest driverBid
                     ON driverBid.companyBidRequestUniqueId = cba.companyBidRequestUniqueId
                 WHERE driverBid.companyUniqueId = tc.companyUniqueId
                   AND driverBid.companyBidRequestDeletedAt IS NULL
                   AND cba.driverUserUniqueId = ?
                   AND cba.assignmentDeletedAt IS NULL
              )
        )
      LIMIT 1`,
    [
      managerUniqueId,
      ...COMPANY_MANAGER_ROLES,
      managerUniqueId,
      managerUniqueId,
      driverUserUniqueId,
      companyRoles.driverUniqueId,
      driverUserUniqueId,
      driverUserUniqueId,
    ],
  );
  return rows.length > 0;
};

/**
 * Returns an Express middleware that checks if the requesting user is allowed
 * to access the resolved owner context.
 */
const authorizeDocumentAccess = () => {
  return async (req, _res, next) => {
    try {
      const currentUser = req.user;
      const roleId = currentUser?.roleId;

      // ── 1. Admins & Super Admins bypass all checks ───────────────────────────
      if (
        roleId === usersRolesList.admin.roleId ||
        roleId === usersRolesList.supperAdmin.roleId
      ) {
        return next();
      }

      // ── 2. Resolve the target owner from the request ─────────────────────────
      // ownerType is injected by the route inline middleware before this runs.
      const ownerType = req.ownerType ?? "user";

      // For user routes: the target id is from params or query; 'self' means current user.
      // For company/vehicle routes: ownerUniqueIdParam is set by the route inline middleware.
      let targetUniqueId =
        req.ownerUniqueIdParam ??
        req.params?.userUniqueId ??
        req.query?.userUniqueId;

      if (!targetUniqueId || targetUniqueId === "self") {
        targetUniqueId = currentUser.userUniqueId;
      }

      // ── 3. user-scoped documents ─────────────────────────────────────────────
      if (ownerType === "user") {
        // Any authenticated user may access only their own user documents.
        if (targetUniqueId === currentUser.userUniqueId) {
          return next();
        }

        // Company admins/dispatchers may manage the personal documents of
        // drivers they are connected to through the same company (membership,
        // company fleet link or bid assignment). This is what lets the company
        // dashboard upload a driver's license/photo via
        // POST /api/user/attachDocuments/:driverUserUniqueId.
        const canManageCompanyDrivers =
          roleId === usersRolesList.companyAdmin.roleId ||
          roleId === usersRolesList.dispatcher.roleId;

        if (
          canManageCompanyDrivers &&
          (await companyManagesDriver(currentUser.userUniqueId, targetUniqueId))
        ) {
          return next();
        }

        // If target differs and the caller is not a permitted company manager,
        // only admins (handled above) are allowed.
        throw new AppError(
          "Forbidden: you can only access your own documents.",
          AppError.FORBIDDEN,
        );
      }

      // ── 4. company-scoped documents ──────────────────────────────────────────
      if (ownerType === "company") {
        // Only CompanyAdmin (7) and Dispatcher (10) can touch company documents.
        const canAccessCompany =
          roleId === usersRolesList.companyAdmin.roleId ||
          roleId === usersRolesList.dispatcher.roleId;

        if (!canAccessCompany) {
          throw new AppError(
            "Forbidden: drivers and shippers cannot access company documents.",
            AppError.FORBIDDEN,
          );
        }

        // Verify the user is an active member of the specific target company
        // AND their company-role is owner, manager, or dispatcher (not just a driver member).
        const [membershipRows] = await pool.query(
          `SELECT cm.companyUniqueId, cm.companyRoleUniqueId
           FROM CompanyMembership cm
           WHERE cm.userUniqueId = ?
             AND cm.companyUniqueId = ?
             AND cm.membershipStatus = 'active'
             AND cm.membershipDeletedAt IS NULL
           LIMIT 1`,
          [currentUser.userUniqueId, targetUniqueId],
        );

        if (!membershipRows.length) {
          throw new AppError(
            "Forbidden: you are not a member of this company.",
            AppError.FORBIDDEN,
          );
        }

        // Only owner, manager, and dispatcher company-roles may access docs.
        // A user with roleId=7/10 who is a plain 'driver' member is still blocked.
        const allowedCompanyRoles = new Set([
          companyRoles.ownerUniqueId,
          companyRoles.managerUniqueId,
          companyRoles.dispatcherUniqueId,
        ]);

        const memberCompanyRoleUniqueId = membershipRows[0].companyRoleUniqueId;
        if (!allowedCompanyRoles.has(memberCompanyRoleUniqueId)) {
          throw new AppError(
            "Forbidden: your company role does not permit access to company documents.",
            AppError.FORBIDDEN,
          );
        }

        return next();
      }

      // ── 5. vehicle-scoped documents ──────────────────────────────────────────
      if (ownerType === "vehicle") {
        // Drivers may only access documents for vehicles actively assigned to them.
        if (roleId === usersRolesList.driver.roleId) {
          const [assignmentRows] = await pool.query(
            `SELECT vehicleUniqueId FROM VehicleDriver
             WHERE driverUserUniqueId = ?
               AND vehicleUniqueId = ?
               AND driverLinkStatus = 'active'
               AND vehicleDriverDeletedAt IS NULL
             LIMIT 1`,
            [currentUser.userUniqueId, targetUniqueId],
          );

          if (!assignmentRows.length) {
            throw new AppError(
              "Forbidden: you are not assigned to this vehicle.",
              AppError.FORBIDDEN,
            );
          }

          return next();
        }

        // CompanyAdmin / Dispatcher may access vehicle docs if the vehicle
        // belongs to a company they are an active member of.
        if (
          roleId === usersRolesList.companyAdmin.roleId ||
          roleId === usersRolesList.dispatcher.roleId
        ) {
          const [companyVehicleRows] = await pool.query(
            `SELECT cv.companyUniqueId
             FROM CompanyVehicle cv
             INNER JOIN CompanyMembership cm
               ON cm.companyUniqueId = cv.companyUniqueId
             WHERE cv.vehicleUniqueId = ?
               AND cv.fleetAvailabilityStatus = 'active'
               AND cv.companyVehicleDeletedAt IS NULL
               AND cm.userUniqueId = ?
               AND cm.membershipStatus = 'active'
               AND cm.membershipDeletedAt IS NULL
             LIMIT 1`,
            [targetUniqueId, currentUser.userUniqueId],
          );

          if (!companyVehicleRows.length) {
            throw new AppError(
              "Forbidden: this vehicle does not belong to your company.",
              AppError.FORBIDDEN,
            );
          }

          return next();
        }

        // All other roles (shipper, etc.) are denied vehicle doc access.
        throw new AppError(
          "Forbidden: you do not have permission to access vehicle documents.",
          AppError.FORBIDDEN,
        );
      }

      // ── 6. Fallback deny ─────────────────────────────────────────────────────
      throw new AppError("Forbidden: unknown owner type.", AppError.FORBIDDEN);
    } catch (error) {
      next(error);
    }
  };
};

module.exports = { authorizeDocumentAccess };
