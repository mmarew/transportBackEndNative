const Joi = require("joi");
const { usersRoles, USER_STATUS } = require("../Utils/ListOfSeedData");
const { DOMAIN, PAGINATION } = require("../Utils/Constants");
const {
  strictPhoneSchema,
  phoneSearchSchema,
} = require("./Phone.schema");
const {
  requiredNameSchema,
  optionalNameSchema,
  optionalEmailSchema,
  optionalTextSchema,
} = require("./Common.schema");

// Helper schemas
const phoneNumberSchema = strictPhoneSchema("phoneNumber");
const emailSchema = optionalEmailSchema("email");
const numericOtpMin = Number(`1${"0".repeat(DOMAIN.OTP_LENGTH - 1)}`);
const numericOtpMax = Number("9".repeat(DOMAIN.OTP_LENGTH));
const OTPSchema = Joi.alternatives()
  .try(
    Joi.string()
      .length(DOMAIN.OTP_LENGTH)
      .pattern(/^[0-9]+$/),
    Joi.number().integer().min(numericOtpMin).max(numericOtpMax),
  )
  .required();

exports.createUser = Joi.object({
  phoneNumber: phoneNumberSchema.required(),
  // register only 1 shipper/shipperDocumentRequirement and 2 driver
  roleId: Joi.number()
    .integer()
    .valid(
      usersRoles.shipperRoleId,
      usersRoles.driverRoleId,
      usersRoles.companyAdminRoleId,
      usersRoles.queueOrgAdminRoleId,
    )
    .required(),
  statusId: Joi.number().integer().default(USER_STATUS.ACTIVE),
  fullName: Joi.when("roleId", {
    is: usersRoles.driverRoleId,
    then: requiredNameSchema("fullName"),
    otherwise: optionalNameSchema("fullName"),
  }),
  email: emailSchema.optional(),
  userRoleStatusDescription: Joi.string().optional(),
  requestedFrom: Joi.string().optional(),
  // Add other fields as necessary from User.service.js
}).unknown(true); // Allow unknown for now as User creation might have many fields

exports.createUserByAdmin = Joi.object({
  fullName: requiredNameSchema("fullName"),
  email: emailSchema.optional(),
  phoneNumber: phoneNumberSchema.required(),
  roleId: Joi.number()
    .integer()
    .valid(
      usersRoles.shipperRoleId,
      usersRoles.driverRoleId,
      usersRoles.vehicleOwnerRoleId,
      usersRoles.adminRoleId,
      usersRoles.companyAdminRoleId,
      usersRoles.queueOrgAdminRoleId,
    )
    .required(),
  // ... other fields
}).unknown(true);

exports.createUserByQueueAdmin = Joi.object({
  fullName: requiredNameSchema("fullName"),
  email: emailSchema.optional(),
  phoneNumber: phoneNumberSchema.required(),
  // A Queue Dispatcher (12) is created by a Queue Organization Admin (11).
  roleId: Joi.number()
    .integer()
    .valid(usersRoles.queueDispatcherRoleId)
    .required(),
  statusId: Joi.number().integer().default(USER_STATUS.ACTIVE),
  userRoleStatusDescription: Joi.string().optional(),
}).unknown(true);

exports.loginUser = Joi.object({
  phoneNumber: phoneNumberSchema.optional(),
  email: emailSchema,
  roleId: Joi.number()
    .integer()
    .valid(
      usersRoles.shipperRoleId,
      usersRoles.driverRoleId,
      usersRoles.adminRoleId,
      usersRoles.supperAdminRoleId,
      usersRoles.vehicleOwnerRoleId,
      usersRoles.systemRoleId,
      usersRoles.companyAdminRoleId,
      usersRoles.queueOrgAdminRoleId,
      usersRoles.queueDispatcherRoleId,
    ),
    // Optional: the queue console deliberately does not assert a role, and a
    // dispatcher (12) must be able to request a login OTP without claiming to
    // be the role-11 queue org admin. The service resolves the account's own
    // role from UserRole when this is absent. Still validated against the known
    // role list above when a client does send it.
}).or("phoneNumber", "email"); // Login still allows either since they are in the DB

