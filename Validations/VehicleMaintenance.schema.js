"use strict";
const Joi = require("joi");
const { uuidSchema } = require("../Middleware/Validator");

const maintenanceTypes = ["service", "repair", "tire", "inspection", "other"];

const maintenanceBody = {
  maintenanceType: Joi.string().valid(...maintenanceTypes),
  maintenanceDate: Joi.date().iso(),
  odometerKm: Joi.number().min(0).allow(null),
  cost: Joi.number().min(0).allow(null),
  vendor: Joi.string().trim().max(190).allow("", null),
  notes: Joi.string().trim().max(1000).allow("", null),
  nextDueDate: Joi.date().iso().allow(null),
};

exports.createMaintenance = Joi.object({
  ...maintenanceBody,
  maintenanceType: maintenanceBody.maintenanceType.default("service"),
  maintenanceDate: maintenanceBody.maintenanceDate.required(),
})
  .unknown(false)
  .messages({ "object.unknown": "Unknown field provided" });

exports.updateMaintenance = Joi.object(maintenanceBody)
  .min(1)
  .unknown(false)
  .messages({
    "object.min": "Provide at least one maintenance field to update",
    "object.unknown": "Unknown field provided",
  });

exports.maintenanceByVehicleParams = Joi.object({
  companyVehicleUniqueId: uuidSchema.required(),
});

exports.maintenanceByIdParams = Joi.object({
  companyVehicleUniqueId: uuidSchema.required(),
  maintenanceUniqueId: uuidSchema.required(),
});
