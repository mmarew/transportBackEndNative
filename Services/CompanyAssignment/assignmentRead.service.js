"use strict";

const { paginate, paginatedQuery, db } = require("../CompanyHelper.service");
const AppError = require("../../Utils/AppError");
const { usersRoles } = require("../../Utils/ListOfSeedData");

const UNASSIGNED_NAMES = new Set(["", "—", "-", "unassigned", "ያልተመደበ"]);

const tabCategoryOf = (r) => {
  const status = String(r?.assignmentStatus ?? "").toLowerCase().trim();
  if (status === "rejected_by_driver" || status === "cancelled_by_driver") {
    return "rejected";
  }
  const jid = r?.journeyStatusId ?? r?.srJourneyStatusId;
  const completedStatus =
    status.includes("completed") ||
    status.includes("delivered") ||
    status.includes("done") ||
    status.includes("finished");
  if (completedStatus || r?.journeyCompletedAt || jid === 9 || jid === 14) {
    return "completed";
  }
  const uid = String(r?.assignmentUniqueId ?? "");
  if (uid.startsWith("unassigned-") || uid.startsWith("conflict-")) {
    return "unassigned";
  }
  const name = String(r?.fullName ?? "").trim().toLowerCase();
  if (UNASSIGNED_NAMES.has(name)) return "unassigned";
  const unassignedStatuses = new Set([
    "rejected_by_driver",
    "cancelled_by_driver",
    "cancelled",
    "unassigned",
  ]);
  if (
    unassignedStatuses.has(status) ||
    status.includes("reject") ||
    status.includes("cancel")
  ) {
    return "unassigned";
  }
  return "assigned";
};

exports.getAssignments = async (filters = {}) => {
  const user = filters && filters.user;
  const isPlatformAdmin =
    user?.roleId === usersRoles.adminRoleId ||
    user?.roleId === usersRoles.supperAdminRoleId;

  // When scoped to a bid, allow its owning shipper or active company members
  // to read assignments. Other callers (e.g. drivers) stay restricted to their
  // own assignment rows.
  let isCompanyMember = false;
  let isShipperOwner = false;
  if (user && !isPlatformAdmin) {
    if (filters.companyBidRequestUniqueId) {
      const [[bid]] = await db().query(
        `SELECT cbr.companyUniqueId, srb.shipperUserUniqueId
           FROM CompanyBidRequest cbr
           INNER JOIN ShipperRequestBatch srb
             ON srb.batchUniqueId = cbr.shipperRequestBatchUniqueId
            AND srb.batchDeletedAt IS NULL
          WHERE cbr.companyBidRequestUniqueId = ?
            AND cbr.companyBidRequestDeletedAt IS NULL
          LIMIT 1`,
        [filters.companyBidRequestUniqueId],
      );
      if (!bid) {
        throw new AppError("Bid not found", AppError.NOT_FOUND);
      }
      isShipperOwner =
        user.roleId === usersRoles.shipperRoleId &&
        bid.shipperUserUniqueId === user.userUniqueId;

      if (!isShipperOwner) {
        const [rows] = await db().query(
          `SELECT 1 FROM CompanyMembership
            WHERE userUniqueId = ? AND companyUniqueId = ?
              AND membershipStatus = 'active' AND membershipDeletedAt IS NULL
            LIMIT 1`,
          [user.userUniqueId, bid.companyUniqueId],
        );
        isCompanyMember = !!(rows && rows.length > 0);
      }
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

  // Non-admins who are neither the owning shipper nor company members
  // (including drivers) may only see their own rows.
  if (user && !isPlatformAdmin && !isCompanyMember && !isShipperOwner) {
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
  if (filters.excludeDriverExit === "true" || filters.excludeDriverExit === true) {
    clauses.push(
      "cba.assignmentStatus NOT IN ('rejected_by_driver','cancelled_by_driver')",
    );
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
    tabCategory: tabCategoryOf(r),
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

exports.getAssignmentCounts = async (filters = {}) => {
  const user = filters && filters.user;
  const companyBidRequestUniqueId = filters.companyBidRequestUniqueId;
  if (!companyBidRequestUniqueId) {
    throw new (require("../../Utils/AppError"))(
      "companyBidRequestUniqueId is required",
      require("../../Utils/AppError").BAD_REQUEST,
    );
  }

  const counts = {
    unassigned: 0,
    assigned: 0,
    completed: 0,
    rejected: 0,
    rejectedUnseen: 0,
  };

  const CATEGORY_PRIORITY = { unassigned: 1, assigned: 2, completed: 3 };
  const slotCategoryByKey = new Map();
  const seenRejectedIds = new Set();

  const resolveSlotKey = (r, idx) => {
    const srUid = String(r?.shipperRequest?.shipperRequestUniqueId ?? "").trim();
    if (srUid) return `sr:${srUid}`;
    const srId = Number(r?.shipperRequest?.shipperRequestId);
    if (Number.isFinite(srId) && srId > 0) return `sr-id:${srId}`;
    const asgUid = String(r?.assignmentUniqueId ?? "").trim();
    if (asgUid && !asgUid.startsWith("unassigned-") && !asgUid.startsWith("conflict-")) {
      return `asg:${asgUid}`;
    }
    return `row:${idx}`;
  };

  let page = 1;
  const limit = 100;
  let rowIndex = 0;
  while (true) {
    const result = await exports.getAssignments({
      ...filters,
      companyBidRequestUniqueId,
      page,
      limit,
      user,
    });
    const rows = Array.isArray(result?.data) ? result.data : [];
    for (const r of rows) {
      rowIndex += 1;
      const cat = r?.tabCategory;
      if (cat === "rejected") {
        const rejKey = String(r?.assignmentUniqueId ?? "").trim() || `rej:${rowIndex}`;
        if (seenRejectedIds.has(rejKey)) continue;
        seenRejectedIds.add(rejKey);
        counts.rejected += 1;
        const seen = r?.isDriverExitSeenByCompany;
        if (seen !== "seen by company" && seen !== "no need to see it") {
          counts.rejectedUnseen += 1;
        }
        continue;
      }

      if (cat && Object.prototype.hasOwnProperty.call(CATEGORY_PRIORITY, cat)) {
        const slotKey = resolveSlotKey(r, rowIndex);
        const existingCat = slotCategoryByKey.get(slotKey);
        if (
          !existingCat ||
          CATEGORY_PRIORITY[cat] > CATEGORY_PRIORITY[existingCat]
        ) {
          slotCategoryByKey.set(slotKey, cat);
        }
      }
    }
    const total = Number(result?.pagination?.totalItems ?? rows.length);
    if (rows.length < limit || page * limit >= total) break;
    page += 1;
  }

  for (const cat of slotCategoryByKey.values()) {
    counts[cat] += 1;
  }

  return counts;
};
