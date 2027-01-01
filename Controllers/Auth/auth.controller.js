"use strict";

const Config = require("../../Utils/Config");
const jwt = require("jsonwebtoken");
const {
  setAuthCookies,
  clearAuthCookie,
  getTokenFromRequest,
  getRefreshTokenFromRequest,
} = require("../../Utils/AuthCookie");
const {
  clientMetaFromRequest,
  listActiveSessions,
  validateRefreshToken,
  rotateRefreshToken,
  revokeSession: revokeSessionRecord,
  revokeAllSessions,
  SESSION_REVOKE_REASONS,
} = require("../../Utils/SessionRegistry");
const { getData } = require("../../CRUD/Read/ReadData");
const { getUserRoleAccessBlock } = require("../../Utils/UserAccessState");
const createJWT = require("../../Utils/CreateJWT");
const { getAccessTokenTtlSeconds } = require("../../Utils/SessionPolicy");

const services = require("../../Services/User.service");
const ServerResponder = require("../../Utils/ServerResponder");
const { usersRoles } = require("../../Utils/ListOfSeedData");
const {
  getOtpMessage,
  getSuccessPhoneVerificationHtml,
  getEmailVerificationLinkMessage,
  getSuccessEmailVerificationHtml,
  getAdminAssignmentMessage,
} = require("../../Utils/MessageTemplates");

const { executeInTransaction } = require("../../Utils/DatabaseTransaction");
const logger = require("../../Utils/logger");
const { HTTP_STATUS } = require("../../Utils/Constants");
const AppError = require("../../Utils/AppError");

const createUser = async (req, res, next) => {
  try {
    const response = await executeInTransaction(async () => {
      return await services.createUser({
        ...req?.body,
        requestedFrom: "user",
      });
    });
    // CWE-204 / PII: never serialize account data to the client for a public
    // registration. Delivery details stay server-side for OTP dispatch only.
    const deliveryData = response?.data ? { ...response.data } : null;
    // Handle deferred SMS and Email after transaction commit
    if (response?.deferredOTP) {
      const { sendSms } = require("../../Utils/smsSender");
      const { sendEmail } = require("../../Utils/emailSender");
      const { phoneNumber, email, isEmailVerified } = deliveryData || {};
      const {
        phoneVerificationOTP,
        emailVerificationOTP,
        emailVerificationToken,
      } = response.deferredOTP;

      // 1. Send SMS (Always OTP)
      if (phoneNumber && phoneVerificationOTP) {
        const phoneMsg = getOtpMessage(phoneVerificationOTP, "registration");
        sendSms(phoneNumber, null, phoneMsg.sms).catch((err) => {
          logger.warn("Deferred SMS sending failed", {
            phoneNumber,
            error: err.message,
          });
        });
      }

      // 2. Send Email (OTP or Link)
      if (email) {
        if (isEmailVerified && emailVerificationOTP) {
          const emailMsg = getOtpMessage(emailVerificationOTP, "registration");
          sendEmail(
            email,
            emailMsg.emailSubject,
            emailMsg.sms,
            emailMsg.emailHtml,
          ).catch((err) => {
            logger.warn("Deferred Email OTP sending failed", {
              email,
              error: err.message,
            });
          });
        } else if (emailVerificationToken) {
          const baseUrl = Config.APP_API_URL;
          const link = `${baseUrl}/api/user/verify-email?token=${emailVerificationToken}`;
          const linkMsg = getEmailVerificationLinkMessage(link);
          logger.debug("Sending Deferred Email Verification Link", {
            to: email,
            subject: linkMsg.emailSubject,
          });
          sendEmail(
            email,
            linkMsg.emailSubject,
            "Verify your email",
            linkMsg.emailHtml,
          ).catch((err) => {
            logger.warn("Deferred Email Link sending failed", {
              email,
              error: err.message,
            });
          });
        }
      }

      delete response.deferredOTP;
    }
    // CWE-204: drop account PII from the public response. deliveryData is kept
    // out of the wire payload (mirrors loginUser) so registration cannot be
    // used to enumerate or disclose existing accounts.
    delete response.data;
    if (deliveryData) response.deliveryData = deliveryData;
    const { deliveryData: _dd, ...publicResponse } = response || {};
    void _dd;
    // Keep a generic, non-disclosing message identical for new and existing accounts.
    if (!publicResponse.message) {
      publicResponse.message = "OTP sent successfully";
    }
    ServerResponder(res, publicResponse);
  } catch (error) {
    next(error);
  }
};

