const Joi = require("joi");
const { strictPhoneSchema } = require("./Phone.schema");
const { textSchema } = require("./Common.schema");

// SMSSender stores phoneNumber VARCHAR(50) and password VARCHAR(255).
// The previous schema validated a nonexistent `senderName` field while the
// controller actually reads `phoneNumber` and `password`, so neither was
// checked. `password` is hashed before storage, but it is still capped so a
// single request cannot send an arbitrarily large body to bcrypt.
const PASSWORD_MAX = 255;

exports.createSMSSender = Joi.object({
  phoneNumber: strictPhoneSchema("phoneNumber").required(),
  password: textSchema("password", PASSWORD_MAX).min(1).required(),
}).unknown(true);

exports.updateSMSSender = Joi.object({
  phoneNumber: strictPhoneSchema("phoneNumber").optional(),
  password: textSchema("password", PASSWORD_MAX).min(1).optional(),
}).unknown(true);

exports.smsSenderParams = Joi.object({
  id: Joi.number().integer().required(),
});
