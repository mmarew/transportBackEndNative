const jwt = require("jsonwebtoken");
const { getData } = require("../CRUD/Read/ReadData");
const AppError = require("../Utils/AppError");
const { usersRoles } = require("../Utils/ListOfSeedData");
const { pool } = require("./Database.config");
const Config = require("../Utils/Config");
const logger = require("../Utils/logger");
const {
  validateSession,
  touchSession,
  revokeSessionsForRole,
  SESSION_REVOKE_REASONS,
} = require("../Utils/SessionRegistry");
const { getTokenFromRequest } = require("../Utils/AuthCookie");
const { getUserRoleAccessBlock } = require("../Utils/UserAccessState");
const secretKey = Config.SECRET_KEY;

// lastSeenAt is audit data, not auth data: writing it on every request would
// double the write load for no security benefit, so it is refreshed at most
// once per hour per session.
const SESSION_TOUCH_INTERVAL_MS = 60 * 60 * 1000;

/**
 * STATUS CODE CONVENTION FOR THE ROLE GUARDS BELOW
 * -------------------------------------------------
 * 401 UNAUTHORIZED — "we could not establish who you are" (missing, malformed,
 *                    expired or revoked token).
 * 403 FORBIDDEN    — "we know exactly who you are, and the answer is no"
 *                    (role not permitted, membership inactive).
 *
 * Every role guard in this file returns 403 for a permission denial. Returning
 * 401 there breaks web clients: queadmin-frontend (src/lib/redux/api/base.ts)
 * dispatches logout() on ANY 401 from ANY endpoint, and AuthContext then POSTs
 * /user/logout to clear the httpOnly cookie. A 401 therefore logs the user out
 * and destroys the session, where a 403 shows an inline "not permitted" error.
 * Keep 401 exclusively for identity failures.
 */

/** Normalizes a WS token: accepts "Bearer <tok>" or a raw JWT. */
const extractWsToken = (tokenData) => {
  if (!tokenData) return null;
  const normalized = String(tokenData).trim();
  if (normalized.startsWith("Bearer ")) {
    return normalized.split(" ")[1];
  }
  return normalized;
};

