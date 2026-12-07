const Config = require("./Config");
//constants;

const REDIS_SOCKET_PATH = process.env.REDIS_SOCKET_PATH || "";
const UPSTASH_REDIS_URL = Config.REDIS.URL;

// HTTP Status Codes
// Single source of truth — Utils/AppError re-exports these as AppError.OK,
// AppError.BAD_REQUEST, ... so existing AppError throws can reference them
// without an extra import.
const HTTP_STATUS = {
  OK: 200,
  CREATED: 201,
  ACCEPTED: 202,
  NO_CONTENT: 204,
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  PAYMENT_REQUIRED: 402,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  CONFLICT: 409,
  GONE: 410,
  UNPROCESSABLE_ENTITY: 422,
  TOO_MANY_REQUESTS: 429,
  INTERNAL_SERVER_ERROR: 500,
  NOT_IMPLEMENTED: 501,
  BAD_GATEWAY: 502,
  SERVICE_UNAVAILABLE: 503,
  GATEWAY_TIMEOUT: 504,
};

// Vehicle registration target sentinels. `self` means the authenticated
// user's own driver account; NO_DRIVER registers the vehicle only, with no
// VehicleDriver row and no driver ownership.
const VEHICLE_REGISTRATION = {
  SELF: "self",
  NO_DRIVER: "no-driver-is-assigned-yet",
};

// Domain rules
const DOMAIN = {
  OTP_LENGTH: 6,
  // Login/verification OTPs are short-lived and allow at most this many failed
  // verify attempts before an escalating account lockout is applied.
  LOGIN_OTP_TTL_MINUTES: 10,
  LOGIN_OTP_MAX_ATTEMPTS: 5,
  LOGIN_OTP_LOCKOUT_BASE_MINUTES: 15,
  LOGIN_OTP_LOCKOUT_MAX_MINUTES: 120,
  LOGIN_OTP_LOCKOUT_MAX_LEVEL: 4,
  /**
   * QueueOrganization.queueOrganizationType. Keep in sync with the MySQL ENUM
   * in Database/Database.js and scripts/migrate-queue-org-types.js.
   *
   * The original enum was derived from the sites that existed at the time
   * (customs, cement), so mining sites and farms had nowhere to go but "other" —
   * and nothing type-specific can attach to "other". `port` is the stated use
   * case for the console and was equally missing.
   */
  QUEUE_ORGANIZATION_TYPES: [
    "customs",
    "factory",
    "cement",
    "depot",
    "mine",
    "farm",
    "port",
    "other",
  ],
  MAX_RATING: 5,
  MAX_INDIVIDUAL_TARGET_VEHICLES: 9,
  USER_SEARCH_FIELD_COUNT: 9,
  PHONE_NUMBER_LENGTH: 9,
  EMAIL_VERIFICATION_EXPIRY_HOURS: 2,
  DEFAULT_QUEUE_REFUSAL_LIMIT: 3,
  RESPONSE_DEADLINE_DEFAULT_DAYS: 5,
  PHONE_MASK_KEEP_FIRST: 3,
  PHONE_MASK_KEEP_LAST: 2,
  PHONE_COUNTRY_CODE_LENGTH: 3,
  DECIMAL_PLACES: 2,
  CENTS_PER_CURRENCY_UNIT: 100,
  MAX_VARCHAR_LENGTH: 255,
  LATITUDE_MIN: -90,
  LATITUDE_MAX: 90,
  LONGITUDE_MIN: -180,
  LONGITUDE_MAX: 180,
  MAX_COMMENT_LENGTH: 500,
  MAX_SHORT_TEXT_LENGTH: 50,
  MAX_PHONE_LENGTH: 20,
  MAX_LONG_TEXT_LENGTH: 2000,
  MAX_NAME_LENGTH: 100,
  MAX_REQUEST_VEHICLES: 100,
  MAX_PERCENTAGE: 100,
  MAX_MONEY_AMOUNT: 999999.99,
  // Numeric ceilings for the DECIMAL columns used by shipping/balance and
  // quantity fields. Values above these would otherwise surface as a MySQL
  // out-of-range error (HTTP 500) instead of a clean 400.
  MAX_DECIMAL_10_2: 99999999.99,
  MAX_DECIMAL_15_2: 9999999999999.99,
  MIN_RESPONSE_LENGTH: 10,
  BCRYPT_SALT_ROUNDS: 10,
  // SantimPay's gateway rejects amounts below 5 ETB. Check it locally so the
  // driver gets a 400 instead of an upstream rejection turned 500.
  MIN_SANTIMPAY_DEPOSIT: 5,
  // YagoutPay accepts any amount ≥ 1 ETB.
  MIN_YAGOUTPAY_DEPOSIT: 1,
  MAX_UPSTREAM_REASON_LENGTH: 200,
};

// Pagination
const PAGINATION = {
  DEFAULT_PAGE_SIZE: 10,
  BATCH_DEFAULT_PAGE_SIZE: 20,
  MAX_PAGE_SIZE: 100,
  ABSOLUTE_MAX_LIMIT: 1000,
};

// MongoDB driver error codes
const MONGO_ERROR = {
  DUPLICATE_KEY: 11000,
};

// Time durations in milliseconds
const TIME = {
  MINUTE_MS: 60000, // 60 * 1000
  HOUR_MS: 3600000, // 60 * 60 * 1000
  DAY_MS: 86400000, // 24 * 60 * 60 * 1000
  FIVE_MINUTES_MS: 300000, // 5 * 60 * 1000
  FIFTEEN_MINUTES_MS: 900000, // 15 * 60 * 1000
  MILLISECONDS_PER_SECOND: 1000,
};

module.exports = {
  REDIS_SOCKET_PATH,
  UPSTASH_REDIS_URL,
  HTTP_STATUS,
  VEHICLE_REGISTRATION,
  DOMAIN,
  PAGINATION,
  TIME,
  MONGO_ERROR,
};
