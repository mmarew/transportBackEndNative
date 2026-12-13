"use strict";

const { paginate, paginatedQuery, db } = require("../CompanyHelper.service");
const AppError = require("../../Utils/AppError");
const { usersRoles } = require("../../Utils/ListOfSeedData");

exports.getAssignments = async (filters = {}) => {
  const user = filters && filters.user;
  const isPlatformAdmin =
    user?.roleId === usersRoles.adminRoleId ||
    user?.roleId === usersRoles.supperAdminRoleId;

  // Security: when scoped to a specific bid request, ensure the caller is an
  // active member of the company that owns that bid request. Non-members
  // (e.g. drivers) are restricted to their own assignment rows only.
  let isCompanyMember = false;
  if (user && !isPlatformAdmin) {
    if (filters.companyBidRequestUniqueId) {
      const [[bid]] = await db().query(
        "SELECT companyUniqueId FROM CompanyBidRequest WHERE companyBidRequestUniqueId = ? AND companyBidRequestDeletedAt IS NULL LIMIT 1",
        [filters.companyBidRequestUniqueId],
      );
      if (!bid) {
        throw new AppError("Bid not found", AppError.NOT_FOUND);
      }
      const [rows] = await db().query(
        `SELECT 1 FROM CompanyMembership
          WHERE userUniqueId = ? AND companyUniqueId = ?
            AND membershipStatus = 'active' AND membershipDeletedAt IS NULL
          LIMIT 1`,
        [user.userUniqueId, bid.companyUniqueId],
      );
      isCompanyMember = !!(rows && rows.length > 0);
    } else {
      const [rows] = await db().query(
        `SELECT 1 FROM CompanyMembership
          WHERE userUniqueId = ? AND membershipStatus = 'active'
            AND membershipDeletedAt IS NULL
          LIMIT 1`,
        [user.userUniqueId],
      );
      isCompanyMember = !!(rows && rows.length > 0);
    }
  }

  // Non-admin, non-company-member callers (drivers) may only see their own rows.
  if (user && !isPlatformAdmin && !isCompanyMember) {
    filters.driverUserUniqueId = user.userUniqueId;
  }
  const { page, limit, offset } = paginate(filters);
  const clauses = ["cba.assignmentDeletedAt IS NULL"];
  const params = [];

  if (filters.assignmentUniqueId) {
    clauses.push("cba.assignmentUniqueId = ?");
    params.push(filters.assignmentUniqueId);
  }
  if (filters.companyBidRequestUniqueId) {
    clauses.push("cba.companyBidRequestUniqueId = ?");
    params.push(filters.companyBidRequestUniqueId);
  }
  if (filters.shipperRequestUniqueId) {
    clauses.push("cba.shipperRequestUniqueId = ?");
    params.push(filters.shipperRequestUniqueId);
  }
  if (filters.vehicleUniqueId) {
    clauses.push("cba.vehicleUniqueId = ?");
    params.push(filters.vehicleUniqueId);
  }
  if (filters.driverUserUniqueId) {
    clauses.push("cba.driverUserUniqueId = ?");
    params.push(filters.driverUserUniqueId);
  }
  if (filters.driverRequestUniqueId) {
    clauses.push("cba.driverRequestUniqueId = ?");
    params.push(filters.driverRequestUniqueId);
  }
  if (filters.assignmentStatus) {
    clauses.push("cba.assignmentStatus = ?");
    params.push(filters.assignmentStatus);
  }
  if (filters.isDriverExit === "true" || filters.isDriverExit === true) {
    clauses.push("cba.assignmentStatus IN ('rejected_by_driver','cancelled_by_driver')");
  }
  if (filters.isDriverExitSeenByCompany) {
    clauses.push("cba.isDriverExitSeenByCompany = ?");
    params.push(filters.isDriverExitSeenByCompany);
  }
  if (filters.journeyDecisionUniqueId) {
    clauses.push("cba.journeyDecisionUniqueId = ?");
    params.push(filters.journeyDecisionUniqueId);
  }

  const where = `WHERE ${clauses.join(" AND ")}`;

  const BASE_COLS = `
    cba.assignmentUniqueId,
    cba.assignmentStatus,
    cba.isDriverExitSeenByCompany,
    cba.driverExitSeenByCompanyAt,
    cba.driverExitSeenByUserUniqueId,
    cba.companyBidRequestUniqueId,
    cba.driverUserUniqueId,
    cba.journeyDecisionUniqueId,
    -- Driver info
    u.fullName,
    u.phoneNumber,
    -- Vehicle info
    v.licensePlate,
    v.color,
    vt.vehicleTypeUniqueId,
    vt.vehicleTypeName,
    -- DriverRequest
    dr.driverRequestId,
    dr.driverRequestUniqueId   AS drUniqueId,
    cba.vehicleUniqueId,
    dr.originLatitude,
    dr.originLongitude,
    dr.originPlace,
    dr.journeyStatusId,
    -- ShipperRequest
    sr.shipperRequestUniqueId,
    sr.shipperRequestId,
    sr.originLatitude          AS srOriginLatitude,
    sr.originLongitude         AS srOriginLongitude,
    sr.originPlace             AS srOriginPlace,
    sr.destinationLatitude,
    sr.destinationLongitude,
    sr.destinationPlace,
    sr.shippableItemName,
    sr.shippableItemQtyInQuintal,
    sr.shippingCost,
    sr.vehicleTypeUniqueId     AS srVehicleTypeUniqueId,
    sr.shipperRequestBatchUniqueId,
    srb.batchId,
    sr.requestMode,
    sr.journeyStatusId         AS srJourneyStatusId,
    -- JourneyDecisions
    jd.driverRequestId         AS jdDriverRequestId,
    jd.shipperRequestId         AS jdShipperRequestId,
    jd.decisionTime,
    jd.decisionBy,
    jd.journeyStatusId         AS jdJourneyStatusId,
    -- Journey
    j.journeyUniqueId,
    j.journeyStartedAt,
    j.journeyCompletedAt
  `;

  const baseSql = `
    SELECT ${BASE_COLS}
    FROM CompanyBidVehicleAssignment cba
    LEFT JOIN Users u           ON cba.driverUserUniqueId     = u.userUniqueId
    LEFT JOIN Vehicle v         ON cba.vehicleUniqueId        = v.vehicleUniqueId
    LEFT JOIN VehicleTypes vt   ON v.vehicleTypeUniqueId      = vt.vehicleTypeUniqueId
    LEFT JOIN DriverRequest dr  ON cba.driverRequestUniqueId  = dr.driverRequestUniqueId
    LEFT JOIN ShipperRequest sr ON cba.shipperRequestUniqueId = sr.shipperRequestUniqueId
    LEFT JOIN ShipperRequestBatch srb ON sr.shipperRequestBatchUniqueId = srb.batchUniqueId
    LEFT JOIN JourneyDecisions jd ON cba.journeyDecisionUniqueId = jd.journeyDecisionUniqueId
    LEFT JOIN Journey j         ON cba.journeyDecisionUniqueId = j.journeyDecisionUniqueId
    ${where}
  `;

  const raw = await paginatedQuery(
    `${baseSql} ORDER BY cba.assignmentCreatedAt DESC`,
    `SELECT COUNT(*) AS total FROM CompanyBidVehicleAssignment cba ${where}`,
    params,
    page,
    limit,
    offset,
  );

  raw.data = raw.data.map((r) => ({
    assignmentUniqueId: r.assignmentUniqueId,
    assignmentStatus: r.assignmentStatus,
    isDriverExitSeenByCompany: r.isDriverExitSeenByCompany,
    driverExitSeenByCompanyAt: r.driverExitSeenByCompanyAt,
    driverExitSeenByUserUniqueId: r.driverExitSeenByUserUniqueId,
    shipperRequest: {
      shipperRequestUniqueId: r.shipperRequestUniqueId,
      shipperRequestId: r.shipperRequestId,
      originLatitude: r.srOriginLatitude,
      originLongitude: r.srOriginLongitude,
      originPlace: r.srOriginPlace,
      destinationLatitude: r.destinationLatitude,
      destinationLongitude: r.destinationLongitude,
      destinationPlace: r.destinationPlace,
      shippableItemName: r.shippableItemName,
      shippableItemQtyInQuintal: r.shippableItemQtyInQuintal,
      shippingCost: r.shippingCost,
      vehicleTypeUniqueId: r.srVehicleTypeUniqueId,
      shipperRequestBatchUniqueId: r.shipperRequestBatchUniqueId,
      batchId: r.batchId,
      requestMode: r.requestMode,
      journeyStatusId: r.srJourneyStatusId,
    },
    driverRequests: [
      {
        driverRequestId: r.driverRequestId,
        driverRequestUniqueId: r.drUniqueId,
        vehicleUniqueId: r.vehicleUniqueId,
        fullName: r.fullName,
        phoneNumber: r.phoneNumber,
        userUniqueId: r.driverUserUniqueId,
        originLatitude: r.originLatitude,
        originLongitude: r.originLongitude,
        originPlace: r.originPlace,
        journeyStatusId: r.journeyStatusId,
        vehicleOfDriver: {
          licensePlate: r.licensePlate,
          vehicleTypeUniqueId: r.vehicleTypeUniqueId,
          vehicleTypeName: r.vehicleTypeName,
          color: r.color,
        },
      },
    ],
    decisions: [
      {
        journeyDecisionUniqueId: r.journeyDecisionUniqueId,
        driverRequestId: r.jdDriverRequestId,
        shipperRequestId: r.jdShipperRequestId,
        journeyStatusId: r.jdJourneyStatusId,
        decisionTime: r.decisionTime,
        decisionBy: r.decisionBy,
      },
    ],
    journey:
      r.journeyStartedAt || r.journeyCompletedAt || r.journeyUniqueId
        ? {
            journeyUniqueId: r.journeyUniqueId,
            journeyDecisionUniqueId: r.journeyDecisionUniqueId,
            journeyStartedAt: r.journeyStartedAt,
            journeyCompletedAt: r.journeyCompletedAt,
          }
        : {},
  }));

  return raw;
};

