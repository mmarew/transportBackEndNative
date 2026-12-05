const Joi = require("joi");
const { DOMAIN, PAGINATION } = require("../Utils/Constants");
const { uuidSchema } = require("../Middleware/Validator");
const { optionalTextSchema } = require("./Common.schema");

// Rating.comment is TEXT; cap it so a single request cannot write an unbounded
// blob or exhaust the column in one go.
const RATING_COMMENT_MAX = DOMAIN.MAX_LONG_TEXT_LENGTH;

exports.createRating = Joi.object({
  ratedUserUniqueId: uuidSchema.required(),
  ratingValue: Joi.number().min(1).max(DOMAIN.MAX_RATING).required(),
  comment: optionalTextSchema("comment", RATING_COMMENT_MAX),
  // Check controller if journeyUniqueId is needed
}).unknown(true);

exports.updateRating = Joi.object({
  ratingValue: Joi.number().min(1).max(DOMAIN.MAX_RATING).optional(),
  comment: optionalTextSchema("comment", RATING_COMMENT_MAX),
}).unknown(true);

exports.ratingParams = Joi.object({
  id: Joi.alternatives().try(uuidSchema, Joi.number()).required(),
});

exports.getRatingsQuery = Joi.object({
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(PAGINATION.MAX_PAGE_SIZE).default(PAGINATION.DEFAULT_PAGE_SIZE),
  search: Joi.string().optional().allow(""),
  // Add other filters
}).unknown(true);
