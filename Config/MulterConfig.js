const multer = require("multer");
const path = require("path");
const AppError = require("../Utils/AppError");

// SECURITY: Restrict file types for INSA Ethiopia technical compliance.
// Use exact extension/MIME allow-lists instead of a substring regex: the old
// /jpeg|jpg|png|pdf|svg/ test accepted any MIME containing those characters.
const ALLOWED_EXTENSIONS = new Set([".jpeg", ".jpg", ".png", ".pdf", ".svg"]);
const ALLOWED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/svg+xml",
  "application/pdf",
]);

const fileFilter = (req, file, cb) => {
  const extname = ALLOWED_EXTENSIONS.has(
    path.extname(file.originalname || "").toLowerCase(),
  );
  const mimetype = ALLOWED_MIME_TYPES.has(
    String(file.mimetype || "").toLowerCase(),
  );

  if (extname && mimetype) {
    cb(null, true);
  } else {
    // Reject as a client error (400), not a generic Error (which the global
    // handler would classify as an internal 500). The message is intentionally
    // generic — no paths, stack, or middleware names.
    cb(
      new AppError(
        "Only JPEG, PNG, PDF, and SVG files are allowed.",
        AppError.BAD_REQUEST,
      ),
      false,
    );
  }
};

const storage = multer.memoryStorage();
const upload = multer({
  storage: storage,
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB limit per file
    // CVE-2026-82333: reject bracket-indexed multipart field names (app uses
    // fixed field names only, no arrays — so no array index is required).
    fieldArrayIndexLimit: 0,
  },
  fileFilter: fileFilter,
});

module.exports = upload;