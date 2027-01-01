"use strict";

const { getSessionTtlMs, getAccessTokenTtlMs } = require("./SessionPolicy");
const { allowedOrigins } = require("../Config/AllowedOrigins");

const COOKIE_NAME = "token";
// CWE-613: the refresh token lives in its own HttpOnly cookie, scoped to the
// auth paths only, so a short-lived access token can be renewed without asking
// the user for credentials again.
const REFRESH_COOKIE_NAME = "refresh_token";
const REFRESH_COOKIE_PATH = "/api/user";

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

const getScopedCookieName = (origin, baseName = COOKIE_NAME) => {
  const host = new URL(origin).host.toLowerCase();
  const suffix = host.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return `${baseName}_${suffix}`;
};

const getAuthCookieName = (req) => {
  const origin = getRequestOrigin(req);
  // Never use the legacy shared cookie for a known frontend; doing so would
  // let another app's session become this request's fallback identity.
  if (!isAllowedOrigin(origin)) return COOKIE_NAME;

  return getScopedCookieName(origin);
};

const getRefreshCookieName = (req) => {
  const origin = getRequestOrigin(req);
  if (!isAllowedOrigin(origin)) return REFRESH_COOKIE_NAME;

  return getScopedCookieName(origin, REFRESH_COOKIE_NAME);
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

const getCandidateRefreshCookieNames = (req) => {
  const origin = getRequestOrigin(req);
  if (origin) return [getRefreshCookieName(req)];

  return [
    ...new Set([
      REFRESH_COOKIE_NAME,
      ...allowedOrigins().map((allowedOrigin) => {
        try {
          return getScopedCookieName(allowedOrigin, REFRESH_COOKIE_NAME);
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

const getRefreshCookieToken = (req) => {
  const cookies = req?.cookies || {};
  const matches = getCandidateRefreshCookieNames(req)
    .map((name) => cookies[name])
    .filter(Boolean);

  return matches.length === 1 ? matches[0] : null;
};

/**
 * Sets the session token as an httpOnly cookie (dual-mode auth).
 *
 * The cookie is host-only and scoped by frontend origin. All web apps call the
 * same API host, so separate cookie names prevent one app's login/logout from
 * replacing or clearing another app's browser session.
 *
 * Lifetime follows the ACCESS-token TTL (CWE-613), not the session lifetime:
 * the cookie disappears when the token stops working, and the refresh cookie
 * (see setRefreshCookie) is what keeps the user signed in.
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
 * Middleware/CsrfOriginCheck.js.
 */
const setAuthCookie = (res, token, roleId) => {
  if (!res || !token) return;
  const secure = Boolean(res?.req?.secure);

  res.cookie(getAuthCookieName(res.req), token, {
    httpOnly: true,
    secure,
    sameSite: "lax",
    maxAge: getAccessTokenTtlMs(roleId),
    path: "/",
  });
};

/**
 * Sets the refresh token cookie. It is httpOnly, scoped to /api/user (the only
 * paths that consume it: refresh, logout, device management) and lives as long
 * as the server-side session row (`maxAgeMs`).
 */
const setRefreshCookie = (res, refreshToken, maxAgeMs) => {
  if (!res || !refreshToken) return;
  const secure = Boolean(res?.req?.secure);

  res.cookie(getRefreshCookieName(res.req), refreshToken, {
    httpOnly: true,
    secure,
    sameSite: "lax",
    maxAge: Number.isFinite(Number(maxAgeMs)) ? Number(maxAgeMs) : undefined,
    path: REFRESH_COOKIE_PATH,
  });
};

/**
 * Sets both auth cookies from a login/refresh result.
 * `roleId` selects the refresh cookie lifetime; it defaults to the role stored
 * in the access token.
 */
const setAuthCookies = (res, { token, refreshToken, roleId } = {}) => {
  setAuthCookie(res, token, roleId);
  if (refreshToken) {
    setRefreshCookie(res, refreshToken, getSessionTtlMs(roleId));
  }
};

/** Clears the session and refresh cookie(s) usable by this request. */
const clearAuthCookie = (res) => {
  if (!res || typeof res.clearCookie !== "function") return;
  const secure = Boolean(res?.req?.secure);
  const baseOptions = {
    httpOnly: true,
    secure,
    sameSite: "lax",
  };
  getCandidateCookieNames(res.req).forEach((name) => {
    res.clearCookie(name, { ...baseOptions, path: "/" });
  });
  getCandidateRefreshCookieNames(res.req).forEach((name) => {
    res.clearCookie(name, { ...baseOptions, path: REFRESH_COOKIE_PATH });
  });
};

/**
 * Parses a raw `Cookie` header into an object and resolves the origin-scoped
 * session token from it. Used by non-Express transports (e.g. Socket.IO
 * handshakes) that do not run cookie-parser.
 *
 * @param {Object} headers - Handshake/request headers (must include `cookie`).
 * @returns {string|null} The resolved access token, or null.
 */
const getTokenFromHeaders = (headers) => {
  if (!headers) return null;

  const cookies = {};
  const raw = headers.cookie || headers.Cookie;
  if (typeof raw === "string") {
    raw.split(";").forEach((part) => {
      const idx = part.indexOf("=");
      if (idx > 0) {
        const name = part.slice(0, idx).trim();
        const value = part.slice(idx + 1).trim();
        if (name) {
          try {
            cookies[name] = decodeURIComponent(value);
          } catch {
            cookies[name] = value;
          }
        }
      }
    });
  }

  const fakeReq = { headers, cookies };
  return getTokenFromRequest(fakeReq);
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

/**
 * Reads the refresh token from the body, the `X-Refresh-Token` header, or the
 * refresh cookie. Mobile apps have no cookie jar, so they post it.
 */
const getRefreshTokenFromRequest = (req) => {
  if (!req) return null;
  const fromBody = req.body?.refreshToken;
  if (typeof fromBody === "string" && fromBody) return fromBody;

  const fromHeader = req.headers?.["x-refresh-token"];
  if (typeof fromHeader === "string" && fromHeader) return fromHeader;

  return getRefreshCookieToken(req);
};

const cookieIsPresent = (req) => Boolean(getCookieToken(req));

module.exports = {
  COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  REFRESH_COOKIE_PATH,
  getAuthCookieName,
  getRefreshCookieName,
  setAuthCookie,
  setRefreshCookie,
  setAuthCookies,
  clearAuthCookie,
  getTokenFromRequest,
  getTokenFromHeaders,
  getRefreshTokenFromRequest,
  cookieIsPresent,
};
