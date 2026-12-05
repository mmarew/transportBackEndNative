"use strict";

const Joi = require("joi");
const { DOMAIN } = require("../Utils/Constants");

/**
 * Shared, strict schemas for values that are written, stored, or used as an
 * identity (names, email, coordinates, money, quantities, free text).
 *
 * Keep this file for WRITE paths only. Read-only search filters deliberately
 * stay looser (see Phone.schema.js's `phoneSearchSchema` and the query schemas)
 * because partial input such as "09" or "Bah" is legitimate there.
 *
 * Text is trimmed, capped to the underlying column length, and rejected when it
 * contains ASCII control characters. Unicode letters and combining marks —
 * including Amharic — are preserved.
 */

// NUL, TAB, LF, CR, DEL and the rest of the C0/C1 control ranges. \s is not
// used because it would also reject ordinary spaces inside a name.
// eslint-disable-next-line no-control-regex
const TEXT_PATTERN = /^[^\u0000-\u001F\u007F]*$/;

const textMessages = (fieldName, max) => ({
  "string.base": `${fieldName} must be a string`,
  "string.empty": `${fieldName} cannot be empty`,
  "string.min": `${fieldName} cannot be empty`,
  "string.max": `${fieldName} must be at most ${max} characters`,
  "string.pattern.base": `${fieldName} must not contain control characters`,
});

const textSchema = (
  fieldName,
  max = DOMAIN.MAX_VARCHAR_LENGTH,
  { allowEmpty = false } = {},
) => {
  let schema = Joi.string()
    .trim()
    .max(max)
    .pattern(TEXT_PATTERN)
    .messages(textMessages(fieldName, max));

  if (allowEmpty) {
    schema = schema.allow("", null);
  }

  return schema;
};

const requiredTextSchema = (
  fieldName,
  max = DOMAIN.MAX_VARCHAR_LENGTH,
) => textSchema(fieldName, max).required();

const optionalTextSchema = (
  fieldName,
  max = DOMAIN.MAX_VARCHAR_LENGTH,
) => textSchema(fieldName, max, { allowEmpty: true }).optional();

/**
 * Person/entity names: at least one non-space character, Unicode-safe, with the
 * same control-character and length rules as every other stored string.
 */
const nameSchema = (
  fieldName = "fullName",
  max = DOMAIN.MAX_VARCHAR_LENGTH,
) => textSchema(fieldName, max).min(1);

const requiredNameSchema = (
  fieldName = "fullName",
  max = DOMAIN.MAX_VARCHAR_LENGTH,
) => nameSchema(fieldName, max).required();

const optionalNameSchema = (
  fieldName = "fullName",
  max = DOMAIN.MAX_VARCHAR_LENGTH,
) => nameSchema(fieldName, max).allow("", null).optional();

/**
 * Email as an identity/contact value. Lowercased so registration, login and
 * account lookup all compare the same stored form (the DB collation is already
 * case-insensitive, but normalizing at the boundary keeps new rows consistent).
 */
const emailSchema = (fieldName = "email") =>
  Joi.string()
    .trim()
    .lowercase()
    .email()
    .max(DOMAIN.MAX_VARCHAR_LENGTH)
    .messages({
      "string.base": `${fieldName} must be a string`,
      "string.email": `${fieldName} must be a valid email address`,
      "string.max": `${fieldName} must be at most ${DOMAIN.MAX_VARCHAR_LENGTH} characters`,
    });

const requiredEmailSchema = (fieldName = "email") =>
  emailSchema(fieldName).required();

const optionalEmailSchema = (fieldName = "email") =>
  emailSchema(fieldName).allow("", null).optional();

const latitudeSchema = (fieldName = "latitude") =>
  Joi.number()
    .min(DOMAIN.LATITUDE_MIN)
    .max(DOMAIN.LATITUDE_MAX)
    .messages({
      "number.base": `${fieldName} must be a number`,
      "number.min": `${fieldName} must be between ${DOMAIN.LATITUDE_MIN} and ${DOMAIN.LATITUDE_MAX}`,
      "number.max": `${fieldName} must be between ${DOMAIN.LATITUDE_MIN} and ${DOMAIN.LATITUDE_MAX}`,
    });

