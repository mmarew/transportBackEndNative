"use strict";

const Joi = require("joi");
const { DOMAIN } = require("../Utils/Constants");
const {
  isValidPhoneNumber,
  phoneValidationMessage,
} = require("../Utils/PhoneNumber");

/**
 * Shared phone-number Joi schemas.
 *
 * `strictPhoneSchema` is for values that are written, stored, or used as an
 * identity (user phone, company phone, receiver phone, shipper phone, queue
 * driver phone). It enforces the same 9-15 digit contract as the service-level
 * guard in Utils/PhoneNumber.js.
 *
 * `phoneSearchSchema` is for read-only search filters where partial input such
 * as "0912" is legitimate. It still trims, caps length, and blocks letters and
 * control characters.
 */

const strictPhoneSchema = (fieldName = "phoneNumber") =>
  Joi.string()
    .trim()
    .max(DOMAIN.MAX_PHONE_LENGTH)
    .custom((value, helpers) => {
      if (!isValidPhoneNumber(value)) {
        return helpers.error("string.pattern.base");
      }
      return value;
    })
    .messages({
      "string.pattern.base": phoneValidationMessage(fieldName),
      "string.empty": phoneValidationMessage(fieldName),
      "string.max": phoneValidationMessage(fieldName),
    });

const optionalStrictPhoneSchema = (fieldName = "phoneNumber") =>
  strictPhoneSchema(fieldName).allow("", null).optional();

const phoneSearchSchema = (fieldName = "phone") =>
  Joi.string()
    .trim()
    .max(DOMAIN.MAX_PHONE_LENGTH)
    .pattern(/^\+?[0-9 ()-]*$/)
    .allow("", null)
    .optional()
    .messages({
      "string.pattern.base": `${fieldName} must contain only phone-number characters`,
      "string.max": `${fieldName} is too long`,
    });

module.exports = {
  strictPhoneSchema,
  optionalStrictPhoneSchema,
  phoneSearchSchema,
};
