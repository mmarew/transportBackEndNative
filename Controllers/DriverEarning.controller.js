const Services = require("../Services/DriverEarning.service");
const ServerResponder = require("../Utils/ServerResponder");
const AppError = require("../Utils/AppError");
const { usersRoles } = require("../Utils/ListOfSeedData");

const isPlatformAdmin = (user) =>
  [usersRoles.adminRoleId, usersRoles.supperAdminRoleId].includes(
    Number(user?.roleId),
  );

exports.getDriverEarningsByFilter = async (req, res, next) => {
  try {
    const user = req.user;
    let driverUniqueId = req.query.driverUniqueId;
    if (driverUniqueId === "self") {
      driverUniqueId = user.userUniqueId;
    }
    if (!isPlatformAdmin(user)) {
      if (driverUniqueId && driverUniqueId !== user?.userUniqueId) {
        throw new AppError("Access denied", AppError.FORBIDDEN);
      }
      driverUniqueId = user?.userUniqueId;
    }
    const result = await Services.getDriverEarningsByFilter({
      ...req?.query,
      driverUniqueId,
    });

    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};
