"use strict";
const Joi = require("joi");
const { uuidSchema } = require("../Middleware/Validator");
const { currentDate } = require("../Utils/CurrentDate");
const { PAGINATION } = require("../Utils/Constants");

/**
 * POST /api/company/fleet  — Assign a vehicle to a company fleet.
 *
 * @property {string} companyUniqueId      - UUID of the transport company (required)
 * @property {string} vehicleUniqueId      - UUID of the vehicle to assign (required)
 * @property {string} [assignmentStartDate] - ISO date the assignment starts.
 *                                            Defaults to today if omitted.
 * @property {string} [assignmentEndDate]  - ISO date the assignment ends (open-ended if null)
 */
exports.assignVehicle = Joi.object({
  companyUniqueId: uuidSchema.required(),
  vehicleUniqueId: uuidSchema.required(),
  assignmentStartDate: Joi.date()
    .iso()
    .default(() => currentDate())
    .optional(),
  assignmentEndDate: Joi.date().iso().optional().allow(null),
}).unknown(true);

const fleetAvailabilityStatusSchema = Joi.string().valid("active", "inactive");
const fleetApprovalStatusSchema = Joi.string().valid(
  "pending",
  "approved",
  "rejected",
);

exports.companyVehicleParams = Joi.object({
  companyVehicleUniqueId: uuidSchema.required(),
});

exports.getCompanyVehiclesQuery = Joi.object({
  companyUniqueId: uuidSchema.optional(),
  vehicleUniqueId: uuidSchema.optional(),
  fleetAvailabilityStatus: fleetAvailabilityStatusSchema.optional(),
  assignmentStatus: fleetAvailabilityStatusSchema.optional(), // legacy alias
  approvalStatus: fleetApprovalStatusSchema.optional(),
  // Independent of the fleet-pool flag; active uses the driver's current role status.
  driverStatus: Joi.string().valid("all", "active", "inactive").optional(),
  search: Joi.string().trim().max(100).allow("").optional(),
  sortBy: Joi.string()
    .valid(
      "licensePlate",
      "vehicleTypeName",
      "driverFullName",
      "assignmentStatus",
      "documentExpiry",
      "lastActivity",
      "nextServiceDueDate",
    )
    .optional(),
  sortOrder: Joi.string().valid("asc", "desc").optional(),
  expiringSoon: Joi.boolean().optional(),
  maintenanceDue: Joi.boolean().optional(),
  // Radius search around a point. lat and lng must be sent together.
  lat: Joi.number().min(-90).max(90).optional(),
  lng: Joi.number().min(-180).max(180).optional(),
  radiusKm: Joi.number().min(0.1).max(200).optional(),
  page: Joi.number().integer().min(1).default(1).optional(),
  limit: Joi.number().integer().min(1).max(PAGINATION.MAX_PAGE_SIZE).default(PAGINATION.DEFAULT_PAGE_SIZE).optional(),
})
  .with("lat", "lng")
  .with("lng", "lat")
  .unknown(true);

exports.getFleetReportQuery = Joi.object({
  companyUniqueId: uuidSchema.optional(),
  fromDate: Joi.date().iso().optional(),
  toDate: Joi.date().iso().optional(),
}).unknown(true);

exports.moveVehicle = Joi.object({
  companyUniqueId: uuidSchema.required(),
  vehicleUniqueId: uuidSchema.required(),
  assignmentStartDate: Joi.date()
    .iso()
    .default(() => currentDate())
    .optional(),
  assignmentEndDate: Joi.date().iso().optional().allow(null),
}).unknown(true);

// PATCH /api/company/fleet/:companyVehicleUniqueId — partial assignment update.
exports.updateCompanyVehicle = Joi.object({
  fleetAvailabilityStatus: fleetAvailabilityStatusSchema.optional(),
  assignmentStatus: fleetAvailabilityStatusSchema.optional(), // legacy alias
  assignmentStartDate: Joi.date().iso().optional(),
  assignmentEndDate: Joi.date().iso().optional().allow(null),
})
  .min(1)
  .unknown(false)
  .messages({
    "object.min": "Provide at least one field to update: fleetAvailabilityStatus, assignmentStartDate or assignmentEndDate",
    "object.unknown": "Unknown field provided",
  });

// POST /api/company/fleet/:companyVehicleUniqueId/replace-driver
exports.replaceFleetDriver = Joi.object({
  driverUserUniqueId: uuidSchema.required(),
  assignmentStartDate: Joi.date().iso().optional(),
})
  .unknown(false)
  .messages({
    "object.unknown": "Unknown field provided",
  });

exports.approveCompanyVehicle = Joi.object({
  approvalStatus: Joi.string().valid("approved", "rejected").required(),
  approvalReason: Joi.string().trim().max(500).optional().allow("", null),
}).unknown(false);

// POST /api/company/fleet/bulk-remove and /bulk-deactivate
exports.bulkFleetIds = Joi.object({
  companyVehicleUniqueIds: Joi.array()
    .items(uuidSchema)
    .min(1)
    .max(100)
    .unique()
    .required(),
}).unknown(false).messages({
  "object.unknown": "Unknown field provided",
});
