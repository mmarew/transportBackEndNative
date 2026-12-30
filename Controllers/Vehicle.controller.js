const {
  createVehicle,
  updateVehicle,
  deleteVehicle,
  getVehicles,
  ensureVehicleOwnerUser,
} = require("../Services/Vehicle.service");
const ServerResponder = require("../Utils/ServerResponder");
const { usersRoles } = require("../Utils/ListOfSeedData");
const AppError = require("../Utils/AppError");
const { executeInTransaction } = require("../Utils/DatabaseTransaction");
const { assignVehicle } = require("../Services/CompanyVehicle.service");
const { currentDate } = require("../Utils/CurrentDate");
const { HTTP_STATUS, VEHICLE_REGISTRATION } = require("../Utils/Constants");
const { assertCompanyAccess } = require("../Services/CompanyHelper.service");
const {
  assertDriverHasNoOtherActiveCompanyAssociation,
} = require("../Services/DriverCompanyAssociation.service");

const createVehicleController = async (req, res, next) => {
  try {
    const requestedTarget = req?.params?.driverUserUniqueId;
    const user = req?.user;
    const roleId = user?.roleId;
    const noDriverAssigned = requestedTarget === VEHICLE_REGISTRATION.NO_DRIVER;

    const isPlatformAdmin =
      roleId === usersRoles.adminRoleId ||
      roleId === usersRoles.supperAdminRoleId;
    const isCompanyAdmin = roleId === usersRoles.companyAdminRoleId;
    const isDriver = roleId === usersRoles.driverRoleId;

    // Explicit whitelist: any other role used to fall through and could
    // register vehicles for arbitrary user UUIDs.
    if (!isPlatformAdmin && !isCompanyAdmin && !isDriver) {
      return next(
        new AppError(
          "You are not allowed to register a vehicle",
          AppError.FORBIDDEN,
        ),
      );
    }

    let driverUserUniqueId = requestedTarget;
    if (!requestedTarget || requestedTarget === VEHICLE_REGISTRATION.SELF) {
      driverUserUniqueId = user?.userUniqueId;
    }

    if (
      isDriver &&
      (noDriverAssigned || driverUserUniqueId !== user?.userUniqueId)
    ) {
      return next(
        new AppError(
          "Drivers can register vehicles only for themselves",
          AppError.FORBIDDEN,
        ),
      );
    }

    // "no-driver-is-assigned-yet" means the vehicle is registered on its own:
    // no VehicleDriver row and no driver ownership are created.
    if (noDriverAssigned) {
      driverUserUniqueId = null;
    }

    const companyUniqueId = req?.body?.companyUniqueId;

    if (noDriverAssigned && isCompanyAdmin && !companyUniqueId) {
      return next(
        new AppError(
          "companyUniqueId is required to register a company vehicle without a driver",
          AppError.BAD_REQUEST,
        ),
      );
    }

    // Company admins must belong to the target company. Drivers may register
    // their own vehicle into a company fleet; assignVehicle still validates
    // that the company exists and that the vehicle is not in another fleet.
    if (companyUniqueId && !isPlatformAdmin && !isDriver) {
      await assertCompanyAccess(user, companyUniqueId);
    }

    // A company selection creates an active driver-company relation (direct
    // membership for company-side driver registration, or active fleet link
    // for vehicle registration). Drivers may register vehicles and choose their
    // company; the assignment is validated during fleet link creation.
    if (companyUniqueId && driverUserUniqueId && !isDriver) {
      await assertDriverHasNoOtherActiveCompanyAssociation(driverUserUniqueId, {
        allowedCompanyUniqueIds: [companyUniqueId],
      });
    }

    const requestedOwnerUserUniqueId =
      !isDriver && req?.body?.ownerUserUniqueId
        ? req.body.ownerUserUniqueId
        : undefined;
    const ownerFullName = !isDriver ? req?.body?.ownerFullName : undefined;
    const ownerPhoneNumber = !isDriver ? req?.body?.ownerPhoneNumber : undefined;
    if (!isDriver && (ownerFullName || ownerPhoneNumber) && !(ownerFullName && ownerPhoneNumber)) {
      return next(
        new AppError(
          "Vehicle owner full name and phone number are required together",
          AppError.BAD_REQUEST,
        ),
      );
    }
    if (
      !isDriver &&
      ownerPhoneNumber &&
      !/^\+2519\d{8}$/.test(String(ownerPhoneNumber).trim())
    ) {
      return next(
        new AppError(
          "ownerPhoneNumber must be +251 followed by 9 digits starting with 9",
          AppError.BAD_REQUEST,
        ),
      );
    }

    const response = await executeInTransaction(
      async () => {
        let ownerUserUniqueId = requestedOwnerUserUniqueId;
        if (!ownerUserUniqueId && ownerFullName && ownerPhoneNumber) {
          ownerUserUniqueId = await ensureVehicleOwnerUser({
            fullName: ownerFullName,
            phoneNumber: ownerPhoneNumber,
            actorUserUniqueId: user?.userUniqueId,
          });
        }

        // 1. Create the vehicle (driver/ownership links are added only for the
        //    driver's first active vehicle, or when no driver is assigned)
        const createVehicleOptions = {
          vehicleOnly: noDriverAssigned,
          companyUniqueId,
          isDriverOwnerOfVehicle: isDriver
            ? true
            : req.body?.isDriverOwnerOfVehicle,
        };
        if (ownerUserUniqueId) {
          createVehicleOptions.ownerUserUniqueId = ownerUserUniqueId;
        }
        const vehicleResponse = await createVehicle(
          req.body,
          user,
          driverUserUniqueId,
          createVehicleOptions,
        );

        const { vehicleUniqueId } = vehicleResponse.data;

        /**
         * AUTOMATED FLEET ASSIGNMENT:
         * If a companyUniqueId is provided in the request body, link this vehicle
         * to the company fleet in the same transaction. Driver-initiated
         * selections enter as `pending` until a company Owner/Manager approves.
         */
        if (companyUniqueId) {
          await assignVehicle({
            companyUniqueId,
            vehicleUniqueId,
            assignmentStartDate: currentDate(),
            createdByUserUniqueId: user?.userUniqueId,
            pendingApproval: isDriver,
          });
        }

        return vehicleResponse;
      },
      { timeout: 90000 },
    ); // 90s — createVehicle chains 5+ DB calls on remote server
    ServerResponder(res, response, HTTP_STATUS.CREATED);
  } catch (error) {
    next(error);
  }
};

