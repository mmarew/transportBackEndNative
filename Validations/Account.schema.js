const Joi = require("joi");
const { optionalStrictPhoneSchema } = require("./Phone.schema");
const { optionalEmailSchema } = require("./Common.schema");
const { usersRoles } = require("../Utils/ListOfSeedData");

// Highest seeded role id; queue org admins (11) and queue dispatchers (12)
// were previously rejected by a hard-coded max(10).
const MAX_ROLE_ID = Math.max(...Object.values(usersRoles));

exports.accountStatusParams = Joi.object({
  ownerUserUniqueId: Joi.alternatives()
    .try(
      Joi.string().valid("self").messages({
        "any.only": "ownerUserUniqueId must be 'self' or a valid UUID",
      }),
      Joi.string().uuid({ version: "uuidv4" }).messages({
        "string.uuid": "ownerUserUniqueId must be a valid UUID",
        "string.base": "ownerUserUniqueId must be a string",
      }),
    )
    .optional()
    .messages({
      "alternatives.match": "ownerUserUniqueId must be 'self' or a valid UUID",
    }),

  phoneNumber: optionalStrictPhoneSchema("phoneNumber"),

  email: optionalEmailSchema("email"),

  roleId: Joi.number().integer().min(1).max(MAX_ROLE_ID).required().messages({
    "number.base": "roleId must be a number",
    "number.integer": "roleId must be an integer",
    "number.min": "roleId must be at least 1",
    "number.max": `roleId must be at most ${MAX_ROLE_ID}`,
    "any.required": "roleId is required",
  }),

  enableDocumentChecks: Joi.boolean().optional().default(true).messages({
    "boolean.base": "enableDocumentChecks must be a boolean",
  }),
})
  .custom((value, helpers) => {
    // Custom validation: at least one user identifier must be provided
    const { ownerUserUniqueId, phoneNumber, email } = value;
    if (!ownerUserUniqueId && !phoneNumber && !email) {
      return helpers.message(
        "At least one user identifier (ownerUserUniqueId, phoneNumber, or email) must be provided",
      );
    }
    return value;
  })
  .unknown(true);
