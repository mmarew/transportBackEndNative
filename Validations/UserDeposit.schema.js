const Joi = require("joi");
const { uuidSchema } = require("../Middleware/Validator");
const { PAGINATION, DOMAIN } = require("../Utils/Constants");

exports.createUserDeposit = Joi.object({
  depositAmount: Joi.number().min(0).required(),
  accountUniqueId: uuidSchema.required(),
  ownerType: Joi.string().valid("DRIVER", "COMPANY").optional(),
  userUniqueId: uuidSchema.optional(),
  driverUniqueId: uuidSchema.optional(),
  externalTransactionId: Joi.string()
    .trim()
    .max(255)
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
    .max(255)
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
  acceptRejectReason: Joi.string().optional().allow(""),
}).unknown(false);

exports.depositParams = Joi.object({
  userDepositUniqueId: uuidSchema.required(),
});

exports.updateDepositStatus = Joi.object({
  userDepositUniqueId: uuidSchema.required(),
  depositStatus: Joi.string()
    .valid("pending", "approved", "rejected")
    .required(), // Adjust allowed values
  acceptRejectReason: Joi.string().optional().allow(""),
}).unknown(true);

exports.initiateSantimPay = Joi.object({
  // SantimPay rejects amounts below 5 ETB at the gateway, so validate here to
  // return a 400 instead of letting the upstream rejection become a 500.
  depositAmount: Joi.number().min(DOMAIN.MIN_SANTIMPAY_DEPOSIT).required(),
  // Optional override; falls back to the authenticated user's phone number.
  phoneNumber: Joi.string().trim().max(20).optional().allow(""),
}).unknown(true);

exports.initiateYagoutPay = Joi.object({
  depositAmount: Joi.number().min(DOMAIN.MIN_YAGOUTPAY_DEPOSIT).required(),
  // Optional: the app may pay for a different number than the profile one.
  phoneNumber: Joi.string().trim().max(20).optional().allow(""),
  description: Joi.string().trim().max(500).optional().allow(""),
}).unknown(false);

exports.getSignedToken = Joi.object({
  depositAmount: Joi.number().min(1).required(),
  reason: Joi.string().optional(),
}).unknown(true);

exports.getDepositQuery = Joi.object({
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number()
    .integer()
    .min(1)
    .max(PAGINATION.MAX_PAGE_SIZE)
    .default(PAGINATION.DEFAULT_PAGE_SIZE),
  driverUniqueId: Joi.alternatives()
    .try(Joi.string().valid("self"), uuidSchema)
    .optional(),
  userUniqueId: Joi.alternatives()
    .try(Joi.string().valid("self"), uuidSchema)
    .optional(),
  ownerType: Joi.string().valid("DRIVER", "COMPANY").optional(),
  depositStatus: Joi.string().optional(),
  fromDate: Joi.date().iso().optional(),
  toDate: Joi.date().iso().optional(),
  minAmount: Joi.number().min(0).optional(),
  maxAmount: Joi.number().min(0).optional(),
}).unknown(true);