const createUserByAdminOrSuperAdmin = async (req, res, next) => {
  try {
    const response = await executeInTransaction(async () => {
      return await services.createUserByAdminOrSuperAdmin({
        body: req.body,
        userUniqueId: req?.user?.userUniqueId,
      });
    });

    if (response?.deferredOTP) {
      const { sendSms } = require("../../Utils/smsSender");
      const { sendEmail } = require("../../Utils/emailSender");
      const { phoneNumber, email, isEmailVerified } = response.data || {};
      const { roleId } = req.body;
      const { phoneVerificationOTP, emailVerificationToken } =
        response.deferredOTP;

      if (phoneNumber && phoneVerificationOTP) {
        const roleNameMap = {
          [usersRoles.shipperRoleId]: "Shipper",
          [usersRoles.driverRoleId]: "Driver",
          [usersRoles.adminRoleId]: "Admin",
          [usersRoles.vehicleOwnerRoleId]: "Vehicle Owner",
          [usersRoles.systemRoleId]: "System",
          [usersRoles.supperAdminRoleId]: "Supper Admin",
        };
        const roleName = roleNameMap[roleId] || "Admin";
        const assignmentMsg = getAdminAssignmentMessage(
          phoneVerificationOTP,
          roleName,
        );
        sendSms(phoneNumber, null, assignmentMsg.sms).catch((err) => {
          logger.warn("Deferred Admin-Created SMS failed", {
            phoneNumber,
            error: err.message,
          });
        });
      }

      if (email) {
        if (isEmailVerified) {
          const roleNameMap = {
            [usersRoles.shipperRoleId]: "Shipper",
            [usersRoles.driverRoleId]: "Driver",
            [usersRoles.adminRoleId]: "Admin",
            [usersRoles.vehicleOwnerRoleId]: "Vehicle Owner",
            [usersRoles.systemRoleId]: "System",
            [usersRoles.supperAdminRoleId]: "Supper Admin",
          };
          const roleName = roleNameMap[roleId] || "Admin";
          const assignmentMsg = getAdminAssignmentMessage(
            phoneVerificationOTP,
            roleName,
          );
          sendEmail(
            email,
            assignmentMsg.emailSubject,
            assignmentMsg.sms,
            assignmentMsg.emailHtml,
          ).catch((err) => {
            logger.warn("Deferred Admin-Created Email OTP failed", {
              email,
              error: err.message,
            });
          });
        } else if (emailVerificationToken) {
          const baseUrl = Config.APP_API_URL;
          const link = `${baseUrl}/api/user/verify-email?token=${emailVerificationToken}`;
          const linkMsg = getEmailVerificationLinkMessage(link);
          sendEmail(
            email,
            linkMsg.emailSubject,
            "Verify your email",
            linkMsg.emailHtml,
          ).catch((err) => {
            logger.warn("Deferred Admin-Created Email Link failed", {
              email,
              error: err.message,
            });
          });
        }
      }

      delete response.deferredOTP;
    }
    ServerResponder(res, response);
  } catch (error) {
    next(error);
  }
};

