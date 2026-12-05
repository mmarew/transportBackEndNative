const Joi = require("joi");
const { DOMAIN, PAGINATION } = require("../Utils/Constants");
const { uuidSchema } = require("../Middleware/Validator");
const {
  optionalStrictPhoneSchema,
} = require("./Phone.schema");
const {
  optionalNameSchema,
  optionalEmailSchema,
  optionalTextSchema,
} = require("./Common.schema");

const deliveryConfirmationStatus = Joi.string().valid(
  "PENDING",
  "CONFIRMED",
  "DISPUTED",
);
const deliveryConfirmationCondition = Joi.string().valid(
  "GOOD",
  "DAMAGED",
  "PARTIAL",
);

const receiverPhoneNumberSchema = optionalStrictPhoneSchema(
  "receiverPhoneNumber",
);

// Multipart forms send every text field as a string, so numeric fields must
// also accept empty strings (absent optional values arrive as "").
const optionalNumber = Joi.number().allow("", null).optional();

// Units accepted for deliveredQuantity — matches the domain used across the
// platform. Enforced at the API boundary so invalid values return a clean 400
// instead of surfacing as a MySQL error.
const quantityUnit = Joi.string()
  .valid("quintal", "kg", "piece")
  .max(30)
  .optional()
  .allow("", null);

exports.createDeliveryConfirmation = Joi.object({
  journeyUniqueId: uuidSchema.required(),
  // Either reference an existing user OR provide receiver phone + full name
  // (phone is the primary identity — the user is created on the fly if missing).
  receiverUserUniqueId: uuidSchema.optional().allow("", null),
  receiverPhoneNumber: receiverPhoneNumberSchema,
  receiverFullName: optionalNameSchema("receiverFullName", 100),
  receiverEmail: optionalEmailSchema("receiverEmail"),
  deliveredQuantity: optionalNumber.min(0),
  quantityUnit,
  condition: deliveryConfirmationCondition.default("GOOD"),
  // Shipper-initiated POD: present ONLY with status CONFIRMED (Tier B self-declaration;
  // the receiver of record defaults to the shipper server-side).
  shipperSignature: Joi.string().max(2000000).optional().allow("", null),
  status: deliveryConfirmationStatus.optional().allow(""),
  notes: optionalTextSchema("notes", DOMAIN.MAX_LONG_TEXT_LENGTH),
  latitude: optionalNumber.min(DOMAIN.LATITUDE_MIN).max(DOMAIN.LATITUDE_MAX),
  longitude: optionalNumber.min(DOMAIN.LONGITUDE_MIN).max(DOMAIN.LONGITUDE_MAX),
})
  .unknown(true)
  .oxor("receiverUserUniqueId", "receiverPhoneNumber")
  .and("receiverPhoneNumber", "receiverFullName");

// Tier A: OTP binding the on-road receiver signature. Clients may send the
// 6-digit code as a number or a string; coerce to string before validation.
const otpCodeSchema = Joi.alternatives()
  .try(
    Joi.string().pattern(/^\d{6}$/),
    Joi.number().integer().min(100000).max(999999).cast("string"),
  )
  .optional()
  .allow("")
  .messages({ "alternatives.types": "Invalid OTP code (must be 6 digits)" });

// Signatures are PNG base64 (data URIs) — can be large; TEXT columns hold them.
const signatureSchema = Joi.string().max(2000000).optional().allow("", null);

exports.updateDeliveryConfirmation = Joi.object({
  status: deliveryConfirmationStatus.optional(),
  deliveredQuantity: optionalNumber.min(0),
  quantityUnit,
  condition: deliveryConfirmationCondition.optional(),
  shipperSignature: signatureSchema,
  statement: optionalTextSchema("statement", DOMAIN.MAX_LONG_TEXT_LENGTH),
  otpCode: otpCodeSchema,
  notes: optionalTextSchema("notes", DOMAIN.MAX_LONG_TEXT_LENGTH),
  latitude: optionalNumber.min(DOMAIN.LATITUDE_MIN).max(DOMAIN.LATITUDE_MAX),
  longitude: optionalNumber.min(DOMAIN.LONGITUDE_MIN).max(DOMAIN.LONGITUDE_MAX),
}).unknown(true);

exports.deliveryConfirmationParams = Joi.object({
  deliveryConfirmationUniqueId: uuidSchema.required(),
}).unknown(true);

exports.getDeliveryConfirmationsQuery = Joi.object({
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number()
    .integer()
    .min(1)
    .max(PAGINATION.MAX_PAGE_SIZE)
    .default(PAGINATION.DEFAULT_PAGE_SIZE),
  deliveryConfirmationUniqueId: uuidSchema.optional().allow(""),
  journeyUniqueId: uuidSchema.optional().allow(""),
  receiverUserUniqueId: uuidSchema.optional().allow(""),
  status: deliveryConfirmationStatus.optional().allow(""),
}).unknown(true);

/**
 * Validation schema for submitting receipt photos (receipt-based POD).
 *
 * The driver submits this after completing a journey where `isPodRequired=true`.
 * The confirmation is auto-confirmed immediately (source='RECEIPT_AUTO').
 * Actual photo files are handled by multer middleware (`photos[]` field).
 *
 * @see {@link module:Services/DeliveryConfirmation.service.submitReceiptPhotos}
 */
exports.submitReceiptConfirmation = Joi.object({
  journeyUniqueId: uuidSchema.required(),
  notes: optionalTextSchema("notes", DOMAIN.MAX_LONG_TEXT_LENGTH),
  latitude: optionalNumber.min(DOMAIN.LATITUDE_MIN).max(DOMAIN.LATITUDE_MAX),
  longitude: optionalNumber.min(DOMAIN.LONGITUDE_MIN).max(DOMAIN.LONGITUDE_MAX),
  deliveredQuantity: optionalNumber.min(0),
  quantityUnit,
  condition: deliveryConfirmationCondition.default("GOOD"),
}).unknown(true);