const verifyTokenOfAxios = async (req, res, next) => {
  const token = getTokenFromRequest(req);
  logger.debug('[VerifyToken] Request:', { method: req.method, url: req.url, hasAuth: !!token });

  if (!token) {
    logger.debug('[VerifyToken] No auth token');
    return next(new AppError("Authorization header missing", AppError.UNAUTHORIZED));
  }
  try {
    const decoded = jwt.verify(token, secretKey);
    const data = decoded?.data;
    const userUniqueId = data?.userUniqueId;
    logger.debug('[VerifyToken] Token decoded:', { userUniqueId, roleId: data?.roleId, iat: decoded?.iat });

    const user = await getData({
      tableName: "Users",
      conditions: { userUniqueId },
    });

    if (user.length === 0) {
      logger.debug('[VerifyToken] User not found in DB:', userUniqueId);
      return next(new AppError("Invalid token", AppError.UNAUTHORIZED));
    }

    const userRow = user[0];
    if (userRow.isDeleted || userRow.userDeletedAt) {
      logger.debug('[VerifyToken] User deleted:', userUniqueId);
      return next(
        new AppError(
          "Account has been deleted and can no longer access the service",
          AppError.FORBIDDEN,
        ),
      );
    }

    // Server-side session check. A token without `sid` predates the session
    // registry (or is a verification-link token, which never reaches this
    // middleware); either way it must not authenticate. Revoking the row is
    // what makes logout immediate, on every device.
    const sid = decoded?.sid;
    if (!sid) {
      logger.debug('[VerifyToken] Token has no session id:', userUniqueId);
      return next(new AppError("Invalid token", AppError.UNAUTHORIZED));
    }

    let session;
    try {
      session = await validateSession(sid, userUniqueId);
    } catch (sessionError) {
      logger.error('[VerifyToken] Session lookup failed', {
        userUniqueId,
        error: sessionError.message,
      });
      return next(
        new AppError(
          "Unable to verify your session. Please try again.",
          AppError.SERVICE_UNAVAILABLE,
        ),
      );
    }

    if (!session) {
      logger.debug('[VerifyToken] Session missing, revoked or expired:', {
        userUniqueId,
        sid,
      });
      // "Invalid token" is deliberate: every existing client already treats it
      // as a logout trigger, so rolling this out forces the one-time re-login
      // without shipping client code first.
      return next(new AppError("Invalid token", AppError.UNAUTHORIZED));
    }

    // CWE-613: a token minted before a ban must stop working immediately, not
    // when it expires. The session row is authoritative for the role, and the
    // check also covers auto-bans that only write BannedUsers. On a hit, every
    // live session for the role is revoked so a later unban always requires a
    // fresh OTP login instead of resurrecting an old token.
    const sessionRoleId = session.roleId ?? data?.roleId;
    let accessBlock;
    try {
      accessBlock = await getUserRoleAccessBlock(userUniqueId, sessionRoleId);
    } catch (banCheckError) {
      logger.error('[VerifyToken] Access-state lookup failed', {
        userUniqueId,
        roleId: sessionRoleId,
        error: banCheckError.message,
      });
      return next(
        new AppError(
          "Unable to verify your account status. Please try again.",
          AppError.SERVICE_UNAVAILABLE,
        ),
      );
    }
    if (accessBlock) {
      logger.application.securityEvent("token_rejected_banned_role", {
        userUniqueId,
        roleId: sessionRoleId,
        sid,
        banUniqueId: accessBlock.banUniqueId,
        statusId: accessBlock.statusId,
      });
      revokeSessionsForRole({
        userUniqueId,
        roleId: sessionRoleId,
        reason: SESSION_REVOKE_REASONS.ADMIN_REVOKE,
      }).catch((revokeError) => {
        logger.debug('[VerifyToken] Failed to revoke banned role sessions', {
          userUniqueId,
          roleId: sessionRoleId,
          error: revokeError.message,
        });
      });
      return next(
        new AppError(
          "This account is suspended or banned. Please contact support.",
          AppError.FORBIDDEN,
        ),
      );
    }

    req.sessionUniqueId = sid;

    const lastSeenMs = session.lastSeenAt ? new Date(session.lastSeenAt).getTime() : 0;
    if (Date.now() - lastSeenMs > SESSION_TOUCH_INTERVAL_MS) {
      // Fire-and-forget: a failed audit write must never fail the request.
      touchSession(sid).catch((touchError) => {
        logger.debug('[VerifyToken] Failed to update lastSeenAt', {
          sid,
          error: touchError.message,
        });
      });
    }

    req.user = { ...userRow, ...data };
    logger.debug('[VerifyToken] User authenticated:', { userUniqueId, roleId: userRow.roleId });
    next();
  } catch (error) {
    console.error('[VerifyToken] Error:', error.name, error.message);
    if (error instanceof AppError) {
      return next(error);
    }

    if (error.name === "JsonWebTokenError") {
      return next(new AppError("Invalid token", AppError.UNAUTHORIZED));
    }
    if (error.name === "NotBeforeError") {
      return next(new AppError("Token not active", AppError.UNAUTHORIZED));
    }

    if (error.code === "ETIMEDOUT") {
      return next(
        new AppError("Connection timeout. Please try again later.", AppError.SERVICE_UNAVAILABLE),
      );
    }

    next(new AppError(error.message || "Token verification failed", AppError.UNAUTHORIZED));
  }
};

