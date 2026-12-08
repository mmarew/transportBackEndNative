"use strict";

const { currentDate } = require("../../Utils/CurrentDate");
const AppError = require("../../Utils/AppError");
const { db, assertCompanyAccess } = require("../CompanyHelper.service");

/**
 * Soft-deletes a company bid.
 *
 * @param {string} companyBidRequestUniqueId - bid to delete
 * @param {object} actor - authenticated caller ({ userUniqueId, roleId })
 */
const deleteBid = async (companyBidRequestUniqueId, actor) => {
  // Resolve the owning company from the row itself so the caller cannot delete
  // another company's bid by guessing its UUID. Platform admins pass through.
  const [[bid]] = await db().query(
    `SELECT companyUniqueId
     FROM CompanyBidRequest
     WHERE companyBidRequestUniqueId = ?
       AND companyBidRequestDeletedAt IS NULL
     LIMIT 1`,
    [companyBidRequestUniqueId],
  );
  if (!bid) {
    throw new AppError("Bid not found or already deleted", AppError.NOT_FOUND);
  }

  if (!actor?.userUniqueId) {
    throw new AppError("Authentication required", AppError.UNAUTHORIZED);
  }
  await assertCompanyAccess(actor, bid.companyUniqueId);

  const [res] = await db().query(
    `UPDATE CompanyBidRequest
     SET companyBidRequestDeletedAt = ?, companyBidRequestDeletedBy = ?
     WHERE companyBidRequestUniqueId = ? AND companyBidRequestDeletedAt IS NULL`,
    [currentDate(), actor.userUniqueId, companyBidRequestUniqueId],
  );
  if (res.affectedRows === 0) {
    throw new AppError("Bid not found or already deleted", AppError.NOT_FOUND);
  }
  return { message: "Bid deleted successfully", data: null };
};

// ── Mark cancellation as seen by company ──────────────────────────────────────
// Called when a company dispatcher opens/acknowledges the cancelled bid.
// Mirrors DriverRequest.isCancellationByShipperSeenByDriver pattern.
module.exports = {
  deleteBid,
};