const createUserByQueueAdmin = async (req, res, next) => {
  try {
    const response = await executeInTransaction(async () => {
      return await services.createUserByQueueAdmin({
        body: req.body,
        userUniqueId: req?.user?.userUniqueId,
      });
    });

    if (response?.deferredOTP) {
      const { sendSms } = require("../../Utils/smsSender");
      const { sendEmail } = require("../../Utils/emailSender");
      const { phoneNumber, email, isEmailVerified } = response.data || {};
      const { phoneVerificationOTP, emailVerificationToken } =
        response.deferredOTP;
      const roleId = req.body.roleId;
      const roleNameMap = {
        [usersRoles.queueDispatcherRoleId]: "Queue Dispatcher",
      };
      const roleName = roleNameMap[roleId] || "Queue Staff";

      if (phoneNumber && phoneVerificationOTP) {
        const assignmentMsg = getAdminAssignmentMessage(
          phoneVerificationOTP,
          roleName,
        );
        sendSms(phoneNumber, null, assignmentMsg.sms).catch((err) => {
          logger.warn("Deferred Queue-Admin-Created SMS failed", {
            phoneNumber,
            error: err.message,
          });
        });
      }

      if (email) {
        if (isEmailVerified) {
          const assignmentMsg = getAdminAssignmentMessage(
            phoneVerificationOTP,
            roleName,
          );
          sendEmail(
            email,
            assignmentMsg.emailSubject,
            assignmentMsg.sms,
            assignmentMsg.emailHtml,
          ).catch((err) => {
            logger.warn("Deferred Queue-Admin-Created Email OTP failed", {
              email,
              error: err.message,
            });
          });
        } else if (emailVerificationToken) {
          const baseUrl = Config.APP_API_URL;
          const link = `${baseUrl}/api/user/verify-email?token=${emailVerificationToken}`;
          const linkMsg = getEmailVerificationLinkMessage(link);
          sendEmail(
            email,
            linkMsg.emailSubject,
            "Verify your email",
            linkMsg.emailHtml,
          ).catch((err) => {
            logger.warn("Deferred Queue-Admin-Created Email Link failed", {
              email,
              error: err.message,
            });
          });
        }
      }

      delete response.deferredOTP;
    }
    ServerResponder(res, response);
  } catch (error) {
    next(error);
  }
};

const loginUser = async (req, res, next) => {
  try {
    const payload =
      req.body && Object.keys(req.body).length ? req.body : req.query;
    const response = await services?.loginUser(
      payload?.phoneNumber,
      payload?.roleId !== null ? Number(payload.roleId) : payload?.roleId,
      payload?.email,
    );

    // CWE-204: the service returns the same public response for every identity.
    // OTP delivery data is internal and must never reach the client.
    const { deferredOTP, deliveryData, ...publicResponse } = response || {};

    if (deferredOTP) {
      const { sendSms } = require("../../Utils/smsSender");
      const { sendEmail } = require("../../Utils/emailSender");
      const { phoneNumber, email, isEmailVerified } = deliveryData || {};
      const {
        phoneVerificationOTP,
        emailVerificationOTP,
        emailVerificationToken,
      } = deferredOTP;

      if (phoneNumber && phoneVerificationOTP) {
        const phoneMsg = getOtpMessage(phoneVerificationOTP, "login");
        sendSms(phoneNumber, null, phoneMsg.sms)
          .then((res) => {
            logger.info("Login SMS successfully dispatched", {
              phoneNumber,
              response: res,
            });
            return res;
          })
          .catch((err) => {
            logger.warn("Deferred Login SMS sending failed", {
              phoneNumber,
              error: err.message,
            });
          });
      }

      if (email) {
        if (isEmailVerified && emailVerificationOTP) {
          const emailMsg = getOtpMessage(emailVerificationOTP, "login");
          sendEmail(
            email,
            emailMsg.emailSubject,
            emailMsg.sms,
            emailMsg.emailHtml,
          ).catch((err) => {
            logger.warn("Deferred Login Email OTP sending failed", {
              email,
              error: err.message,
            });
          });
        } else if (emailVerificationToken) {
          const baseUrl = Config.APP_API_URL;
          const link = `${baseUrl}/api/user/verify-email?token=${emailVerificationToken}`;
          const linkMsg = getEmailVerificationLinkMessage(link);
          sendEmail(
            email,
            linkMsg.emailSubject,
            "Verify your email",
            linkMsg.emailHtml,
          ).catch((err) => {
            logger.warn("Deferred Login Email Link sending failed", {
              email,
              error: err.message,
            });
          });
        }
      }
    }
    ServerResponder(res, publicResponse);
  } catch (error) {
    next(error);
  }
};

