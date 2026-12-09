const Joi = require("joi");
const { uuidSchema } = require("../Middleware/Validator");
const { PAGINATION, DOMAIN } = require("../Utils/Constants");

// Query-string dates must stay exactly as the client sent them. Joi's
// `string().isoDate()` (and `.date()`) normalises `YYYY-MM-DD` to a UTC
// timestamp, which would silently exclude rows later in the end day. The
// custom rule also rejects impossible calendar days such as `2026-02-30`,
// which `Date.parse` would otherwise roll over into March.
const ISO_DATE_PREFIX = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/;
const isoDateString = Joi.string().custom((value, helpers) => {
  const match = ISO_DATE_PREFIX.exec(value);
  if (!match) return helpers.error("string.isoDate");

  const [, year, month, day] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  const validCalendarDate =
    date.getUTCFullYear() === Number(year) &&
    date.getUTCMonth() === Number(month) - 1 &&
    date.getUTCDate() === Number(day);
  if (!validCalendarDate) return helpers.error("string.isoDate");

  // A date-only value is fine; anything with a time component must parse.
  if (value.length > 10 && Number.isNaN(Date.parse(value))) {
    return helpers.error("string.isoDate");
  }
  return value;
}, "ISO date string");

exports.companyParams = Joi.object({
  companyUniqueId: uuidSchema.required(),
}).unknown(false);

exports.createCompanyDeposit = Joi.object({
  depositAmount: Joi.number().positive().required(),
  depositSourceUniqueId: uuidSchema.optional(),
  accountUniqueId: uuidSchema.required(),
  depositURL: Joi.string().uri({ scheme: ["http", "https"] }).required(),
  externalTransactionId: Joi.string().trim().max(255).optional().allow(null, ""),
  depositTime: Joi.date().iso().optional(),
}).unknown(false);

exports.initiateCompanySantimPay = Joi.object({
  depositAmount: Joi.number().min(DOMAIN.MIN_SANTIMPAY_DEPOSIT).required(),
  phoneNumber: Joi.string().trim().max(20).optional().allow(""),
}).unknown(false);

exports.initiateCompanyYagoutPay = Joi.object({
  depositAmount: Joi.number().min(DOMAIN.MIN_YAGOUTPAY_DEPOSIT).required(),
  phoneNumber: Joi.string().trim().max(20).optional().allow(""),
  description: Joi.string().trim().max(500).optional().allow(""),
}).unknown(false);

exports.createCompanySubscription = Joi.object({
  subscriptionPlanPricingUniqueId: uuidSchema.required(),
}).unknown(false);

// On-demand SantimPay status refresh. Optionally narrow to one deposit; the
// controller always scopes the lookup to the company in the URL.
exports.reconcileCompanyDeposits = Joi.object({
  userDepositUniqueId: uuidSchema.optional(),
}).unknown(false);

exports.companyListQuery = Joi.object({
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number()
    .integer()
    .min(1)
    .max(PAGINATION.MAX_PAGE_SIZE)
    .default(PAGINATION.DEFAULT_PAGE_SIZE),
  depositStatus: Joi.string().optional(),
  isActive: Joi.boolean().optional(),

  // Balance history pagination. The balance endpoint unlocks the next page by
  // OFFSET, not by a page number.
  offset: Joi.number().integer().min(0).optional(),

  // Deposit list filters (see Services/UserDeposit/read.service.js). Declared
  // explicitly so their types are validated; the schema rejects anything else,
  // so a misspelled or unsupported filter returns a clear 400 instead of being
  // silently ignored.
  search: Joi.string().trim().max(255).optional().allow(""),
  depositSourceLabel: Joi.string().trim().max(255).optional().allow(""),
  depositSourceUniqueId: uuidSchema.optional(),
  accountUniqueId: uuidSchema.optional(),
  minAmount: Joi.number().min(0).optional(),
  maxAmount: Joi.number().min(0).optional(),
  depositURL: Joi.string().max(2048).optional().allow(""),
  depositURLMatch: Joi.string()
    .valid("contains", "exact", "startswith", "endswith")
    .optional(),
  depositURLCaseSensitive: Joi.boolean().optional(),

  // Date windows used by deposit and subscription lists. Kept as ISO strings
  // rather than Date objects so a date-only value stays `YYYY-MM-DD` — turning
  // it into UTC midnight would silently cut off rows later in the end day.
  fromDate: isoDateString.optional(),
  toDate: isoDateString.optional(),
  startDate: isoDateString.optional(),
  endDate: isoDateString.optional(),
  createdStart: isoDateString.optional(),
  createdEnd: isoDateString.optional(),
  startDateBefore: isoDateString.optional(),
  startDateAfter: isoDateString.optional(),
  endDateBefore: isoDateString.optional(),
  endDateAfter: isoDateString.optional(),
  createdAtStart: isoDateString.optional(),
  createdAtEnd: isoDateString.optional(),
  subscriptionPlanPricingUniqueId: uuidSchema.optional(),

  sortBy: Joi.string().optional(),
  sortOrder: Joi.string().valid("ASC", "DESC", "asc", "desc").optional(),
}).unknown(false);
