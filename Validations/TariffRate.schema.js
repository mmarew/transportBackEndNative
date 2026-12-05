const Joi = require("joi");
const { uuidSchema } = require("../Middleware/Validator");
const { PAGINATION, DOMAIN } = require("../Utils/Constants");
const {
  requiredTextSchema,
  optionalTextSchema,
  moneySchema,
  dateAfter,
} = require("./Common.schema");

// TariffRate.tariffRateName is VARCHAR(255), description is TEXT, and the three
// rates are DECIMAL(10,2).
const TARIFF_RATE_NAME_MAX = DOMAIN.MAX_VARCHAR_LENGTH;

exports.createTariffRate = Joi.object({
  tariffRateName: requiredTextSchema(
    "tariffRateName",
    TARIFF_RATE_NAME_MAX,
  ),
  standingTariffRate: moneySchema("standingTariffRate", { min: 0 }).required(),
  journeyTariffRate: moneySchema("journeyTariffRate", { min: 0 }).required(),
  timingTariffRate: moneySchema("timingTariffRate", { min: 0 }).required(),
  tariffRateEffectiveDate: Joi.date().required(),
  tariffRateExpirationDate: Joi.date()
    .min(Joi.ref("tariffRateEffectiveDate"))
    .required()
    .messages({
      "date.min":
        "tariffRateExpirationDate must be on or after tariffRateEffectiveDate",
    }),
  tariffRateDescription: requiredTextSchema(
    "tariffRateDescription",
    DOMAIN.MAX_LONG_TEXT_LENGTH,
  ),
}).unknown(true);

exports.updateTariffRate = Joi.object({
  tariffRateName: optionalTextSchema(
    "tariffRateName",
    TARIFF_RATE_NAME_MAX,
  ),
  standingTariffRate: moneySchema("standingTariffRate", { min: 0 }).optional(),
  journeyTariffRate: moneySchema("journeyTariffRate", { min: 0 }).optional(),
  timingTariffRate: moneySchema("timingTariffRate", { min: 0 }).optional(),
  tariffRateEffectiveDate: Joi.date().optional(),
  tariffRateExpirationDate: dateAfter(
    "tariffRateExpirationDate",
    "tariffRateEffectiveDate",
    "tariffRateExpirationDate must be on or after tariffRateEffectiveDate",
  ).optional(),
  tariffRateDescription: optionalTextSchema(
    "tariffRateDescription",
    DOMAIN.MAX_LONG_TEXT_LENGTH,
  ),
}).unknown(true);

exports.tariffRateParams = Joi.object({
  tariffRateUniqueId: uuidSchema.optional(),
  id: uuidSchema.optional(),
}).xor("tariffRateUniqueId", "id");

exports.getTariffRatesByFiltersQuery = Joi.object({
  tariffRateUniqueId: uuidSchema.optional(),
  tariffRateName: Joi.string().optional(),
  page: Joi.number().integer().min(1).optional(),
  limit: Joi.number().integer().min(1).max(PAGINATION.MAX_PAGE_SIZE).optional(),
  sortBy: Joi.string()
    .valid(
      "tariffRateId",
      "tariffRateName",
      "tariffRateCreatedAt",
      "tariffRateEffectiveDate",
      "tariffRateExpirationDate",
    )
    .optional(),
  sortOrder: Joi.string().valid("ASC", "DESC", "asc", "desc").optional(),
}).unknown(true);
