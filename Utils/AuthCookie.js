"use strict";

const jwt = require("jsonwebtoken");
const { getSessionTtlMs } = require("./SessionPolicy");
const { allowedOrigins } = require("../Config/AllowedOrigins");

const COOKIE_NAME = "token";

const getRequestOrigin = (req) => {
  const origin = req?.headers?.origin;
  if (origin) return origin;

  const referer = req?.headers?.referer;
  if (!referer) return null;
  try {
    return new URL(referer).origin;
  } catch {
    return null;
  }
};

const isAllowedOrigin = (origin) =>
  Boolean(
    origin &&
      allowedOrigins().some((allowedOrigin) => {
        try {
          return new URL(allowedOrigin).origin === origin;
        } catch {
          return false;
        }
      }),
  );

const getScopedCookieName = (origin) => {
  const host = new URL(origin).host.toLowerCase();
  const suffix = host.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return `${COOKIE_NAME}_${suffix}`;
};

const getAuthCookieName = (req) => {
  const origin = getRequestOrigin(req);
  // Never use the legacy shared cookie for a known frontend; doing so would
  // let another app's session become this request's fallback identity.
  if (!isAllowedOrigin(origin)) return COOKIE_NAME;

  return getScopedCookieName(origin);
};

/**
 * Cookie names acceptable for this request. A known frontend is strictly
 * pinned to its own scoped name. When Origin and Referer are both absent
 * (e.g. a same-origin GET with `Referrer-Policy: no-referrer`, or a non-browser
 * client), we cannot identify the frontend, so we accept a single unambiguous
 * auth cookie from the allow-list. Multiple cookies means cross-app confusion
 * and is deliberately rejected.
 */
const getCandidateCookieNames = (req) => {
  const origin = getRequestOrigin(req);
  if (origin) return [getAuthCookieName(req)];

  return [
    ...new Set([
      COOKIE_NAME,
      ...allowedOrigins().map((allowedOrigin) => {
        try {
          return getScopedCookieName(allowedOrigin);
        } catch {
          return null;
        }
      }),
    ]),
  ].filter(Boolean);
};

const getCookieToken = (req) => {
  const cookies = req?.cookies || {};
  const matches = getCandidateCookieNames(req)
    .map((name) => cookies[name])
    .filter(Boolean);

  // Fail closed if more than one app's session cookie is available without an
  // Origin/Referer to tell us which frontend the request belongs to.
  return matches.length === 1 ? matches[0] : null;
};

/**
 * Sets the session token as an httpOnly cookie (dual-mode auth).
 *
 * The cookie is host-only and scoped by frontend origin. All web apps call the
 * same API host, so separate cookie names prevent one app's login/logout from
 * replacing or clearing another app's browser session.
 *
 * Lifetime follows the ROLE of the authenticated user (see SessionPolicy):
 * system admins (roles 3 & 6) keep a short TTL, everyone else gets the long
 * TTL — so the cookie expiry always matches the JWT expiry it carries.
 *
 * Attributes follow the TRANSPORT, not NODE_ENV:
 *  - SameSite=Lax on every deployment. All production web apps are
 *    `*.dynamicsroute.tech` subdomains, i.e. the same site, so Lax allows the
 *    session cookie on their same-site API calls while blocking cross-site
 *    requests. `None` and `Partitioned` are deliberately NOT used: they make
 *    the cookie a third-party cookie and are unnecessary here.
 *  - HTTPS (the shared hub, app.dynamicsroute.tech, or any https deployment):
 *    `Secure` is set. A reverse proxy must set X-Forwarded-Proto so Express
 *    reports `req.secure = true` behind TLS termination.
 *  - HTTP (local backend, http://localhost:3000): no `Secure` flag so local
 *    development still works.
 *
 * CSRF defense-in-depth is enforced by the Origin/Referer allow-list in
 * Middleware/CsrfOriginCheck.js. No documented production feature requires
 * cross-site cookie transmission.
 */
const setAuthCookie = (res, token) => {
  if (!res || !token) return;
  const secure = Boolean(res?.req?.secure);

  // Read roleId from the token payload (decode only — no verification needed
  // here) so the cookie lifetime matches the JWT's role-based expiry.
  let roleId;
  try {
    const decoded = jwt.decode(token);
    roleId = decoded?.data?.roleId;
  } catch {
    roleId = undefined;
  }
  const maxAge = getSessionTtlMs(roleId);

  res.cookie(getAuthCookieName(res.req), token, {
    httpOnly: true,
    secure,
    sameSite: "lax",
    maxAge,
    path: "/",
  });
};

/** Clears the session cookie(s) usable by this request. */
const clearAuthCookie = (res) => {
  if (!res || typeof res.clearCookie !== "function") return;
  const secure = Boolean(res?.req?.secure);
  const options = {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/",
  };
  getCandidateCookieNames(res.req).forEach((name) => {
    res.clearCookie(name, options);
  });
};

/** Reads the request's Bearer token or its origin-scoped session cookie. */
const getTokenFromRequest = (req) => {
  if (!req) return null;
  const authHeader = req?.headers?.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    return authHeader.split(" ")[1] || null;
  }
  return getCookieToken(req);
};

const cookieIsPresent = (req) => Boolean(getCookieToken(req));

module.exports = {
  COOKIE_NAME,
  getAuthCookieName,
  setAuthCookie,
  clearAuthCookie,
  getTokenFromRequest,
  cookieIsPresent,
};