const verifyUserByOTP = async (req, res, next) => {
  try {
    const result = await executeInTransaction(async () => {
      return await services.verifyUserByOTP(req);
    });
    // OTP failure counters/lockouts are committed inside the transaction, then
    // surfaced as an error here so a thrown error cannot roll them back.
    if (result?.__otpFailure) {
      const error = new AppError(result.message, result.statusCode);
      error.retryAfterSeconds = result.retryAfterSeconds;
      throw error;
    }
    // Dual-mode auth: also set the session cookie (web apps) so the token is
    // never stored in JS-accessible storage. Mobile apps keep using the body token.
    if (result?.token) {
      setAuthCookies(res, result);
    }
    ServerResponder(res, result);
  } catch (error) {
    if (error?.retryAfterSeconds) {
      res.setHeader("Retry-After", String(error.retryAfterSeconds));
    }
    logger.error("Error in verifyUserByOTP", error);
    next(error);
  }
};

const verifyEmail = async (req, res) => {
  try {
    const { token } = req.query;
    await services.verifyEmailByToken(token, clientMetaFromRequest(req));
    res.send(getSuccessEmailVerificationHtml());
  } catch (error) {
    res.status(error.statusCode || HTTP_STATUS.INTERNAL_SERVER_ERROR).send(`
      <div style="font-family: sans-serif; text-align: center; padding: 50px;">
        <h1 style="color: #e53e3e;">❌ Verification Failed</h1>
        <p style="color: #4a5568; font-size: 18px;">${error.message}</p>
        <p style="color: #a0aec0; margin-top: 20px;">Please try logging in again to receive a fresh verification link.</p>
      </div>
    `);
  }
};

const reportWrongEmail = async (req, res) => {
  try {
    const { token } = req.query;
    await services.reportMisdirectedEmail(token);
    res.send(`
      <div style="font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; max-width: 600px; margin: 40px auto; padding: 30px; border: 1px solid #e0e0e0; border-radius: 12px; background-color: #ffffff; text-align: center; box-shadow: 0 4px 12px rgba(0,0,0,0.05);">
        <div style="font-size: 48px; margin-bottom: 20px;">🙏</div>
        <h2 style="color: #2c3e50; margin: 0 0 10px 0; font-size: 24px;">Thank You!</h2>
        <p style="color: #4a5568; margin: 0; font-size: 16px; line-height: 1.6;">
          We have received your report. The verification link has been revoked and the sender has been notified of the mistake. 
          You will not receive any further automated messages regarding this account.
        </p>
        <div style="margin-top: 30px; padding-top: 20px; border-top: 1px solid #edf2f7; font-size: 13px; color: #718096;">
          &copy; 2026 Dynamics Transport. All rights reserved.
        </div>
      </div>
    `);
  } catch (error) {
    res.status(error.statusCode || HTTP_STATUS.INTERNAL_SERVER_ERROR).send(`
      <div style="font-family: sans-serif; text-align: center; padding: 50px;">
        <h1 style="color: #e53e3e;">Report Error</h1>
        <p style="color: #4a5568; font-size: 18px;">${error.message}</p>
      </div>
    `);
  }
};

const verifyPhone = async (req, res, next) => {
  try {
    const token = req.query.token || req.body?.token;
    const response = await services.verifyPhoneByToken(
      token,
      clientMetaFromRequest(req),
    );

    if (
      req.headers.accept?.includes("application/json") ||
      req.method === "POST"
    ) {
      if (response?.token) {
        setAuthCookies(res, { ...response, refreshToken: response.refreshToken });
      }
      return ServerResponder(res, response);
    }

    res.send(getSuccessPhoneVerificationHtml());
  } catch (error) {
    if (
      req.headers.accept?.includes("application/json") ||
      req.method === "POST"
    ) {
      return next(error);
    }
    res.status(error.statusCode || HTTP_STATUS.INTERNAL_SERVER_ERROR).send(`
      <div style="font-family: sans-serif; text-align: center; padding: 50px;">
        <h1 style="color: #e53e3e;">📱 Verification Failed</h1>
        <p style="color: #4a5568; font-size: 18px;">${error.message}</p>
        <p style="color: #a0aec0; margin-top: 20px;">Please request a new verification link from your profile settings.</p>
      </div>
    `);
  }
};

