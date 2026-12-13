"use strict";

const { currentDate } = require("../../../Utils/CurrentDate");
const AppError = require("../../../Utils/AppError");
const { db } = require("../../CompanyHelper.service");

const markDriverExitAsSeen = async ({ assignmentUniqueId, userUniqueId }) => {
  const [[assignment]] = await db().query(
    `SELECT cba.assignmentUniqueId,
            cba.companyBidRequestUniqueId,
            cba.isDriverExitSeenByCompany,
            cbr.companyUniqueId
       FROM CompanyBidVehicleAssignment cba
       JOIN CompanyBidRequest cbr ON cba.companyBidRequestUniqueId = cbr.companyBidRequestUniqueId
      WHERE cba.assignmentUniqueId = ?
        AND cba.assignmentDeletedAt IS NULL
      LIMIT 1`,
    [assignmentUniqueId],
  );

  if (!assignment) {
    throw new AppError("Assignment not found", AppError.NOT_FOUND);
  }

  const [[membership]] = await db().query(
    `SELECT 1 FROM CompanyMembership
      WHERE companyUniqueId = ?
        AND userUniqueId = ?
        AND membershipStatus = 'active'
        AND membershipDeletedAt IS NULL
      LIMIT 1`,
    [assignment.companyUniqueId, userUniqueId],
  );

  if (!membership) {
    throw new AppError(
      "Unauthorized: you are not a member of this company",
      AppError.FORBIDDEN,
    );
  }

  if (assignment.isDriverExitSeenByCompany === "seen by company") {
    return { message: "Driver exit already marked as seen", data: null };
  }

  await db().query(
    `UPDATE CompanyBidVehicleAssignment
        SET isDriverExitSeenByCompany = 'seen by company',
            driverExitSeenByCompanyAt = ?,
            driverExitSeenByUserUniqueId = ?
      WHERE assignmentUniqueId = ?`,
    [currentDate(), userUniqueId, assignmentUniqueId],
  );

  return { message: "Driver exit marked as seen successfully", data: null };
};

const markAllDriverExitAsSeen = async ({
  userUniqueId,
  companyBidRequestUniqueId,
}) => {
  // Resolve the company scope from the bid (if provided) or from the user's
  // active memberships.
  let companyUniqueIds = [];
  let bidFilter = "";
  const params = [];

  if (companyBidRequestUniqueId) {
    const [[bid]] = await db().query(
      `SELECT companyUniqueId FROM CompanyBidRequest
        WHERE companyBidRequestUniqueId = ? AND companyBidRequestDeletedAt IS NULL
        LIMIT 1`,
      [companyBidRequestUniqueId],
    );
    if (!bid) {
      throw new AppError("Bid not found", AppError.NOT_FOUND);
    }
    const [[membership]] = await db().query(
      `SELECT 1 FROM CompanyMembership
        WHERE companyUniqueId = ? AND userUniqueId = ?
          AND membershipStatus = 'active' AND membershipDeletedAt IS NULL
        LIMIT 1`,
      [bid.companyUniqueId, userUniqueId],
    );
    if (!membership) {
      throw new AppError(
        "Unauthorized: you are not a member of this company",
        AppError.FORBIDDEN,
      );
    }
    companyUniqueIds = [bid.companyUniqueId];
    bidFilter = " AND cba.companyBidRequestUniqueId = ? ";
    params.push(companyBidRequestUniqueId);
  } else {
    const [memberships] = await db().query(
      `SELECT companyUniqueId FROM CompanyMembership
        WHERE userUniqueId = ? AND membershipStatus = 'active'
          AND membershipDeletedAt IS NULL`,
      [userUniqueId],
    );
    companyUniqueIds = memberships.map((m) => m.companyUniqueId);
    if (companyUniqueIds.length === 0) {
      throw new AppError(
        "Unauthorized: you are not a member of any company",
        AppError.FORBIDDEN,
      );
    }
  }

  const placeholders = companyUniqueIds.map(() => "?").join(",");
  const sql = `
    UPDATE CompanyBidVehicleAssignment cba
       JOIN CompanyBidRequest cbr ON cba.companyBidRequestUniqueId = cbr.companyBidRequestUniqueId
       SET cba.isDriverExitSeenByCompany = 'seen by company',
           cba.driverExitSeenByCompanyAt = ?,
           cba.driverExitSeenByUserUniqueId = ?
     WHERE cbr.companyUniqueId IN (${placeholders})
       AND cba.isDriverExitSeenByCompany = 'not seen by company yet'
       AND cba.assignmentDeletedAt IS NULL
       ${bidFilter}`;
  const finalParams = [currentDate(), userUniqueId, ...companyUniqueIds, ...params];
  const [result] = await db().query(sql, finalParams);

  return {
    message: "Driver exits marked as seen successfully",
    data: { affectedRows: result.affectedRows },
  };
};

module.exports = {
  markDriverExitAsSeen,
  markAllDriverExitAsSeen,
};
