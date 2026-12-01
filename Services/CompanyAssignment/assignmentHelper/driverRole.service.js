"use strict";

const { db } = require("../../CompanyHelper.service");
const AppError = require("../../../Utils/AppError");
const { usersRoles } = require("../../../Utils/ListOfSeedData");

const assertDriverRole = async ({ driverUserUniqueId }) => {
  if (!driverUserUniqueId) {
    throw new AppError("driverUserUniqueId is required", AppError.BAD_REQUEST);
  }

  const [[row]] = await db().query(
    `SELECT ur.userRoleId
       FROM UserRole ur
      WHERE ur.userUniqueId = ?
        AND ur.roleId = ?
        AND ur.userRoleDeletedAt IS NULL
      LIMIT 1`,
    [driverUserUniqueId, usersRoles.driverRoleId],
  );

  if (!row || !row.userRoleId) {
    throw new AppError("Driver role not found for this user", AppError.FORBIDDEN);
  }

  return row;
};

module.exports = { assertDriverRole };
