const Joi = require("joi");
const { uuidSchema } = require("../Middleware/Validator");
const {
  requiredTextSchema,
  optionalTextSchema,
} = require("./Common.schema");

// Column sizes: institutionName/accountHolderName VARCHAR(100),
// accountNumber VARCHAR(50).
const INSTITUTION_NAME_MAX = 100;
const ACCOUNT_HOLDER_NAME_MAX = 100;
const ACCOUNT_NUMBER_MAX = 50;

exports.createAccount = Joi.object({
  institutionName: requiredTextSchema("institutionName", INSTITUTION_NAME_MAX),
  accountNumber: requiredTextSchema("accountNumber", ACCOUNT_NUMBER_MAX),
  accountHolderName: requiredTextSchema(
    "accountHolderName",
    ACCOUNT_HOLDER_NAME_MAX,
  ),
}).unknown(true);

exports.updateAccount = Joi.object({
  institutionName: optionalTextSchema("institutionName", INSTITUTION_NAME_MAX),
  accountNumber: optionalTextSchema("accountNumber", ACCOUNT_NUMBER_MAX),
  accountHolderName: optionalTextSchema(
    "accountHolderName",
    ACCOUNT_HOLDER_NAME_MAX,
  ),
}).unknown(true);

exports.accountParams = Joi.object({
  accountUniqueId: uuidSchema.required(),
});

exports.getAccountsQuery = Joi.object({
  // Possibly filter by user
  userUniqueId: uuidSchema.optional(),
}).unknown(true);
