"use strict";

/**
 * VerifyUploadAccess.js
 * =====================
 * Gate for the /uploads static directory (CWE-306 / INSA finding).
 *
 * A request may read an uploaded file only when it carries either:
 *   1. a valid, unexpired signature minted by Utils/SignedUploadUrl.js (this is
 *      what API responses embed), or
 *   2. a valid authenticated session (Bearer token or the origin-scoped httpOnly
 *      cookie). This keeps existing clients that render a raw "/uploads/..."
 *      path from an API payload working, without allowing anonymous access.
 *
 * Anything else gets a 401 with a generic message (no path or auth internals).
 */

const AppError = require("../Utils/AppError");
const { verifyUploadSignature } = require("../Utils/SignedUploadUrl");
const { verifyTokenOfAxios } = require("./VerifyToken");

/** Path relative to the mounted /uploads root, decoded for signature checks. */
const getRelativeUploadPath = (req) => {
  try {
    const decoded = decodeURIComponent(req.path || "").replace(/^\/+/, "");
    // Depending on how the router is mounted, req.path can still include the
    // "uploads/" prefix. Normalise both shapes to the same signed path.
    return decoded.startsWith("uploads/")
      ? decoded.slice("uploads/".length)
      : decoded;
  } catch {
    // Malformed percent-encoding must never be treated as a valid path.
    return null;
  }
};

const verifyUploadAccess = (req, res, next) => {
  const relativePath = getRelativeUploadPath(req);
  const signed = verifyUploadSignature({
    relativePath,
    exp: req.query?.exp,
    sig: req.query?.sig,
  });

  if (signed) {
    return next();
  }

  // Fall back to session authentication. This is never anonymous: a missing,
  // expired, revoked or banned token is rejected by verifyTokenOfAxios.
  return verifyTokenOfAxios(req, res, (authError) => {
    if (!authError) {
      return next();
    }

    if (authError.statusCode === AppError.FORBIDDEN) {
      return next(
        new AppError(
          "You are not allowed to access uploaded files",
          AppError.FORBIDDEN,
        ),
      );
    }

    return next(
      new AppError(
        "Authentication required to access uploaded files",
        AppError.UNAUTHORIZED,
      ),
    );
  });
};

module.exports = { verifyUploadAccess, getRelativeUploadPath };