const verifyTokenOfWS = async (tokenData) => {
  const token = extractWsToken(tokenData);
  if (!token) {
    return { valid: false, status: "error", error: "Token missing" };
  }
  try {
    const decoded = jwt.verify(token, secretKey);

    // A socket must be backed by the same live session row as HTTP requests.
    // Otherwise a revoked token could keep an already-open (or fresh) socket
    // connected after logout.
    const sid = decoded?.sid;
    const session = sid
      ? await validateSession(sid, decoded?.data?.userUniqueId)
      : null;
    if (!session) {
      return { valid: false, status: "error", error: "Invalid token" };
    }

    // Same CWE-613 guard as HTTP: a socket must not outlive a ban. Revoking the
    // role's sessions also disconnects any already-open sockets.
    const userUniqueId = decoded?.data?.userUniqueId;
    const sessionRoleId = session.roleId ?? decoded?.data?.roleId;
    const accessBlock = await getUserRoleAccessBlock(
      userUniqueId,
      sessionRoleId,
    );
    if (accessBlock) {
      await revokeSessionsForRole({
        userUniqueId,
        roleId: sessionRoleId,
        reason: SESSION_REVOKE_REASONS.ADMIN_REVOKE,
      });
      return {
        valid: false,
        status: "error",
        error: "This account is suspended or banned",
      };
    }

    decoded.sessionUniqueId = sid;
    decoded.valid = true;
    return decoded;
  } catch (error) {
    let errorMessage = "Token verification failed";
    if (error.name === "TokenExpiredError") {
      errorMessage = "Token expired";
    }
    if (error.name === "JsonWebTokenError") {
      errorMessage = "Invalid token";
    }
    if (error.name === "NotBeforeError") {
      errorMessage = "Token not active";
    }

    return {
      valid: false,
      status: "error",
      error: errorMessage,
    };
  }
};

const verifyIfUserIsSupperAdmin = async (req, res, next) => {
  const token = getTokenFromRequest(req);
  if (!token) {
    return next();
  }

  try {
    const decoded = jwt.verify(token, secretKey);
    const data = decoded?.data;
    const roleId = data?.roleId;
    if (roleId !== usersRoles.supperAdminRoleId) {
      // 403, not 401. The caller is authenticated; the answer is simply "no".
      // Returning 401 here makes web clients treat a permission denial as an
      // expired session and log the user out (queadmin-frontend
      // src/lib/redux/api/base.ts dispatches logout() on any 401).
      return next(new AppError("You are not allowed to do this action", AppError.FORBIDDEN));
    }
    next();
  } catch {
    next(
      new AppError(
        "Sorry, unexpected error happened, you are not allowed to do this action",
        AppError.UNAUTHORIZED,
      ),
    );
  }
};

const verifyIfUserIsAdminOrSupperAdmin = async (req, res, next) => {
  const token = getTokenFromRequest(req);
  if (!token) {
    return next();
  }

  try {
    const decoded = jwt.verify(token, secretKey);
    const data = decoded?.data;
    const roleId = data?.roleId;
    if (
      roleId !== usersRoles.adminRoleId &&
      roleId !== usersRoles.supperAdminRoleId
    ) {
      return next(new AppError("You are not allowed to do this action", AppError.FORBIDDEN));
    }
    next();
  } catch {
    next(
      new AppError(
        "Sorry, unexpected error happened, you are not allowed to do this action",
        AppError.UNAUTHORIZED,
      ),
    );
  }
};

/**
 * Middleware: allow platform admin (3), platform super admin (6) or company
 * admin (7).
 *
 * Same contract as the other `verifyIf*` guards in this file: an absent token
 * passes through so the route can decide what to do about anonymous callers,
 * a present-but-forbidden role gets 403 (not 401, so clients do not treat a
 * permission denial as an expired session), and a malformed/expired token gets
 * 401.
 *
 * @param {import('express').Request} req - Express request.
 * @param {import('express').Response} res - Express response.
 * @param {import('express').NextFunction} next - Express next.
 */
const verifyIfUserIsAdminOrSupperAdminOrCompanyAdmin = async (req, res, next) => {
  const token = getTokenFromRequest(req);
  if (!token) {
    return next();
  }

  try {
    const decoded = jwt.verify(token, secretKey);
    const data = decoded?.data;
    const roleId = data?.roleId;
    if (
      roleId !== usersRoles.adminRoleId &&
      roleId !== usersRoles.supperAdminRoleId &&
      roleId !== usersRoles.companyAdminRoleId
    ) {
      return next(new AppError("You are not allowed to do this action", AppError.FORBIDDEN));
    }
    next();
  } catch {
    next(
      new AppError(
        "Sorry, unexpected error happened, you are not allowed to do this action",
        AppError.UNAUTHORIZED,
      ),
    );
  }
};

