const Joi = require("joi");
const { uuidSchema } = require("../Middleware/Validator");
const { DOMAIN } = require("../Utils/Constants");
const { moneySchema } = require("./Common.schema");

// Mirrors the UserBalance.transactionType ENUM. Keeping the allow-list here
// means a typo returns a 400 instead of reaching MySQL.
const TRANSACTION_TYPES = [
  "Deposit",
  "Commission",
  "Transfer",
  "Refund",
  "Subscription",
  "freeGift",
];

const TRANSACTION_TYPES_SCHEMA = Joi.string()
  .valid(...TRANSACTION_TYPES)
  .messages({
    "any.only": `transactionType must be one of: ${TRANSACTION_TYPES.join(", ")}`,
  });

/**
 * POST /api/finance/userBalance
 *
 * This endpoint creates a balance movement. The controller must route it
 * through prepareAndCreateNewBalance(), which derives the new netBalance from
 * `amount` + `addOrDeduct`. Accepting `netBalance` directly from the client
 * (the previous behaviour) allowed any authenticated caller to write an
 * arbitrary wallet balance, so it is not part of this schema.
 *
 * Unknown keys are stripped by the shared validator; they are never forwarded
 * to the service.
 */
exports.createUserBalance = Joi.object({
  driverUniqueId: uuidSchema.required(),
  amount: moneySchema("amount", { min: 0 }).positive().required(),
  addOrDeduct: Joi.string().valid("add", "deduct").required().messages({
    "any.only": "addOrDeduct must be either 'add' or 'deduct'",
    "any.required": "addOrDeduct is required",
  }),
  transactionUniqueId: uuidSchema.required(),
  transactionType: TRANSACTION_TYPES_SCHEMA.required(),
  isFree: Joi.boolean().optional(),
});

/**
 * PUT /api/finance/userBalance/:userBalanceUniqueId
 *
 * Replaces the ledger row's core fields. This path previously had no body
 * validator at all while the controller spread req.body straight into SQL.
 * netBalance may be negative (driver debt), but it is bounded to DECIMAL(10,2).
 */
exports.updateUserBalance = Joi.object({
  userUniqueId: uuidSchema.required(),
  transactionType: TRANSACTION_TYPES_SCHEMA.required(),
  transactionUniqueId: uuidSchema.required(),
  transactionTime: Joi.date().required(),
  netBalance: moneySchema("netBalance", {
    min: -DOMAIN.MAX_DECIMAL_10_2,
  }).required(),
});

exports.balanceParams = Joi.object({
  userBalanceUniqueId: uuidSchema.required(),
});

exports.userBalanceFilter = Joi.object({
  // query params
}).unknown(true);

exports.lastBalanceParams = Joi.object({
  driverUniqueId: Joi.string().required(),
  fromDate: Joi.string().optional(),
  toDate: Joi.string().optional(),
  length: Joi.string().optional(),
});
