"use strict";

const AppError = require("../Utils/AppError");
const { cookieIsPresent } = require("../Utils/AuthCookie");
const { allowedHosts } = require("../Config/AllowedOrigins");

/**
 * CSRF defense-in-depth for cookie-authenticated sessions.
 *
 * The session cookie is SameSite=Lax in every deployment, which already
 * blocks cross-site state-changing requests. THIS Origin/Referer allow-list
 * is defence-in-depth: for any state-changing request that arrives WITH the
 * session cookie, the Origin (or Referer) host must match one of our own
 * frontend origins. Requests with no session cookie (e.g. mobile apps using
 * a Bearer header) are passed through. No production feature requires
 * SameSite=None.
 */
const csrfOriginCheck = (req, res, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    return next();
  }
  if (!cookieIsPresent(req)) {
    return next();
  }

  const origin = req.headers.origin || req.headers.referer;
  if (!origin) {
    // No Origin/Referer (e.g. non-browser client) — leave to auth layer.
    return next();
  }

  let host;
  try {
    host = new URL(origin).host;
  } catch {
    return next(new AppError("Invalid request origin", AppError.FORBIDDEN));
  }

  const localCheck = allowedHosts();
  if (!localCheck.includes(host)) {
    return next(
      new AppError("Cross-site request rejected", AppError.FORBIDDEN),
    );
  }
  return next();
};

module.exports = csrfOriginCheck;