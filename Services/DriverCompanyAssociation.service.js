"use strict";

const AppError = require("../Utils/AppError");
const { db } = require("./CompanyHelper.service");

/**
 * Active driver-to-company relations shown by /api/driver/account:
 * - CompanyMembership (owner/manager/dispatcher/driver role)
 * - CompanyVehicle + active VehicleDriver link (fleet association)
 *
 * A driver may only hold one active company association. "Other" means any
 * association outside the company being added/activated; same-company
 * membership + fleet is allowed because they are not a second company tie.
 */
const getActiveCompanyAssociations = async (driverUserUniqueId, executor = db()) => {
  if (!driverUserUniqueId) return [];

  const [memberships] = await executor.query(
    `SELECT
       cm.companyUniqueId,
       tc.companyName,
       'membership' AS associationType,
       cm.membershipUniqueId,
       NULL AS vehicleDriverUniqueId,
       NULL AS vehicleUniqueId
     FROM CompanyMembership cm
     JOIN TransportCompany tc
       ON tc.companyUniqueId = cm.companyUniqueId
      AND tc.isDeleted = 0
     WHERE cm.userUniqueId = ?
       AND COALESCE(cm.membershipStatus, 'active') = 'active'
       AND cm.membershipDeletedAt IS NULL`,
    [driverUserUniqueId],
  );

  const [fleetAssociations] = await executor.query(
    `SELECT
       cv.companyUniqueId,
       tc.companyName,
       'fleet' AS associationType,
       NULL AS membershipUniqueId,
       vd.vehicleDriverUniqueId,
       vd.vehicleUniqueId
     FROM VehicleDriver vd
     JOIN CompanyVehicle cv
       ON cv.vehicleUniqueId = vd.vehicleUniqueId
      AND cv.approvalStatus = 'approved'
      AND cv.fleetAvailabilityStatus = 'active'
      AND cv.companyVehicleDeletedAt IS NULL
     JOIN TransportCompany tc
       ON tc.companyUniqueId = cv.companyUniqueId
      AND tc.isDeleted = 0
     WHERE vd.driverUserUniqueId = ?
       AND vd.driverLinkStatus = 'active'
       AND vd.vehicleDriverDeletedAt IS NULL
       AND vd.assignmentEndDate IS NULL`,
    [driverUserUniqueId],
  );

  const seenCompanies = new Set();
  const merged = [];
  for (const row of [...memberships, ...fleetAssociations]) {
    if (seenCompanies.has(row.companyUniqueId)) continue;
    seenCompanies.add(row.companyUniqueId);
    merged.push(row);
  }
  return merged;
};

/**
 * Reject a new active company relation when the driver already has one with
 * another company. Pass the target company in allowedCompanyUniqueIds so that
 * adding a same-company membership/fleet link remains valid.
 */
const assertDriverHasNoOtherActiveCompanyAssociation = async (
  driverUserUniqueId,
  options = {},
) => {
  if (!driverUserUniqueId) return;

  const {
    allowedCompanyUniqueIds = [],
    excludeVehicleDriverUniqueId = null,
    executor = db(),
  } = options;
  const allowed = new Set(
    (Array.isArray(allowedCompanyUniqueIds)
      ? allowedCompanyUniqueIds
      : [allowedCompanyUniqueIds]).filter(Boolean),
  );

  const associations = await getActiveCompanyAssociations(
    driverUserUniqueId,
    executor,
  );
  // For drivers: only block if they already have an active fleet association
  // (VehicleDriver + CompanyVehicle link). Allow fresh drivers with no prior
  // associations, or drivers switching their fleet affiliation to the target
  // company. Company admins and platform admins still enforce the
  // single-association rule.
  const blocking = associations.filter((association) => {
    // Allow if in the target company set
    if (allowed.has(association.companyUniqueId)) return false;
    if (
      excludeVehicleDriverUniqueId &&
      association.vehicleDriverUniqueId === excludeVehicleDriverUniqueId
    ) {
      return false;
    }
    // For fleet associations: block if driver already has an active fleet
    // link with a different company (prevents dual company fleet membership)
    if (association.associationType === "fleet") {
      return true;
    }
    // For membership associations: allow (switching is permitted)
    return false;
  });

  if (blocking.length > 0) {
    const details = blocking
      .map(
        (association) =>
          `${association.associationType}: ${
            association.companyName || association.companyUniqueId
          }`,
      )
      .join("; ");
    throw new AppError(
      `Driver already has an active company association (${details}). Deactivate the current association before adding another.`,
      AppError.CONFLICT,
    );
  }
};

/**
 * Apply the same guard to every active driver linked to a vehicle before the
 * vehicle is added/activated in a company fleet.
 */
const assertVehicleDriversHaveNoOtherActiveCompanyAssociation = async (
  vehicleUniqueId,
  options = {},
) => {
  const {
    allowedCompanyUniqueIds = [],
    executor = db(),
  } = options;

  const [drivers] = await executor.query(
    `SELECT DISTINCT driverUserUniqueId
       FROM VehicleDriver
      WHERE vehicleUniqueId = ?
        AND driverLinkStatus = 'active'
        AND vehicleDriverDeletedAt IS NULL
        AND assignmentEndDate IS NULL`,
    [vehicleUniqueId],
  );

  for (const { driverUserUniqueId } of drivers) {
    await assertDriverHasNoOtherActiveCompanyAssociation(driverUserUniqueId, {
      allowedCompanyUniqueIds,
      executor,
    });
  }
};

module.exports = {
  assertDriverHasNoOtherActiveCompanyAssociation,
  assertVehicleDriversHaveNoOtherActiveCompanyAssociation,
  getActiveCompanyAssociations,
};