exports.verifyUserByOTP = Joi.object({
  phoneNumber: phoneNumberSchema.optional(),
  email: emailSchema,
  OTP: OTPSchema,
  roleId: Joi.number()
    .integer()
    .valid(
      usersRoles.shipperRoleId,
      usersRoles.driverRoleId,
      usersRoles.adminRoleId,
      usersRoles.supperAdminRoleId,
      usersRoles.vehicleOwnerRoleId,
      usersRoles.systemRoleId,
      usersRoles.companyAdminRoleId,
      usersRoles.queueOrgAdminRoleId,
      usersRoles.queueDispatcherRoleId,
    )
    .optional(),
})
  .or("phoneNumber", "email") // Verification allows either
  .unknown(true); // might have firebase tokens etc

// Restore a soft-deleted account. The phone is the only handle the caller has:
// the account's UUID is no longer visible anywhere in the admin UI.
exports.restoreUser = Joi.object({
  phoneNumber: phoneNumberSchema.required().messages({
    "any.required": "phoneNumber is required",
  }),
});

exports.updateUser = Joi.object({
  // Allows updating fields
  fullName: optionalNameSchema("fullName"),
  email: emailSchema,
  phoneNumber: phoneNumberSchema.optional(),
  // Profile Photo related fields (used in UserController.updateUser)
  profilePhotoTypeId: Joi.alternatives()
    .try(Joi.number().integer(), Joi.string())
    .optional(),
  ProfilePhotoDescription: optionalTextSchema(
    "ProfilePhotoDescription",
    DOMAIN.MAX_VARCHAR_LENGTH,
  ),
  ProfilePhotoExpirationDate: Joi.alternatives()
    .try(Joi.date(), Joi.string())
    .optional()
    .allow("", null),
  attachedDocumentUniqueId: Joi.string().optional().allow("", null),
}).unknown(true);

exports.userIdParams = Joi.object({
  userUniqueId: Joi.string().required(), // Might accept 'self' or UUID
});

exports.ownerUserIdParams = Joi.object({
  ownerUserUniqueId: Joi.string().required(),
});

const rejectUserFilterWildcard = (value, helpers) => {
  if (typeof value === "string" && /[*%_]/.test(value)) {
    return helpers.error("string.wildcard");
  }
  return value;
};

exports.getUserFilter = Joi.object({
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(PAGINATION.MAX_PAGE_SIZE).default(PAGINATION.DEFAULT_PAGE_SIZE),
  search: Joi.string()
    .optional()
    .allow("")
    .custom(rejectUserFilterWildcard)
    .messages({ "string.wildcard": "search must not contain wildcard characters (*, %, _)" }),
  userUniqueId: Joi.string().optional(),
  phoneNumber: phoneSearchSchema("phoneNumber"),
  email: Joi.string().optional(),
  fullName: Joi.string()
    .optional()
    .custom(rejectUserFilterWildcard)
    .messages({ "string.wildcard": "fullName must not contain wildcard characters (*, %, _)" }),
  roleId: Joi.number()
    .integer()
    .valid(
      usersRoles.shipperRoleId,
      usersRoles.driverRoleId,
      usersRoles.adminRoleId,
      usersRoles.supperAdminRoleId,
      usersRoles.vehicleOwnerRoleId,
      usersRoles.systemRoleId,
      usersRoles.companyAdminRoleId,
    )
    .optional(),
  roleUniqueId: Joi.string().optional(),
  statusId: Joi.number().integer().optional(),
  // Date filters
  createdAt: Joi.alternatives().try(Joi.date(), Joi.object()),
}).unknown(true);
