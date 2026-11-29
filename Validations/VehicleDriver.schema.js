const Joi = require("joi");
const { uuidSchema } = require("../Middleware/Validator");
const { PAGINATION } = require("../Utils/Constants");

const driverLinkStatusSchema = Joi.string().valid("active", "inactive");

exports.createVehicleDriver = Joi.object({
  vehicleUniqueId: uuidSchema.required(),
  driverUserUniqueId: uuidSchema.required(),
  // Optional when a company admin creates the link; the service then verifies
  // that the vehicle really belongs to that company's active fleet.
  companyUniqueId: uuidSchema.optional(),
  driverLinkStatus: driverLinkStatusSchema.optional(),
  assignmentStatus: driverLinkStatusSchema.optional(), // legacy alias
  assignmentStartDate: Joi.date().iso().optional(),
  assignmentEndDate: Joi.date().iso().allow(null).optional(),
  status: Joi.number().integer().optional(),
}).unknown(true);

exports.updateVehicleDriver = Joi.object({
  vehicleUniqueId: uuidSchema.optional(),
  driverUserUniqueId: uuidSchema.optional(),
  companyUniqueId: uuidSchema.optional(),
  driverLinkStatus: driverLinkStatusSchema.optional(),
  assignmentStatus: driverLinkStatusSchema.optional(), // legacy alias
  assignmentStartDate: Joi.date().iso().optional(),
  assignmentEndDate: Joi.date().iso().allow(null).optional(),
  status: Joi.number().integer().optional(),
}).unknown(true);

exports.vehicleDriverQuery = Joi.object({
  vehicleUniqueId: uuidSchema.optional(),
  userUniqueId: uuidSchema.optional(),
  // The controller resolves these aliases to the authenticated user (or clears
  // the filter for "all"), so they must survive query validation.
  driverUserUniqueId: Joi.alternatives()
    .try(uuidSchema, Joi.string().valid("self", "all"))
    .optional(),
  driverLinkStatus: driverLinkStatusSchema.optional(),
  assignmentStatus: driverLinkStatusSchema.optional(), // legacy alias
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(PAGINATION.MAX_PAGE_SIZE).default(PAGINATION.DEFAULT_PAGE_SIZE),
}).unknown(true);

exports.deleteVehicleDriver = Joi.object({
  // Optional, but when supplied the service verifies the vehicle is in that
  // company's active fleet before deleting the link.
  companyUniqueId: uuidSchema.optional(),
}).unknown(true);

exports.vehicleDriverParams = Joi.object({
  vehicleDriverUniqueId: uuidSchema.required(),
});