const verifyIfUserIsAdminSuperAdminOrCompanyAdmin = async (req, res, next) => {
  const token = getTokenFromRequest(req);
  if (!token) {
    return next();
  }

  try {
    const decoded = jwt.verify(token, secretKey);
    const data = decoded?.data;
    const roleId = data?.roleId;
    if (
      roleId !== usersRoles.adminRoleId &&
      roleId !== usersRoles.supperAdminRoleId &&
      roleId !== usersRoles.companyAdminRoleId
    ) {
      return next(new AppError("You are not allowed to do this action", AppError.FORBIDDEN));
    }
    next();
  } catch {
    next(
      new AppError(
        "Sorry, unexpected error happened, you are not allowed to do this action",
        AppError.UNAUTHORIZED,
      ),
    );
  }
};

/**
 * Middleware: restrict driver-only endpoints (for example a driver wallet
 * top-up) to the driver role.
 *
 * Runs after `verifyTokenOfAxios`, so `req.user` is the DB-backed session
 * identity; there is no second JWT parse and no risk of trusting a stale token
 * role. 401 when identity is missing, 403 when the caller is authenticated but
 * is not a driver (see the status-code convention at the top of this file).
 *
 * @param {import('express').Request} req - Express request.
 * @param {import('express').Response} res - Express response.
 * @param {import('express').NextFunction} next - Express next.
 */
const verifyIfUserIsDriver = (req, res, next) => {
  const roleId = Number(req?.user?.roleId);

  if (!Number.isInteger(roleId)) {
    return next(
      new AppError("Authorization header missing", AppError.UNAUTHORIZED),
    );
  }

  if (roleId !== usersRoles.driverRoleId) {
    return next(
      new AppError("Only drivers can use this action", AppError.FORBIDDEN),
    );
  }

  next();
};

/**
 * Roles allowed to CREATE an assignment (pair a company's slot with one of its
 * vehicles/driver): platform admin (3), platform super admin (6), company admin
 * (7) and company dispatcher (10).
 *
 * Driver/shipper/queue-staff memberships never grant this — a driver who is a
 * member of the company cannot hand work to themselves or to a colleague.
 */
const ASSIGNMENT_DISPATCH_ROLE_IDS = [
  usersRoles.adminRoleId,
  usersRoles.supperAdminRoleId,
  usersRoles.companyAdminRoleId,
  usersRoles.dispatcherRoleId,
];

/**
 * Middleware: restricts assignment-CREATING endpoints to the company's own
 * dispatchers.
 *
 * Applied to `POST /api/company/assignments`, `/bulk` and `/auto`. It deliberately
 * does NOT cover `PATCH /api/company/assignments/:id/status` — that is the DRIVER's
 * confirm route (assignmentStatus `confirmed_by_driver`), and gating it here would
 * break every driver confirm.
 *
 * Runs after `verifyTokenOfAxios`, so `req.user` is already loaded from the DB.
 * 401 when identity is missing, 403 when the role is not permitted (never 401 for
 * a permission denial — see the status code convention at the top of this file).
 *
 * @param {import('express').Request} req - Express request.
 * @param {import('express').Response} res - Express response.
 * @param {import('express').NextFunction} next - Express next.
 */
const verifyIfUserIsAdminSuperAdminCompanyAdminOrDispatcher = async (req, res, next) => {
  const roleId = Number(req?.user?.roleId);

  if (!Number.isInteger(roleId)) {
    return next(new AppError("Authorization header missing", AppError.UNAUTHORIZED));
  }

  if (!ASSIGNMENT_DISPATCH_ROLE_IDS.includes(roleId)) {
    return next(
      new AppError("Only a company admin or dispatcher can assign drivers", AppError.FORBIDDEN),
    );
  }

  next();
};

/**
 * Middleware: verify the caller has queue organization admin privileges.
 *
 * Checks the JWT's `roleId` against the allowed roles:
 * - `queueOrgAdmin` (role 11)
 * - `admin` (role 3)
 * - `superAdmin` (role 6)
 *
 * If no Authorization header is present, calls `next()` without error (allows
 * unauthenticated requests to pass through for optional auth patterns). If the
 * token is present but the role is not allowed, returns 401.
 *
 * @param {import('express').Request} req - Express request.
 * @param {import('express').Response} res - Express response.
 * @param {import('express').NextFunction} next - Express next.
 */
