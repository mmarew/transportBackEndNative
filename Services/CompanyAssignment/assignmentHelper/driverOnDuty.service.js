"use strict";

const { db } = require("../../CompanyHelper.service");
const AppError = require("../../../Utils/AppError");
const { usersRoles, USER_STATUS } = require("../../../Utils/ListOfSeedData");

const assertDriverOnDuty = async ({ driverUserUniqueId }) => {
  if (!driverUserUniqueId) {
    throw new AppError("driverUserUniqueId is required", AppError.BAD_REQUEST);
  }

  const [[row]] = await db().query(
    `SELECT ur.userRoleId, ursc.statusId
       FROM UserRole ur
       LEFT JOIN UserRoleStatusCurrent ursc ON ursc.userRoleId = ur.userRoleId
      WHERE ur.userUniqueId = ?
        AND ur.roleId = ?
        AND ur.userRoleDeletedAt IS NULL
      LIMIT 1`,
    [driverUserUniqueId, usersRoles.driverRoleId],
  );

  if (!row || !row.userRoleId) {
    throw new AppError("Driver role not found for this user", AppError.FORBIDDEN);
  }

  if (Number(row.statusId) !== USER_STATUS.ACTIVE) {
    throw new AppError(
      "Driver is not ON duty. Only drivers with status ON can be assigned.",
      AppError.CONFLICT,
    );
  }

  return row;
};

module.exports = { assertDriverOnDuty };