const longitudeSchema = (fieldName = "longitude") =>
  Joi.number()
    .min(DOMAIN.LONGITUDE_MIN)
    .max(DOMAIN.LONGITUDE_MAX)
    .messages({
      "number.base": `${fieldName} must be a number`,
      "number.min": `${fieldName} must be between ${DOMAIN.LONGITUDE_MIN} and ${DOMAIN.LONGITUDE_MAX}`,
      "number.max": `${fieldName} must be between ${DOMAIN.LONGITUDE_MIN} and ${DOMAIN.LONGITUDE_MAX}`,
    });

/**
 * A nested { latitude, longitude, description } location.
 *
 * `description` is the human-readable place. `descriptionRequired` mirrors the
 * caller's contract: shipper origin/destination need it, a driver's raw GPS fix
 * does not. Unknown sibling keys (the browser/app GPS coords object) are
 * stripped by the shared validator, not persisted.
 */
const locationSchema = ({
  descriptionRequired = false,
  descriptionMax = DOMAIN.MAX_VARCHAR_LENGTH,
} = {}) => {
  const description = descriptionRequired
    ? requiredTextSchema("description", descriptionMax)
    : optionalTextSchema("description", descriptionMax);

  return Joi.object({
    latitude: latitudeSchema().required(),
    longitude: longitudeSchema().required(),
    description,
  }).required();
};

/**
 * Money stored in DECIMAL(10,2). Defaults to the shipping/balance ceiling
 * (99,999,999.99); commission uses DOMAIN.MAX_MONEY_AMOUNT explicitly.
 */
const moneySchema = (fieldName = "amount", { min = 0, max } = {}) =>
  Joi.number()
    .precision(DOMAIN.DECIMAL_PLACES)
    .min(min)
    .max(max ?? DOMAIN.MAX_DECIMAL_10_2)
    .messages({
      "number.base": `${fieldName} must be a number`,
      "number.min": `${fieldName} must be at least ${min}`,
      "number.max": `${fieldName} cannot exceed ${max ?? DOMAIN.MAX_DECIMAL_10_2}`,
    });

const positiveMoneySchema = (fieldName = "amount") =>
  moneySchema(fieldName, { min: 0 }).positive();

/**
 * Quantity stored in DECIMAL(15,2) (for example shippableItemQtyInQuintal).
 */
const quantitySchema = (fieldName = "quantity", { min = 0 } = {}) =>
  Joi.number()
    .precision(DOMAIN.DECIMAL_PLACES)
    .min(min)
    .max(DOMAIN.MAX_DECIMAL_15_2)
    .messages({
      "number.base": `${fieldName} must be a number`,
      "number.min": `${fieldName} must be at least ${min}`,
      "number.max": `${fieldName} is too large`,
    });

/**
 * A date field that must be on/after `referenceField` when that field is also
 * present in the payload. Without the `Joi.exist()` guard a partial update that
 * sends only the later date would fail with "references ... which must have a
 * valid date format" instead of accepting the unrelated field.
 */
const dateAfter = (
  fieldName,
  referenceField,
  message = `${fieldName} must be on or after ${referenceField}`,
) =>
  Joi.date()
    .iso()
    .when(Joi.ref(referenceField), {
      is: Joi.exist(),
      then: Joi.date()
        .iso()
        .min(Joi.ref(referenceField))
        .messages({ "date.min": message }),
      otherwise: Joi.date().iso(),
    });

module.exports = {
  textSchema,
  requiredTextSchema,
  optionalTextSchema,
  nameSchema,
  requiredNameSchema,
  optionalNameSchema,
  emailSchema,
  requiredEmailSchema,
  optionalEmailSchema,
  latitudeSchema,
  longitudeSchema,
  locationSchema,
  moneySchema,
  positiveMoneySchema,
  quantitySchema,
  dateAfter,
};