const verifyIfUserIsQueueOrgAdmin = async (req, res, next) => {
  const token = getTokenFromRequest(req);
  if (!token) {
    return next();
  }

  try {
    const decoded = jwt.verify(token, secretKey);
    const data = decoded?.data;
    const roleId = data?.roleId;
    if (
      roleId !== usersRoles.queueOrgAdminRoleId &&
      roleId !== usersRoles.queueDispatcherRoleId &&
      roleId !== usersRoles.adminRoleId &&
      roleId !== usersRoles.supperAdminRoleId
    ) {
      return next(new AppError("You are not allowed to do this action", AppError.FORBIDDEN));
    }

    // Suspension enforcement: platform admins (3/6) are always allowed; org
    // staff (11/12) must hold an ACTIVE membership in the queue organization
    // targeted by this request. A deactivated membership (isActive = 0) thus
    // revokes queue power until reactivated.
    if (roleId === usersRoles.adminRoleId || roleId === usersRoles.supperAdminRoleId) {
      return next();
    }

    let queueOrganizationUniqueId =
      req?.params?.queueOrganizationUniqueId ||
      req?.body?.queueOrganizationUniqueId ||
      req?.query?.queueOrganizationUniqueId;
    if (!queueOrganizationUniqueId && req?.params?.queueUniqueId) {
      const [entry] = await pool.query(
        "SELECT queueOrganizationUniqueId FROM DriverQueue WHERE queueUniqueId = ?",
        [req.params.queueUniqueId],
      );
      queueOrganizationUniqueId = entry?.[0]?.queueOrganizationUniqueId;
    }
    if (!queueOrganizationUniqueId) {
      return next();
    }

    const [active] = await pool.query(
      `SELECT 1 FROM QueueOrganizationMembership
       WHERE queueOrganizationUniqueId = ?
         AND userUniqueId = ?
         AND roleId IN (?, ?)
         AND isActive = 1
         AND membershipDeletedAt IS NULL
       LIMIT 1`,
      [
        queueOrganizationUniqueId,
        data?.userUniqueId,
        usersRoles.queueOrgAdminRoleId,
        usersRoles.queueDispatcherRoleId,
      ],
    );
    if (active.length === 0) {
      return next(
        new AppError(
          "Your access to this queue organization has been suspended or you are not an active staff member",
          AppError.FORBIDDEN,
        ),
      );
    }
    next();
  } catch {
    next(
      new AppError(
        "Sorry, unexpected error happened, you are not allowed to do this action",
        AppError.UNAUTHORIZED,
      ),
    );
  }
};

const verifyIfUserIsAdminSuperAdminCompanyAdminOrQueueOrgAdmin = async (
  req,
  res,
  next,
) => {
  const token = getTokenFromRequest(req);
  if (!token) {
    return next();
  }

  try {
    const decoded = jwt.verify(token, secretKey);
    const data = decoded?.data;
    const roleId = data?.roleId;
    if (
      roleId !== usersRoles.adminRoleId &&
      roleId !== usersRoles.supperAdminRoleId &&
      roleId !== usersRoles.companyAdminRoleId &&
      roleId !== usersRoles.queueOrgAdminRoleId
    ) {
      return next(new AppError("You are not allowed to do this action", AppError.FORBIDDEN));
    }
    next();
  } catch {
    next(
      new AppError(
        "Sorry, unexpected error happened, you are not allowed to do this action",
        AppError.UNAUTHORIZED,
      ),
    );
  }
};

module.exports = {
  verifyTokenOfAxios,
  verifyTokenOfWS,
  verifyIfUserIsSupperAdmin,
  verifyIfUserIsAdminOrSupperAdmin,
  verifyIfUserIsAdminOrSupperAdminOrCompanyAdmin,
  verifyIfUserIsAdminSuperAdminOrCompanyAdmin,
  verifyIfUserIsDriver,
  verifyIfUserIsAdminSuperAdminCompanyAdminOrDispatcher,
  verifyIfUserIsQueueOrgAdmin,
  verifyIfUserIsAdminSuperAdminCompanyAdminOrQueueOrgAdmin,
  extractWsToken,
};
