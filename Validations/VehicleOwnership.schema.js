const Joi = require("joi");
const { uuidSchema } = require("../Middleware/Validator");
const { PAGINATION } = require("../Utils/Constants");

// VehicleOwnership.roleId is the owner type:
//   2 = driver
//   4 = vehicle owner (non-driver individual)
//   8 = company
const ownerRoleId = Joi.number().integer().valid(2, 4, 8);

exports.createVehicleOwnership = Joi.object({
  vehicleUniqueId: uuidSchema.required(),
  ownerUniqueId: uuidSchema.optional(),
  ownerUserUniqueId: uuidSchema.optional(), // legacy alias
  userUniqueId: uuidSchema.optional(), // legacy alias
  roleId: ownerRoleId.optional(),
  ownershipStartDate: Joi.date().iso().optional(),
  ownershipEndDate: Joi.date().iso().allow(null).optional(),
  vehicleOwnershipCreatedBy: uuidSchema.optional(),
})
  .or("ownerUniqueId", "ownerUserUniqueId", "userUniqueId")
  .unknown(false);

exports.updateVehicleOwnership = Joi.object({
  vehicleUniqueId: uuidSchema.optional(),
  ownerUniqueId: uuidSchema.optional(),
  ownerUserUniqueId: uuidSchema.optional(), // legacy alias
  userUniqueId: uuidSchema.optional(), // legacy alias
  roleId: ownerRoleId.optional(),
  ownershipStartDate: Joi.date().iso().optional(),
  ownershipEndDate: Joi.date().iso().allow(null).optional(),
  vehicleOwnershipUpdatedBy: uuidSchema.optional(),
})
  .min(1)
  .unknown(false);

exports.ownershipParams = Joi.object({
  ownershipUniqueId: uuidSchema.required(),
});

exports.ownershipQuery = Joi.object({
  ownershipUniqueId: uuidSchema.optional(),
  vehicleUniqueId: uuidSchema.optional(),
  ownerUniqueId: uuidSchema.optional(),
  userUniqueId: uuidSchema.optional(), // legacy alias
  roleId: ownerRoleId.optional(),
  licensePlate: Joi.string().optional(),
  search: Joi.string().optional(),
  hasOwner: Joi.boolean().optional(),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number()
    .integer()
    .min(1)
    .max(PAGINATION.MAX_PAGE_SIZE)
    .default(PAGINATION.DEFAULT_PAGE_SIZE),
  includePagination: Joi.boolean().optional(),
}).unknown(true);