const updateVehicleController = async (req, res, next) => {
  try {
    const { vehicleUniqueId } = req.params;
    const response = await executeInTransaction(async () => {
      return await updateVehicle(vehicleUniqueId, req.body, req.user);
    });
    ServerResponder(res, response);
  } catch (error) {
    next(error);
  }
};

const assignVehicleCompanyController = async (req, res, next) => {
  try {
    const { vehicleUniqueId } = req.params;
    const { companyUniqueId } = req.body;
    const user = req?.user;
    const roleId = user?.roleId;
    const isPlatformAdmin =
      roleId === usersRoles.adminRoleId ||
      roleId === usersRoles.supperAdminRoleId;
    const isDriver = roleId === usersRoles.driverRoleId;

    if (!isPlatformAdmin && !isDriver) {
      return next(
        new AppError(
          "Only drivers or platform admins can select a company for a vehicle",
          AppError.FORBIDDEN,
        ),
      );
    }

    const { getData } = require("../CRUD/Read/ReadData");
    const vehicleRows = await getData({
      tableName: "Vehicle",
      conditions: { vehicleUniqueId, vehicleDeletedAt: null },
    });
    if (!vehicleRows?.length) {
      return next(new AppError("Vehicle not found", AppError.NOT_FOUND));
    }

    if (isDriver) {
      const driverLinks = await getData({
        tableName: "VehicleDriver",
        conditions: {
          vehicleUniqueId,
          driverUserUniqueId: user?.userUniqueId,
          driverLinkStatus: "active",
          vehicleDriverDeletedAt: null,
          assignmentEndDate: null,
        },
      });
      if (!driverLinks?.length) {
        return next(
          new AppError(
            "You can only select a company for your own active vehicle",
            AppError.FORBIDDEN,
          ),
        );
      }
    }

    const response = await executeInTransaction(async () => {
      return await assignVehicle({
        companyUniqueId,
        vehicleUniqueId,
        assignmentStartDate: currentDate(),
        createdByUserUniqueId: user?.userUniqueId,
        pendingApproval: isDriver,
      });
    });
    ServerResponder(res, response);
  } catch (error) {
    next(error);
  }
};

const deleteVehicleController = async (req, res, next) => {
  try {
    const { vehicleUniqueId } = req.params;
    const response = await executeInTransaction(async () => {
      return await deleteVehicle(vehicleUniqueId, req.user);
    });
    ServerResponder(res, response);
  } catch (error) {
    next(error);
  }
};

const getVehiclesController = async (req, res, next) => {
  try {
    let ownerUserUniqueId = req?.query?.ownerUserUniqueId;
    const user = req?.user;
    const roleId = user?.roleId;

    if (
      roleId === usersRoles.adminRoleId ||
      roleId === usersRoles.supperAdminRoleId ||
      roleId === usersRoles.companyAdminRoleId
    ) {
      // Admin, super admin, or company admin can get vehicles for any user
      ownerUserUniqueId = undefined;
    } else if (ownerUserUniqueId === "self" || !ownerUserUniqueId) {
      ownerUserUniqueId = user?.userUniqueId;
    } else if (roleId === usersRoles.driverRoleId) {
      if (ownerUserUniqueId !== user?.userUniqueId) {
        return next(
          new AppError(
            "You can't get vehicles for another driver",
            AppError.FORBIDDEN,
          ),
        );
      }
    }

    const response = await getVehicles({
      ...req.query,
      ownerUserUniqueId,
      user: user,
    });
    ServerResponder(res, response);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  createVehicleController,
  updateVehicleController,
  assignVehicleCompanyController,
  deleteVehicleController,
  getVehiclesController,
};
