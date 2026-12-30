const Joi = require("joi");
const { uuidSchema } = require("../Middleware/Validator");
const { PAGINATION, VEHICLE_REGISTRATION } = require("../Utils/Constants");
const {
  requiredTextSchema,
  optionalTextSchema,
  optionalNameSchema,
} = require("./Common.schema");

// Vehicle.licensePlate and Vehicle.color are VARCHAR(50). Capping here keeps an
// overlong value a clean 400 instead of a MySQL data-too-long error (500).
const LICENSE_PLATE_MAX = 50;
const VEHICLE_COLOR_MAX = 50;

// Create vehicle payload (matches Vehicle.service expectations)
exports.createVehicle = Joi.object({
  vehicleTypeUniqueId: uuidSchema.required(),
  licensePlate: requiredTextSchema("licensePlate", LICENSE_PLATE_MAX),
  color: requiredTextSchema("color", VEHICLE_COLOR_MAX),
  // Optional: Automatically assign this vehicle to a company fleet during creation
  companyUniqueId: uuidSchema.optional(),
  isDriverOwnerOfVehicle: Joi.boolean().optional(),
  ownerUserUniqueId: uuidSchema.optional(),
  ownerFullName: optionalNameSchema("ownerFullName").optional(),
  ownerPhoneNumber: Joi.string()
    .trim()
    .pattern(/^\+2519\d{8}$/)
    .messages({
      "string.pattern.base":
        "ownerPhoneNumber must be +251 followed by 9 digits starting with 9",
    })
    .optional(),
  // keep unknown for any additional fields
}).unknown(true);

exports.updateVehicle = Joi.object({
  vehicleTypeUniqueId: uuidSchema.optional(),
  color: optionalTextSchema("color", VEHICLE_COLOR_MAX),
  licensePlate: optionalTextSchema("licensePlate", LICENSE_PLATE_MAX),
  // Add other fields if needed for update
}).unknown(true);

exports.vehicleUniqueIdParam = Joi.object({
  vehicleUniqueId: uuidSchema.required(),
});

exports.assignVehicleCompany = Joi.object({
  companyUniqueId: uuidSchema.required(),
}).unknown(false);

exports.driverUserUniqueIdParam = Joi.object({
  driverUserUniqueId: Joi.alternatives()
    .try(
      uuidSchema,
      Joi.string().valid(
        VEHICLE_REGISTRATION.SELF,
        VEHICLE_REGISTRATION.NO_DRIVER,
      ),
    )
    .required(),
});

// Filter schema for vehicles
exports.getVehiclesQuery = Joi.object({
  vehicleUniqueId: uuidSchema.optional(),
  driverUserUniqueId: uuidSchema.optional(),
  ownerUserUniqueId: uuidSchema.optional(),
  vehicleTypeUniqueId: uuidSchema.optional(),
  licensePlate: Joi.string().optional(),
  color: Joi.string().optional(),
  search: Joi.string().optional(),
  status: Joi.string().trim().max(50).optional(),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number()
    .integer()
    .min(1)
    .max(PAGINATION.MAX_PAGE_SIZE)
    .default(PAGINATION.DEFAULT_PAGE_SIZE),
}).unknown(true);