/**
 * TEST/DEV ONLY — guarded by Config.EXPOSE_VERIFICATION_LINKS.
 * Returns fresh real email/phone verification links for the authenticated user
 * so out-of-app link flows can be exercised by the E2E suite.
 */
const getVerificationLinks = async (req, res, next) => {
  try {
    if (!Config.EXPOSE_VERIFICATION_LINKS) {
      return next(new AppError("Not found", AppError.NOT_FOUND));
    }
    const links = await services.getVerificationLinks(req.user.userUniqueId);
    return ServerResponder(res, {
      message: "Verification links generated",
      data: links,
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * Logs the user out: revokes the server-side session, then clears the httpOnly
 * cookie. Accepts a valid Bearer header OR cookie so mobile + web both work.
 * Always returns success (idempotent) so frontends can clear local state
 * regardless of token validity.
 */
const logoutUser = async (req, res, next) => {
  try {
    const token = getTokenFromRequest(req);
    if (token) {
      try {
        const decoded = jwt.verify(token, Config.SECRET_KEY);
        if (decoded?.sid) {
          await revokeSessionRecord({
            sessionUniqueId: decoded.sid,
            userUniqueId: decoded?.data?.userUniqueId,
            reason: SESSION_REVOKE_REASONS.LOGOUT,
          });
        }
      } catch (tokenError) {
        // An expired/garbage token has nothing to revoke; the cookie is still
        // cleared below. Never fail logout because of a bad token.
        logger.debug("Logout received an invalid or expired token", {
          error: tokenError.message,
        });
      }
    }

    clearAuthCookie(res);
    return ServerResponder(res, {
      message: "Logged out successfully",
      data: null,
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * POST /api/user/refresh
 *
 * CWE-613: exchanges a valid refresh token for a new short-lived access token.
 * The refresh token is rotated on every call, so a captured token stops working
 * as soon as the real client refreshes. The session row stays authoritative: a
 * revoked session, an expired session, a deleted user or a banned role all
 * refuse the refresh, and the cookies are cleared.
 *
 * Accepts the token from the HttpOnly cookie (web) or the JSON body /
 * `X-Refresh-Token` header (mobile).
 */
const refreshSession = async (req, res, next) => {
  const rejectRefresh = (message, statusCode) => {
    clearAuthCookie(res);
    return next(new AppError(message, statusCode));
  };

  try {
    const rawToken = getRefreshTokenFromRequest(req);
    if (!rawToken) {
      return rejectRefresh("Refresh token missing", AppError.UNAUTHORIZED);
    }

    const session = await validateRefreshToken(rawToken);
    if (!session) {
      return rejectRefresh("Invalid or expired refresh token", AppError.UNAUTHORIZED);
    }

    const userRows = await getData({
      tableName: "Users",
      conditions: { userUniqueId: session.userUniqueId },
    });
    const userRow = userRows?.[0];
    if (!userRow || userRow.isDeleted || userRow.userDeletedAt) {
      await revokeSessionRecord({
        sessionUniqueId: session.sessionUniqueId,
        userUniqueId: session.userUniqueId,
        reason: SESSION_REVOKE_REASONS.ADMIN_REVOKE,
      });
      return rejectRefresh("Invalid or expired refresh token", AppError.UNAUTHORIZED);
    }

    const roleId = Number(session.roleId);
    const accessBlock = await getUserRoleAccessBlock(session.userUniqueId, roleId);
    if (accessBlock) {
      await revokeSessionRecord({
        sessionUniqueId: session.sessionUniqueId,
        userUniqueId: session.userUniqueId,
        reason: SESSION_REVOKE_REASONS.ADMIN_REVOKE,
      });
      return rejectRefresh(
        "This account is suspended or banned. Please contact support.",
        AppError.FORBIDDEN,
      );
    }

    const refreshToken = await rotateRefreshToken(session.sessionUniqueId);
    const { token } = createJWT({
      userUniqueId: userRow.userUniqueId,
      fullName: userRow.fullName,
      phoneNumber: userRow.phoneNumber,
      email: userRow.email,
      roleId,
      isPhoneVerified: !!userRow.isPhoneVerified,
      isEmailVerified: !!userRow.isEmailVerified,
      sessionUniqueId: session.sessionUniqueId,
    });

    setAuthCookies(res, { token, refreshToken, roleId });
    res.setHeader("Cache-Control", "no-store");
    return ServerResponder(res, {
      message: "Session refreshed",
      token,
      refreshToken,
      expiresIn: getAccessTokenTtlSeconds(roleId),
      roleId,
    });
  } catch (error) {
    return next(error);
  }
};

/** Shapes a UserSessions row for the devices list (never exposes the JWT). */
const toPublicSession = (session, currentSessionUniqueId) => ({
  sessionUniqueId: session.sessionUniqueId,
  platform: session.platform,
  deviceName: session.deviceName,
  deviceModel: session.deviceModel,
  appVersion: session.appVersion,
  locale: session.locale,
  ipAddress: session.ipAddress,
  lastSeenAt: session.lastSeenAt,
  createdAt: session.sessionCreatedAt,
  expiresAt: session.expiresAt,
  current: session.sessionUniqueId === currentSessionUniqueId,
});

/** GET /api/user/sessions — active devices for the authenticated user. */
const listSessions = async (req, res, next) => {
  try {
    const sessions = await listActiveSessions(req.user?.userUniqueId);
    return ServerResponder(res, {
      message: "Sessions retrieved",
      data: {
        currentSessionUniqueId: req.sessionUniqueId || null,
        sessions: sessions.map((session) =>
          toPublicSession(session, req.sessionUniqueId),
        ),
      },
    });
  } catch (error) {
    return next(error);
  }
};

/** DELETE /api/user/sessions/:sessionUniqueId — revoke one device. */
const revokeSession = async (req, res, next) => {
  try {
    const { sessionUniqueId } = req.params;
    const isCurrent = sessionUniqueId === req.sessionUniqueId;

    const revoked = await revokeSessionRecord({
      sessionUniqueId,
      userUniqueId: req.user?.userUniqueId,
      reason: SESSION_REVOKE_REASONS.LOGOUT,
    });

    if (!revoked) {
      return next(new AppError("Session not found", AppError.NOT_FOUND));
    }

    // Revoking "this device" is a logout; drop the browser cookie too.
    if (isCurrent) {
      clearAuthCookie(res);
    }

    return ServerResponder(res, {
      message: "Session revoked",
      data: { sessionUniqueId, current: isCurrent },
    });
  } catch (error) {
    return next(error);
  }
};

/**
 * DELETE /api/user/sessions — revoke every session for the user.
 * `?keepCurrent=false` also signs this device out.
 */
const revokeAllUserSessions = async (req, res, next) => {
  try {
    const keepCurrentRaw = req.query?.keepCurrent;
    const keepCurrent =
      keepCurrentRaw === undefined
        ? true
        : !(keepCurrentRaw === false || keepCurrentRaw === "false" || keepCurrentRaw === "0");
    const revokedCount = await revokeAllSessions({
      userUniqueId: req.user?.userUniqueId,
      exceptSessionUniqueId: keepCurrent ? req.sessionUniqueId : undefined,
      reason: SESSION_REVOKE_REASONS.LOGOUT_ALL,
    });

    if (!keepCurrent) {
      clearAuthCookie(res);
    }

    return ServerResponder(res, {
      message: "Sessions revoked",
      data: { revokedCount, keptCurrent: keepCurrent },
    });
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  createUser,
  createUserByAdminOrSuperAdmin,
  createUserByQueueAdmin,
  loginUser,
  verifyUserByOTP,
  verifyEmail,
  reportWrongEmail,
  verifyPhone,
  getVerificationLinks,
  logoutUser,
  refreshSession,
  listSessions,
  revokeSession,
  revokeAllUserSessions,
};
