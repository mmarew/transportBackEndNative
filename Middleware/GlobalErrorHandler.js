const AppError = require("../Utils/AppError");
const ServerResponder = require("../Utils/ServerResponder");
const logger = require("../Utils/logger");
const { HTTP_STATUS, MONGO_ERROR } = require("../Utils/Constants");

const handleCastErrorDB = (err) => {
  const message = `Invalid ${err.path}: ${err.value}.`;
  return new AppError(message, AppError.BAD_REQUEST);
};

const handleDuplicateFieldsDB = (err) => {
  // eslint-disable-next-line security/detect-unsafe-regex
  const value = err.errmsg.match(/(["'])(\\?.)*?\1/)[0];
  const message = `Duplicate field value: ${value}. Please use another value!`;
  return new AppError(message, AppError.BAD_REQUEST);
};

const handleValidationErrorDB = (err) => {
  const errors = Object.values(err.errors).map((el) => el.message);
  const message = `Invalid input data. ${errors.join(". ")}`;
  return new AppError(message, AppError.BAD_REQUEST);
};

const handleJWTError = () =>
  new AppError("Invalid token. Please log in again!", AppError.UNAUTHORIZED);

const handleJWTExpiredError = () =>
  new AppError("Your token has expired! Please log in again.", AppError.UNAUTHORIZED);

// Multer raises plain MulterError instances for upload limits (size, field
// count, unexpected field, ...). They are client mistakes, not server faults.
const MULTER_ERROR_MESSAGES = {
  LIMIT_FILE_SIZE: "File is too large. Maximum allowed size is 10 MB.",
  LIMIT_FILE_COUNT: "Too many files uploaded.",
  LIMIT_UNEXPECTED_FILE: "Unexpected file field.",
  LIMIT_FIELD_KEY: "Upload field name is too long.",
  LIMIT_FIELD_VALUE: "Upload field value is too long.",
  LIMIT_FIELD_COUNT: "Too many upload fields.",
  LIMIT_PART_COUNT: "Too many upload parts.",
};

const handleMulterError = (err) =>
  new AppError(
    MULTER_ERROR_MESSAGES[err.code] || "Invalid file upload.",
    AppError.BAD_REQUEST,
  );

// MySQL rejects values that are too long, out of range, malformed, or violate a
// constraint. Those are client mistakes, but mysql2 errors have no statusCode,
// so they previously fell through as a masked "Internal server error" (500).
// Map the known client-error codes to a safe 400. The message never includes the
// raw SQL, bind values, or a stack trace.
const MYSQL_CLIENT_ERRORS = {
  ER_DATA_TOO_LONG: "A submitted value is too long.",
  ER_WARN_DATA_OUT_OF_RANGE: "A submitted numeric value is out of range.",
  WARN_DATA_TRUNCATED: "A submitted value is invalid or too long.",
  ER_TRUNCATED_WRONG_VALUE: "A submitted value has an invalid format.",
  ER_TRUNCATED_WRONG_VALUE_FOR_FIELD: "A submitted value has an invalid format.",
  ER_BAD_NULL_ERROR: "A required value is missing.",
  ER_NO_REFERENCED_ROW_2: "A referenced record does not exist.",
  ER_ROW_IS_REFERENCED_2: "This record is still referenced and cannot be changed.",
  ER_DUP_ENTRY: "A record with this value already exists.",
  ER_CHECK_CONSTRAINT_VIOLATED: "A submitted value is not allowed.",
};

// Known unique-key collisions that are business conflicts rather than generic
// bad input. Never expose raw SQL or colliding values to the client.
const DUPLICATE_KEY_MESSAGES = {
  uk_job_recite_company_number:
    "This receipt number is already used by another receipt",
  uk_job_recite_number:
    "This receipt number is already used by another receipt",
  uk_job_recite_job_tx: "A receipt for this journey already exists",
  uk_job_recite_fiscal_idempotency:
    "A receipt for this journey already exists",
  uk_job_recite_company_income:
    "This income is already linked to another receipt",
};

const handleDatabaseError = (err) => {
  if (err.code === "ER_DUP_ENTRY") {
    logger.warn("Database duplicate key", {
      code: err.code,
      sqlMessage: err.sqlMessage,
      sqlState: err.sqlState,
    });
    const keyName = Object.keys(DUPLICATE_KEY_MESSAGES).find((key) =>
      String(err.sqlMessage || "").includes(key),
    );
    if (keyName) {
      return new AppError(DUPLICATE_KEY_MESSAGES[keyName], AppError.CONFLICT);
    }
  }
  const message =
    MYSQL_CLIENT_ERRORS[err.code] || "The submitted data is invalid.";
  return new AppError(message, AppError.BAD_REQUEST);
};

const isDatabaseClientError = (err) =>
  typeof err.code === "string" && err.code in MYSQL_CLIENT_ERRORS;

// Errors are always logged server-side with the full stack, but the HTTP
// response never includes a stack trace or the raw error object. The previous
// development branch returned err.stack (and the entire error), which is what
// exposed /app/Config/MulterConfig.js and Multer/Busboy internals to reviewers
// on the account host. Responses now have the production shape in every
// environment; local debugging still has full stacks in logs/error.log.
const sendError = (err, req, res) => {
  // Log all errors server-side for debugging (4xx and 5xx) into the same
  // log so E2E-to-backend correlation is complete. 4xx = client mistakes
  // (expected), 5xx = server faults — only 5xx hits the error log.
  const isClientError = err.statusCode >= HTTP_STATUS.BAD_REQUEST && err.statusCode < HTTP_STATUS.INTERNAL_SERVER_ERROR;
  if (isClientError) {
    logger.warn("Client Error", {
      type: "CLIENT_ERROR",
      message: err.message,
      code: err.code,
      statusCode: err.statusCode,
      stack: err.stack,
      path: req.originalUrl,
      method: req.method,
      ip: req.ip,
      requestId: req.requestId,
      userId: req.user?.userId,
      userUniqueId: req.user?.userUniqueId,
      body: logger.application.sanitizeData(req.body),
      params: req.params,
      query: req.query,
    });
  } else {
    logger.application.apiError(err, req);
  }

  // 4xx = client mistake (safe to expose), 5xx = server fault (mask internals)
  ServerResponder(
    res,
    {
      status: "error",
      error: isClientError ? err.message : "Internal server error",
    },
    err.statusCode || AppError.INTERNAL_SERVER_ERROR,
  );
};

// Express error handlers must have 4 parameters: (err, req, res, next)
// The 'next' parameter is required even if not used
module.exports = (err, req, res, next) => {
  // Reference `next` to satisfy linters that require the 4-arg express error handler signature
  void next;
  // Validate that res is a valid Express response object
  if (
    !res ||
    typeof res.status !== "function" ||
    typeof res.json !== "function"
  ) {
    logger.error("GlobalErrorHandler called with invalid response object", {
      resType: typeof res,
      hasStatus: res && typeof res.status,
      hasJson: res && typeof res.json,
      error: err?.message,
    });
    // If res is not valid, we can't send a response
    return;
  }

  err.statusCode = err.statusCode || AppError.INTERNAL_SERVER_ERROR;
  err.status = err.status || "error";
  res.locals.apiErrorLogged = true;

  // Create a copy of the error to avoid mutating the original error
  let error = { ...err };
  error.message = err.message;
  error.name = err.name;

  // Handle specific error types
  if (error.name === "CastError") {
    error = handleCastErrorDB(error);
  }
  if (error.code === MONGO_ERROR.DUPLICATE_KEY) {
    error = handleDuplicateFieldsDB(error);
  }
  if (error.name === "ValidationError") {
    error = handleValidationErrorDB(error);
  }
  if (error.name === "JsonWebTokenError") {
    error = handleJWTError();
  }
  if (error.name === "TokenExpiredError") {
    error = handleJWTExpiredError();
  }
  if (error.name === "MulterError") {
    error = handleMulterError(error);
  }
  if (isDatabaseClientError(error)) {
    error = handleDatabaseError(error);
  }

  sendError(error, req, res);
};
