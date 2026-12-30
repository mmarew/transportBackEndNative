const Joi = require("joi");
const { uuidSchema } = require("../Middleware/Validator");
const { PAGINATION, DOMAIN } = require("../Utils/Constants");

const DEPOSIT_STATUS_MAX = 255;
const PHONE_NUMBER_MAX = 20;
const YAGOUT_DESCRIPTION_MAX = 500;
const DEPOSIT_SOURCE_LABEL_MAX = 100;
const DEPOSIT_URL_MAX = 2048;
const DEPOSIT_SEARCH_MAX = 100;
const DEPOSIT_REASON_MAX = 2000; // matches UserDeposit.acceptRejectReason VARCHAR(2000)

const acceptRejectReasonSchema = Joi.string()
  .trim()
  .min(1)
  .max(DEPOSIT_REASON_MAX)
  .required();

exports.createUserDeposit = Joi.object({
  depositAmount: Joi.number().min(0).required(),
  accountUniqueId: uuidSchema.required(),
  ownerType: Joi.string().valid("DRIVER", "COMPANY").optional(),
  userUniqueId: uuidSchema.optional(),
  driverUniqueId: uuidSchema.optional(),
  externalTransactionId: Joi.string()
    .trim()
    .max(DEPOSIT_STATUS_MAX)
    .optional()
    .allow(null, ""),
  // depositURL
  depositURL: Joi.string().optional(),
  // others
}).unknown(true);

exports.updateUserDeposit = Joi.object({
  driverUniqueId: uuidSchema.optional(),
  ownerType: Joi.string().valid("DRIVER", "COMPANY").optional(),
  userUniqueId: uuidSchema.optional(),
  depositAmount: Joi.number().min(0).optional(),
  depositSourceUniqueId: uuidSchema.optional(),
  accountUniqueId: uuidSchema.optional(),
  depositTime: Joi.date().iso().optional(),
  depositURL: Joi.string().optional(),
  externalTransactionId: Joi.string()
    .trim()
    .max(DEPOSIT_STATUS_MAX)
    .optional()
    .allow(null, ""),
  depositStatus: Joi.string()
    .valid(
      "requested",
      "approved",
      "rejected",
      "PENDING",
      "COMPLETED",
      "FAILED",
    )
    .optional(),
  acceptRejectReason: acceptRejectReasonSchema,
}).unknown(false);

exports.depositParams = Joi.object({
  userDepositUniqueId: uuidSchema.required(),
});

exports.updateDepositStatus = Joi.object({
  userDepositUniqueId: uuidSchema.required(),
  depositStatus: Joi.string()
    .valid("pending", "approved", "rejected")
    .required(), // Adjust allowed values
  acceptRejectReason: acceptRejectReasonSchema,
}).unknown(true);

exports.initiateSantimPay = Joi.object({
  // SantimPay rejects amounts below 5 ETB at the gateway, so validate here to
  // return a 400 instead of letting the upstream rejection become a 500.
  depositAmount: Joi.number().min(DOMAIN.MIN_SANTIMPAY_DEPOSIT).required(),
  // Optional override; falls back to the authenticated user's phone number.
  phoneNumber: Joi.string().trim().max(PHONE_NUMBER_MAX).optional().allow(""),
}).unknown(true);

exports.initiateYagoutPay = Joi.object({
  depositAmount: Joi.number().min(DOMAIN.MIN_YAGOUTPAY_DEPOSIT).required(),
  // Optional: the app may pay for a different number than the profile one.
  phoneNumber: Joi.string().trim().max(PHONE_NUMBER_MAX).optional().allow(""),
  description: Joi.string()
    .trim()
    .max(YAGOUT_DESCRIPTION_MAX)
    .optional()
    .allow(""),
}).unknown(false);

exports.getSignedToken = Joi.object({
  depositAmount: Joi.number().min(1).required(),
  reason: Joi.string().optional(),
}).unknown(true);

// Statuses used by the two deposit lifecycles:
// - manual:  requested | approved | rejected
// - gateway: PENDING | COMPLETED | FAILED
// The service accepts a comma-separated list (e.g. "requested,approved"), so
// validation has to check every entry, not just the raw string.
const DEPOSIT_STATUSES = [
  "requested",
  "approved",
  "rejected",
  "pending",
  "completed",
  "failed",
];

const depositStatusList = Joi.string()
  .trim()
  .custom((value, helpers) => {
    const parts = String(value)
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    if (parts.length === 0) {
      return helpers.error("any.invalid");
    }
    const invalid = parts.find(
      (part) => !DEPOSIT_STATUSES.includes(part.toLowerCase()),
    );
    if (invalid) {
      return helpers.error("any.invalid");
    }
    return parts.join(",");
  })
  .messages({
    "any.invalid": `depositStatus must be a comma-separated list of: ${DEPOSIT_STATUSES.map((s) => s.toUpperCase()).join(", ")}`,
  });

// Every parameter the consolidated GET understands. Unknown query keys are
// rejected (not silently stripped) so a typo like `depositSourceLabel=000`
// cannot look like a successful unfiltered read.
exports.getDepositQuery = Joi.object({
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number()
    .integer()
    .min(1)
    .max(PAGINATION.MAX_PAGE_SIZE)
    .default(PAGINATION.DEFAULT_PAGE_SIZE),
  userUniqueId: Joi.alternatives()
    .try(Joi.string().valid("self"), uuidSchema)
    .optional(),
  driverUniqueId: Joi.alternatives()
    .try(Joi.string().valid("self"), uuidSchema)
    .optional(),
  ownerType: Joi.string().valid("DRIVER", "COMPANY").optional(),
  depositStatus: depositStatusList.optional(),
  includeNullStatus: Joi.boolean().optional(),

  // Deposit provenance (joined from DepositSource).
  depositSourceUniqueId: uuidSchema.optional(),
  depositSourceLabel: Joi.string().trim().max(DEPOSIT_SOURCE_LABEL_MAX).optional(),

  // Manual-deposit target account (joined from FinancialInstitutionAccounts).
  accountUniqueId: uuidSchema.optional(),

  // Amount / date ranges.
  minAmount: Joi.number().min(0).optional(),
  maxAmount: Joi.number().min(0).optional(),
  depositAmount: Joi.number().min(0).optional(),
  startDate: Joi.date().iso().optional(),
  endDate: Joi.date().iso().optional(),
  // Backwards-compatible aliases for startDate/endDate.
  fromDate: Joi.date().iso().optional(),
  toDate: Joi.date().iso().optional(),
  createdStart: Joi.date().iso().optional(),
  createdEnd: Joi.date().iso().optional(),

  // Deposit URL search.
  depositURL: Joi.string().trim().max(DEPOSIT_URL_MAX).optional(),
  depositURLMatch: Joi.string()
    .valid("contains", "exact", "startswith", "endswith")
    .optional(),
  depositURLCaseSensitive: Joi.boolean().optional(),

  // Direct lookups.
  userDepositUniqueId: uuidSchema.optional(),
  userDepositId: Joi.number().integer().min(1).optional(),

  // Free-text search across user/company identity fields.
  search: Joi.string().trim().max(DEPOSIT_SEARCH_MAX).optional(),

  // Sorting (must match read.service's allow-list).
  sortBy: Joi.string()
    .valid(
      "depositTime",
      "depositAmount",
      "depositStatus",
      "acceptRejectReason",
      "createdAt",
      "userDepositId",
      "userDepositUniqueId",
      "fullName",
      "phoneNumber",
      "email",
    )
    .optional(),
  sortOrder: Joi.string().valid("ASC", "DESC", "asc", "desc").optional(),
}).unknown(false);