exports.getDriverExitAssignments = async (filters = {}) => {
  const user = filters && filters.user;
  const companyBidRequestUniqueId = filters.companyBidRequestUniqueId;
  if (!companyBidRequestUniqueId) {
    throw new AppError("companyBidRequestUniqueId is required", AppError.BAD_REQUEST);
  }

  const [[bid]] = await db().query(
    "SELECT companyUniqueId FROM CompanyBidRequest WHERE companyBidRequestUniqueId = ? AND companyBidRequestDeletedAt IS NULL LIMIT 1",
    [companyBidRequestUniqueId],
  );
  if (!bid) {
    throw new AppError("Bid not found", AppError.NOT_FOUND);
  }

  const isPlatformAdmin =
    user?.roleId === usersRoles.adminRoleId ||
    user?.roleId === usersRoles.supperAdminRoleId;
  if (!isPlatformAdmin) {
    const [rows] = await db().query(
      `SELECT 1 FROM CompanyMembership
        WHERE userUniqueId = ? AND companyUniqueId = ?
          AND membershipStatus = 'active' AND membershipDeletedAt IS NULL
        LIMIT 1`,
      [user?.userUniqueId, bid.companyUniqueId],
    );
    if (!rows || rows.length === 0) {
      throw new AppError(
        "Access Denied: you are not an active member of the company that owns this resource",
        AppError.FORBIDDEN,
      );
    }
  }

  // Role gate: only company admin/dispatcher (or platform admin) may read.
  const allowedRoles = [
    usersRoles.adminRoleId,
    usersRoles.supperAdminRoleId,
    usersRoles.companyAdminRoleId,
    usersRoles.dispatcherRoleId,
  ];
  if (user && !allowedRoles.includes(user.roleId)) {
    throw new AppError(
      "Only a company admin or dispatcher can view driver exits",
      AppError.FORBIDDEN,
    );
  }

  const result = await exports.getAssignments({ ...filters, isDriverExit: "true" });

  // Show not-seen rows first, then seen rows (stable sort keeps createdAt desc within each group).
  if (Array.isArray(result?.data)) {
    result.data.sort((a, b) => {
      const aSeen = a?.isDriverExitSeenByCompany === "seen by company";
      const bSeen = b?.isDriverExitSeenByCompany === "seen by company";
      if (aSeen !== bSeen) return aSeen ? 1 : -1;
      return 0;
    });
  }

  // Total not-seen count across all driver-exit rows for this bid (not just the current page).
  const [countRows] = await db().query(
    `SELECT COUNT(*) AS c FROM CompanyBidVehicleAssignment cba
      WHERE cba.companyBidRequestUniqueId = ?
        AND cba.assignmentDeletedAt IS NULL
        AND cba.assignmentStatus IN ('rejected_by_driver','cancelled_by_driver')
        AND (cba.isDriverExitSeenByCompany IS NULL
             OR (cba.isDriverExitSeenByCompany <> 'seen by company'
                 AND cba.isDriverExitSeenByCompany <> 'no need to see it'))`,
    [companyBidRequestUniqueId],
  );
  result.unseenCount = Number(countRows?.[0]?.c ?? 0);
  return result;
};
