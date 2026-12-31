"use strict";

const { v4: uuidv4 } = require("uuid");
const { currentDate } = require("../Utils/CurrentDate");
const AppError = require("../Utils/AppError");
const {
  db,
  paginate,
  paginatedQuery,
  assertCompanyManageAccess,
} = require("./CompanyHelper.service");
const { getData } = require("../CRUD/Read/ReadData");
const {
  usersRoles,
  companyRoles,
  USER_STATUS,
  VEHICLE_STATUS_TYPES,
} = require("../Utils/ListOfSeedData");

// Fleet assignment is a dispatch action: owner, manager and dispatcher are
// allowed; ordinary driver members are not.
const FLEET_MANAGER_ROLE_IDS = [
  companyRoles.ownerUniqueId,
  companyRoles.managerUniqueId,
  companyRoles.dispatcherUniqueId,
];
const { insertHistoryRecord } = require("./History/History.service");
const { replaceFleetDriver } = require("./CompanyFleetDriverReplace.service");

exports.replaceFleetDriver = replaceFleetDriver;
const {
  OWNER_ROLE_IDS,
  getActiveOwnership,
  endActiveOwnership,
  createVehicleOwnership,
} = require("./VehicleOwnership.service");
const {
  assertVehicleDriversHaveNoOtherActiveCompanyAssociation,
} = require("./DriverCompanyAssociation.service");

const FLEET_AVAILABILITY_STATUSES = ["active", "inactive"];

/**
 * Refuse to activate a fleet vehicle for a driver who already has another
 * active company-fleet association. Fleet membership is role-bearing and
 * dispatch uses it to decide who can work under which company, so one driver
 * must not appear under two active fleets at once.
 */
const assertNoDriverHasOtherActiveFleetAssociation = async (
  vehicleUniqueId,
  allowedCompanyUniqueId = null,
  executor = db(),
) => {
  await assertVehicleDriversHaveNoOtherActiveCompanyAssociation(
    vehicleUniqueId,
    {
      allowedCompanyUniqueIds: allowedCompanyUniqueId
        ? [allowedCompanyUniqueId]
        : [],
      executor,
    },
  );
};

/**
 * `assignmentStatus` was the old name on CompanyVehicle. Accept it as a legacy
 * input alias, but make `fleetAvailabilityStatus` the canonical name everywhere.
 */
const resolveFleetAvailabilityStatus = (
  data = {},
  { required = false } = {},
) => {
  const hasCanonical = data.fleetAvailabilityStatus !== undefined;
  const hasLegacy = data.assignmentStatus !== undefined;
  if (!hasCanonical && !hasLegacy) {
    if (required) {
      throw new AppError(
        "Missing fleetAvailabilityStatus",
        AppError.BAD_REQUEST,
      );
    }
    return { provided: false, value: "active" };
  }
  if (
    hasCanonical &&
    hasLegacy &&
    data.fleetAvailabilityStatus !== data.assignmentStatus
  ) {
    throw new AppError(
      "fleetAvailabilityStatus conflicts with legacy assignmentStatus",
      AppError.BAD_REQUEST,
    );
  }
  const value = hasCanonical
    ? data.fleetAvailabilityStatus
    : data.assignmentStatus;
  if (!FLEET_AVAILABILITY_STATUSES.includes(value)) {
    throw new AppError("Invalid fleetAvailabilityStatus", AppError.BAD_REQUEST);
  }
  return { provided: true, value };
};

/**
 * Returns all companies a driver is associated with, via two paths:
 *   1. Direct membership  (CompanyMembership)
 *   2. Vehicle fleet      (VehicleDriver → CompanyVehicle → TransportCompany)
 *
 * This is the single source of truth for "which companies does this driver belong to?"
 * Use this instead of writing raw SQL in other services.
 *
 * @param {string} driverUserUniqueId
 * @returns {Promise<Array>} Array of company objects with a `source` field ('membership' | 'fleet')
 */
exports.getDriverCompanies = async (driverUserUniqueId) => {
  const [rows] = await db().query(
    `-- Path 1: driver is an explicit company member
     SELECT
       tc.companyUniqueId,
       tc.companyName,
       tc.companyPhone,
       tc.companyEmail,
       tc.companyAddress,
       tc.approvalStatus AS companyApprovalStatus,
       'approved' AS approvalStatus,
       NULL AS approvalReason,
       NULL AS approvedAt,
       cm.membershipUniqueId,
       cm.membershipStartDate,
       NULL               AS companyVehicleUniqueId,
       NULL               AS vehicleUniqueId,
       cr.companyRoleName,
       'membership' AS source
     FROM CompanyMembership cm
     JOIN TransportCompany tc ON cm.companyUniqueId = tc.companyUniqueId
     LEFT JOIN CompanyRoles cr ON cm.companyRoleUniqueId = cr.companyRoleUniqueId
     WHERE cm.userUniqueId = ?
       AND cm.membershipDeletedAt IS NULL
       AND tc.isDeleted = 0

     UNION

     -- Path 2: driver's vehicle is in a company fleet (approved, pending, or rejected)
     SELECT
       tc.companyUniqueId,
       tc.companyName,
       tc.companyPhone,
       tc.companyEmail,
       tc.companyAddress,
       tc.approvalStatus AS companyApprovalStatus,
       cv.approvalStatus AS approvalStatus,
       cv.approvalReason AS approvalReason,
       cv.approvedAt AS approvedAt,
       NULL               AS membershipUniqueId,
       cv.assignmentStartDate AS membershipStartDate,
       cv.companyVehicleUniqueId,
       cv.vehicleUniqueId,
       NULL               AS companyRoleName,
       'fleet'            AS source
     FROM VehicleDriver vd
     JOIN CompanyVehicle cv
        ON cv.vehicleUniqueId = vd.vehicleUniqueId
       AND cv.companyVehicleDeletedAt IS NULL
     JOIN TransportCompany tc
        ON tc.companyUniqueId = cv.companyUniqueId
       AND tc.isDeleted = 0
     WHERE vd.driverUserUniqueId = ?
       AND vd.driverLinkStatus = 'active'
       AND vd.assignmentEndDate IS NULL
     ORDER BY membershipStartDate DESC`,
    [driverUserUniqueId, driverUserUniqueId],
  );
  return rows || [];
};

/**
 * Assigns a vehicle to a transport company fleet.
 * @param {Object} data - The assignment data
 * @param {string} data.companyUniqueId - ID of the company
 * @param {string} data.vehicleUniqueId - ID of the vehicle being assigned
 * @param {Date} data.assignmentStartDate - Start date for the assignment
 * @param {string} data.createdByUserUniqueId - Originator of the assignment
 */
exports.assignVehicle = async (data) => {
  const {
    companyUniqueId,
    vehicleUniqueId,
    assignmentStartDate,
    assignmentEndDate,
    createdByUserUniqueId,
    actor,
    pendingApproval = false,
  } = data;

  const [companyCheck] = await getData({
    tableName: "TransportCompany",
    conditions: { companyUniqueId, isDeleted: 0 },
  });
  if (!companyCheck)
    throw new AppError("Company not found", AppError.NOT_FOUND);

  // HTTP callers must own/manage the target company. Trusted internal callers
  // (vehicle registration) have already performed the ownership check and do
  // not pass `actor`.
  if (actor) {
    await assertCompanyManageAccess(
      actor,
      companyUniqueId,
      FLEET_MANAGER_ROLE_IDS,
    );
  }

  // A vehicle owned by a different company cannot be pulled into this fleet.
  const activeOwnership = await getActiveOwnership(vehicleUniqueId);
  if (
    activeOwnership &&
    Number(activeOwnership.roleId) === OWNER_ROLE_IDS.COMPANY &&
    activeOwnership.ownerUniqueId !== companyUniqueId
  ) {
    throw new AppError(
      "Vehicle is owned by another company",
      AppError.CONFLICT,
    );
  }

  // A vehicle can only be in ONE company's approved active fleet.
  const [dup] = await db().query(
    `SELECT cv.companyVehicleId, cv.companyUniqueId, tc.companyName
     FROM CompanyVehicle cv
     JOIN TransportCompany tc ON cv.companyUniqueId = tc.companyUniqueId
     WHERE cv.vehicleUniqueId = ?
       AND cv.approvalStatus = 'approved'
       AND cv.fleetAvailabilityStatus = 'active'
       AND cv.companyVehicleDeletedAt IS NULL`,
    [vehicleUniqueId],
  );
  if (dup.length > 0) {
    if (dup[0].companyUniqueId === companyUniqueId) {
      return {
        message: "Company vehicle operation completed",
        data: { message: "Vehicle is already assigned to this company" },
      };
    }
    const existing = dup[0].companyName
      ? `"${dup[0].companyName}"`
      : "another company";
    throw new AppError(
      `Vehicle is already assigned to ${existing}`,
      AppError.CONFLICT,
    );
  }
  if (!pendingApproval) {
    await assertNoDriverHasOtherActiveFleetAssociation(
      vehicleUniqueId,
      companyUniqueId,
    );
  } else {
    // Supersede any prior pending request for a different company on this vehicle
    // so only the latest company selection remains pending.
    const now = currentDate();
    await db().query(
      `UPDATE CompanyVehicle
       SET fleetAvailabilityStatus = 'inactive',
           companyVehicleDeletedAt = ?,
           companyVehicleDeletedBy = ?,
           companyVehicleUpdatedAt = ?,
           companyVehicleUpdatedBy = ?
       WHERE vehicleUniqueId = ?
         AND companyUniqueId <> ?
         AND approvalStatus = 'pending'
         AND companyVehicleDeletedAt IS NULL`,
      [
        now,
        createdByUserUniqueId,
        now,
        createdByUserUniqueId,
        vehicleUniqueId,
        companyUniqueId,
      ],
    );
  }

  // An unowned vehicle becomes company-owned when it joins an approved fleet.
  // Pending driver-submitted requests never grant company ownership.
  if (!activeOwnership && !pendingApproval) {
    await createVehicleOwnership({
      vehicleUniqueId,
      ownerUniqueId: companyUniqueId,
      roleId: OWNER_ROLE_IDS.COMPANY,
      ownershipStartDate: assignmentStartDate,
      vehicleOwnershipCreatedBy: createdByUserUniqueId,
    });
  }

  const targetFleetStatus = pendingApproval ? "inactive" : "active";
  const targetApprovalStatus = pendingApproval ? "pending" : "approved";
  const now = currentDate();
  const approvedBy = pendingApproval ? null : createdByUserUniqueId;
  const approvedAt = pendingApproval ? null : now;

  // Reactivate a previously removed or rejected link instead of inserting a
  // duplicate row that would violate uq_company_vehicle.
  const [existingRow] = await db().query(
    `SELECT companyVehicleUniqueId FROM CompanyVehicle
     WHERE companyUniqueId = ? AND vehicleUniqueId = ?
     LIMIT 1`,
    [companyUniqueId, vehicleUniqueId],
  );
  if (existingRow.length > 0) {
    const companyVehicleUniqueId = existingRow[0].companyVehicleUniqueId;
    await insertHistoryRecord({
      sourceTable: "CompanyVehicle",
      conditions: { companyVehicleUniqueId },
      changeType: "UPDATE",
      changedByUserId: createdByUserUniqueId,
    });
    await db().query(
      `UPDATE CompanyVehicle
       SET fleetAvailabilityStatus = ?,
           approvalStatus = ?,
           approvalReason = NULL,
           approvedBy = ?,
           approvedAt = ?,
           assignmentStartDate = ?, assignmentEndDate = ?,
           companyVehicleDeletedAt = NULL, companyVehicleDeletedBy = NULL,
           companyVehicleUpdatedBy = ?, companyVehicleUpdatedAt = ?
       WHERE companyVehicleUniqueId = ?`,
      [
        targetFleetStatus,
        targetApprovalStatus,
        approvedBy,
        approvedAt,
        assignmentStartDate,
        assignmentEndDate || null,
        createdByUserUniqueId,
        now,
        companyVehicleUniqueId,
      ],
    );
    return {
      message: "Company vehicle operation completed",
      data: {
        companyVehicleUniqueId,
        companyUniqueId,
        approvalStatus: targetApprovalStatus,
      },
    };
  }

  const companyVehicleUniqueId = uuidv4();
  await db().query(
    `INSERT INTO CompanyVehicle
      (companyVehicleUniqueId, companyUniqueId, vehicleUniqueId,
       fleetAvailabilityStatus, approvalStatus, approvedBy, approvedAt,
       assignmentStartDate, assignmentEndDate,
       companyVehicleCreatedBy, companyVehicleCreatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      companyVehicleUniqueId,
      companyUniqueId,
      vehicleUniqueId,
      targetFleetStatus,
      targetApprovalStatus,
      approvedBy,
      approvedAt,
      assignmentStartDate,
      assignmentEndDate || null,
      createdByUserUniqueId,
      now,
    ],
  );
  return {
    message: "Company vehicle operation completed",
    data: {
      companyVehicleUniqueId,
      companyUniqueId,
      approvalStatus: targetApprovalStatus,
    },
  };
};

/**
 * Moves a vehicle from its current company fleet to a new one.
 * If the vehicle is already in the target company, returns success (no-op).
 * If it's in a different company, the old assignment is soft-deleted first.
 *
 * @param {Object} data
 * @param {string} data.companyUniqueId - Target company UUID
 * @param {string} data.vehicleUniqueId  - Vehicle UUID to move
 * @param {Date}   data.assignmentStartDate - Start date for new assignment
 * @param {string} data.createdByUserUniqueId - User performing the move
 */
exports.moveVehicle = async (data) => {
  const {
    companyUniqueId,
    vehicleUniqueId,
    assignmentStartDate,
    assignmentEndDate,
    createdByUserUniqueId,
    actor,
  } = data;

  const [companyCheck] = await getData({
    tableName: "TransportCompany",
    conditions: { companyUniqueId, isDeleted: 0 },
  });
  if (!companyCheck)
    throw new AppError("Company not found", AppError.NOT_FOUND);

  // Moving a vehicle affects both the target fleet and the fleet it currently
  // belongs to, so HTTP callers need management access to both. Platform admins
  // short-circuit inside assertCompanyManageAccess.
  if (actor) {
    await assertCompanyManageAccess(
      actor,
      companyUniqueId,
      FLEET_MANAGER_ROLE_IDS,
    );
  }

  const [existing] = await db().query(
    `SELECT cv.companyVehicleUniqueId, cv.companyUniqueId, tc.companyName
     FROM CompanyVehicle cv
     JOIN TransportCompany tc ON cv.companyUniqueId = tc.companyUniqueId
     WHERE cv.vehicleUniqueId = ? AND cv.fleetAvailabilityStatus = 'active' AND cv.companyVehicleDeletedAt IS NULL`,
    [vehicleUniqueId],
  );
  await assertNoDriverHasOtherActiveFleetAssociation(
    vehicleUniqueId,
    companyUniqueId,
  );

  // Company-owned vehicles transfer legal ownership with the fleet move. A
  // vehicle owned by an individual keeps that ownership; only its fleet link
  // moves. A third company's vehicle is never silently taken over.
  const activeOwnership = await getActiveOwnership(vehicleUniqueId);
  if (
    activeOwnership &&
    Number(activeOwnership.roleId) === OWNER_ROLE_IDS.COMPANY
  ) {
    const sourceCompanyUniqueId = activeOwnership.ownerUniqueId;
    if (sourceCompanyUniqueId !== companyUniqueId) {
      const sourceIsCurrentFleet =
        existing.length > 0 &&
        existing[0].companyUniqueId === sourceCompanyUniqueId;
      if (!sourceIsCurrentFleet) {
        throw new AppError(
          "Vehicle is owned by another company",
          AppError.CONFLICT,
        );
      }

      await endActiveOwnership({
        vehicleUniqueId,
        roleId: OWNER_ROLE_IDS.COMPANY,
        ownerUniqueId: sourceCompanyUniqueId,
        endDate: assignmentStartDate,
        changedBy: createdByUserUniqueId,
      });
      await createVehicleOwnership({
        vehicleUniqueId,
        ownerUniqueId: companyUniqueId,
        roleId: OWNER_ROLE_IDS.COMPANY,
        ownershipStartDate: assignmentStartDate,
        vehicleOwnershipCreatedBy: createdByUserUniqueId,
      });
    }
  } else if (!activeOwnership) {
    await createVehicleOwnership({
      vehicleUniqueId,
      ownerUniqueId: companyUniqueId,
      roleId: OWNER_ROLE_IDS.COMPANY,
      ownershipStartDate: assignmentStartDate,
      vehicleOwnershipCreatedBy: createdByUserUniqueId,
    });
  }

  if (existing.length > 0) {
    if (existing[0].companyUniqueId === companyUniqueId) {
      return {
        message: "Vehicle already assigned to this company",
        data: { message: "Vehicle is already assigned to this company" },
      };
    }

    if (actor) {
      await assertCompanyManageAccess(
        actor,
        existing[0].companyUniqueId,
        FLEET_MANAGER_ROLE_IDS,
      );
    }
    await insertHistoryRecord({
      sourceTable: "CompanyVehicle",
      conditions: {
        companyVehicleUniqueId: existing[0].companyVehicleUniqueId,
      },
      changeType: "DELETE",
      changedByUserId: createdByUserUniqueId,
    });

    await db().query(
      `UPDATE CompanyVehicle
       SET fleetAvailabilityStatus = 'inactive',
           assignmentEndDate = COALESCE(assignmentEndDate, ?),
           companyVehicleDeletedAt = ?, companyVehicleDeletedBy = ?,
           companyVehicleUpdatedAt = ?, companyVehicleUpdatedBy = ?
       WHERE companyVehicleUniqueId = ?`,
      [
        currentDate(),
        currentDate(),
        createdByUserUniqueId,
        currentDate(),
        createdByUserUniqueId,
        existing[0].companyVehicleUniqueId,
      ],
    );
  }

  const [previousAssignments] = await db().query(
    `SELECT companyVehicleUniqueId
     FROM CompanyVehicle
     WHERE companyUniqueId = ? AND vehicleUniqueId = ?`,
    [companyUniqueId, vehicleUniqueId],
  );
  if (previousAssignments.length > 0) {
    const previousAssignment = previousAssignments[0];
    await insertHistoryRecord({
      sourceTable: "CompanyVehicle",
      conditions: {
        companyVehicleUniqueId: previousAssignment.companyVehicleUniqueId,
      },
      changeType: "UPDATE",
      changedByUserId: createdByUserUniqueId,
    });

    await db().query(
      `UPDATE CompanyVehicle
       SET fleetAvailabilityStatus = 'active',
           assignmentStartDate = ?, assignmentEndDate = ?,
           companyVehicleDeletedAt = NULL, companyVehicleDeletedBy = NULL,
           companyVehicleUpdatedBy = ?, companyVehicleUpdatedAt = ?
       WHERE companyVehicleUniqueId = ?`,
      [
        assignmentStartDate,
        assignmentEndDate || null,
        createdByUserUniqueId,
        currentDate(),
        previousAssignment.companyVehicleUniqueId,
      ],
    );
    return {
      message: "Company vehicle operation completed",
      data: {
        companyVehicleUniqueId: previousAssignment.companyVehicleUniqueId,
      },
    };
  }

  const companyVehicleUniqueId = uuidv4();
  await db().query(
    `INSERT INTO CompanyVehicle
      (companyVehicleUniqueId, companyUniqueId, vehicleUniqueId,
       fleetAvailabilityStatus, assignmentStartDate, assignmentEndDate,
       companyVehicleCreatedBy, companyVehicleCreatedAt)
     VALUES (?, ?, ?, 'active', ?, ?, ?, ?)`,
    [
      companyVehicleUniqueId,
      companyUniqueId,
      vehicleUniqueId,
      assignmentStartDate,
      assignmentEndDate || null,
      createdByUserUniqueId,
      currentDate(),
    ],
  );
  return {
    message: "Company vehicle operation completed",
    data: { companyVehicleUniqueId },
  };
};

/**
 * @param {Object} [filters={}] - Query filters (companyUniqueId, vehicleUniqueId, status)
 * @param {Object} [user={}] - Authenticated user object for data segregation
 * @returns {Promise<Object>} Paginated list of company vehicles
 */
exports.getCompanyVehicles = async (filters = {}, user = {}) => {
  const { page, limit, offset } = paginate(filters);
  const clauses = ["companyVehicleDeletedAt IS NULL"];
  const params = [];

  const { userUniqueId, roleId } = user;
  const isAdmin =
    roleId === usersRoles.adminRoleId ||
    roleId === usersRoles.supperAdminRoleId;

  let resolvedCompanyUniqueId = null;

  if (isAdmin) {
    // Admins can see everything or target a specific company
    resolvedCompanyUniqueId = filters.companyUniqueId || null;
  } else {
    // Standard users MUST resolve to their own company
    const [membership] = await db().query(
      `SELECT companyUniqueId FROM CompanyMembership 
       WHERE userUniqueId = ? AND membershipStatus = 'active' AND membershipDeletedAt IS NULL`,
      [userUniqueId],
    );

    if (!membership || membership.length === 0) {
      throw new AppError(
        "User is not an active member of any transport company",
        AppError.FORBIDDEN,
      );
    }

    if (filters.companyUniqueId) {
      const isMember = membership.some(
        (m) => m.companyUniqueId === filters.companyUniqueId,
      );
      if (!isMember) {
        throw new AppError(
          "Access Denied: You are not an active member of the specified company",
          AppError.FORBIDDEN,
        );
      }
      resolvedCompanyUniqueId = filters.companyUniqueId;
    } else {
      const distinctCompanies = [...new Set(membership.map((m) => m.companyUniqueId).filter(Boolean))];
      if (distinctCompanies.length === 1) {
        resolvedCompanyUniqueId = distinctCompanies[0];
      } else {
        throw new AppError(
          "You belong to multiple companies. Please provide companyUniqueId in your query to specify which company you are fetching data for.",
          AppError.BAD_REQUEST,
        );
      }
    }
  }

  if (resolvedCompanyUniqueId) {
    clauses.push("cv.companyUniqueId = ?");
    params.push(resolvedCompanyUniqueId);
  }

  if (filters.vehicleUniqueId) {
    clauses.push("cv.vehicleUniqueId = ?");
    params.push(filters.vehicleUniqueId);
  }
  const searchTerm =
    typeof filters.search === "string" ? filters.search.trim() : "";
  if (searchTerm) {
    const term = `%${searchTerm}%`;
    clauses.push(
      "(v.licensePlate LIKE ? OR vt.vehicleTypeName LIKE ? OR u.fullName LIKE ? OR u.phoneNumber LIKE ?)",
    );
    params.push(term, term, term, term);
  }
  if (filters.expiringSoon === true || filters.expiringSoon === "true") {
    clauses.push(
      "EXISTS (SELECT 1 FROM AttachedDocuments ad WHERE ad.ownerType = 'vehicle' AND ad.ownerUniqueId = cv.vehicleUniqueId AND ad.documentExpirationDate IS NOT NULL AND ad.attachedDocumentAcceptance <> 'REJECTED' AND ad.documentExpirationDate <= DATE_ADD(CURDATE(), INTERVAL 30 DAY))",
    );
  }
  if (filters.maintenanceDue === true || filters.maintenanceDue === "true") {
    clauses.push(
      "(SELECT vm.nextDueDate FROM VehicleMaintenance vm WHERE vm.vehicleUniqueId = cv.vehicleUniqueId AND vm.maintenanceDeletedAt IS NULL AND vm.nextDueDate IS NOT NULL ORDER BY vm.maintenanceDate DESC, vm.maintenanceId DESC LIMIT 1) <= CURDATE()",
    );
  }
  const statusFilter = resolveFleetAvailabilityStatus(filters, {
    required: false,
  });
  if (statusFilter.provided) {
    clauses.push("cv.fleetAvailabilityStatus = ?");
    params.push(statusFilter.value);
  }
  if (filters.approvalStatus) {
    clauses.push("cv.approvalStatus = ?");
    params.push(filters.approvalStatus);
  }
  if (filters.driverStatus === "active") {
    clauses.push("ursc.statusId = ?");
    params.push(USER_STATUS.ACTIVE);
  } else if (filters.driverStatus === "inactive") {
    clauses.push(
      "vd.driverUserUniqueId IS NOT NULL AND (ursc.statusId IS NULL OR ursc.statusId <> ?)",
    );
    params.push(USER_STATUS.ACTIVE);
  }
  if (filters.carryingCapacity) {
    clauses.push("vt.carryingCapacity = ?");
    params.push(filters.carryingCapacity);
  }
  if (filters.vehicleTypeName) {
    clauses.push("vt.vehicleTypeName LIKE ?");
    params.push(`%${filters.vehicleTypeName}%`);
  }

  const where = `WHERE ${clauses.join(" AND ")}`;
  const sortColumns = {
    licensePlate: "v.licensePlate",
    vehicleTypeName: "vt.vehicleTypeName",
    driverFullName: "u.fullName",
    assignmentStatus: "cv.fleetAvailabilityStatus",
    documentExpiry: "nearestDocumentExpiry",
    nextServiceDueDate: "nextServiceDueDate",
    lastActivity:
      "COALESCE(cv.companyVehicleUpdatedAt, cv.companyVehicleCreatedAt)",
  };
  const sortColumn =
    sortColumns[filters.sortBy] || "cv.companyVehicleCreatedAt";
  const sortOrder =
    String(filters.sortOrder || "").toLowerCase() === "asc" ? "ASC" : "DESC";
  const orderBy = `ORDER BY ${sortColumn} ${sortOrder}`;
  const result = await paginatedQuery(
    `SELECT cv.*,
            v.licensePlate, v.color,
            vt.vehicleTypeName, vt.carryingCapacity,
            tc.companyName, tc.companyPhone, tc.companyEmail, tc.companyAddress, tc.approvalStatus AS companyApprovalStatus,
            vd.driverUserUniqueId,
            vd.assignmentStartDate AS driverAssignmentStartDate,
            u.fullName  AS driverFullName,
            u.phoneNumber AS driverPhoneNumber,
            u.email AS driverEmail,
            ursc.statusId AS driverStatusId,
            s.statusName AS driverStatusName,
            s.statusDescription AS driverStatusDescription,
            vs.VehicleStatusTypeId,
            vs.statusDescription,
            vst.VehicleStatusTypeUniqueId,
            vst.VehicleStatusTypeName,
            vst.VehicleStatusTypeDescription,
            cv.fleetAvailabilityStatus AS fleetAvailabilityStatusRaw,
            CASE
              WHEN vs.VehicleStatusTypeId = ${VEHICLE_STATUS_TYPES.ACTIVE}
               AND cv.approvalStatus = 'approved'
                THEN cv.fleetAvailabilityStatus
              ELSE 'inactive'
            END AS effectiveFleetAvailabilityStatus,
            (SELECT MIN(ad.documentExpirationDate)
               FROM AttachedDocuments ad
              WHERE ad.ownerType = 'vehicle'
                AND ad.ownerUniqueId = cv.vehicleUniqueId
                AND ad.documentExpirationDate IS NOT NULL
                AND ad.attachedDocumentAcceptance <> 'REJECTED') AS nearestDocumentExpiry,
            (SELECT vm.nextDueDate
               FROM VehicleMaintenance vm
              WHERE vm.vehicleUniqueId = cv.vehicleUniqueId
                AND vm.maintenanceDeletedAt IS NULL
                AND vm.nextDueDate IS NOT NULL
              ORDER BY vm.maintenanceDate DESC, vm.maintenanceId DESC
              LIMIT 1) AS nextServiceDueDate
     FROM CompanyVehicle cv
     JOIN Vehicle v ON cv.vehicleUniqueId = v.vehicleUniqueId
     JOIN VehicleTypes vt ON v.vehicleTypeUniqueId = vt.vehicleTypeUniqueId
     JOIN TransportCompany tc ON tc.companyUniqueId = cv.companyUniqueId
     LEFT JOIN VehicleDriver vd
            ON vd.vehicleUniqueId = cv.vehicleUniqueId
           AND vd.driverLinkStatus = 'active'
           AND vd.assignmentEndDate IS NULL
     LEFT JOIN Users u ON u.userUniqueId = vd.driverUserUniqueId
     LEFT JOIN UserRole ur
            ON ur.userUniqueId = vd.driverUserUniqueId
           AND ur.roleId = ${usersRoles.driverRoleId}
           AND ur.userRoleDeletedAt IS NULL
     LEFT JOIN UserRoleStatusCurrent ursc ON ursc.userRoleId = ur.userRoleId
     LEFT JOIN Statuses s ON s.statusId = ursc.statusId
     LEFT JOIN (
       SELECT vs.*
       FROM VehicleStatus vs
       INNER JOIN (
         SELECT vehicleUniqueId, MAX(vehicleStatusId) AS latestVehicleStatusId
         FROM VehicleStatus
         WHERE statusEndDate IS NULL AND vehicleStatusDeletedAt IS NULL
         GROUP BY vehicleUniqueId
       ) latest ON latest.latestVehicleStatusId = vs.vehicleStatusId
     ) vs ON vs.vehicleUniqueId = cv.vehicleUniqueId
     LEFT JOIN VehicleStatusTypes vst
            ON vst.VehicleStatusTypeId = vs.VehicleStatusTypeId
           AND vst.VehicleStatusTypeDeletedAt IS NULL
     ${where}
     ${orderBy}`,
    `SELECT COUNT(DISTINCT cv.companyVehicleUniqueId) AS total FROM CompanyVehicle cv
     JOIN Vehicle v ON cv.vehicleUniqueId = v.vehicleUniqueId
     JOIN VehicleTypes vt ON v.vehicleTypeUniqueId = vt.vehicleTypeUniqueId
     LEFT JOIN VehicleDriver vd
            ON vd.vehicleUniqueId = cv.vehicleUniqueId
           AND vd.driverLinkStatus = 'active'
           AND vd.assignmentEndDate IS NULL
     LEFT JOIN UserRole ur
            ON ur.userUniqueId = vd.driverUserUniqueId
           AND ur.roleId = ${usersRoles.driverRoleId}
           AND ur.userRoleDeletedAt IS NULL
     LEFT JOIN UserRoleStatusCurrent ursc ON ursc.userRoleId = ur.userRoleId
     ${where}`,
    params,
    page,
    limit,
    offset,
  );

  result.data = (result.data || []).map(
    ({
      effectiveFleetAvailabilityStatus,
      fleetAvailabilityStatusRaw,
      fleetAvailabilityStatus,
      ...row
    }) => ({
      ...row,
      // Canonical value is dispatch-aware; a non-active vehicle is never shown as available.
      fleetAvailabilityStatus: effectiveFleetAvailabilityStatus || "inactive",
      // Raw stored fleet-pool flag, kept under its established name.
      fleetAssignmentStatus:
        fleetAvailabilityStatusRaw || fleetAvailabilityStatus || "inactive",
      // Legacy aliases for existing clients.
      assignmentStatus: effectiveFleetAvailabilityStatus || "inactive",
    }),
  );

  // Live trip + assignable flag. The client must not merge assignment data to
  // know whether a truck is on a job or blocked from assignment.
  const vehicleIds = [
    ...new Set(result.data.map((row) => row.vehicleUniqueId).filter(Boolean)),
  ];
  const tripsByVehicle = new Map();
  if (vehicleIds.length > 0) {
    const [tripRows] = await db().query(
      `SELECT cba.vehicleUniqueId,
              cba.assignmentStatus AS tripAssignmentStatus,
              cba.assignmentUpdatedAt AS tripUpdatedAt,
              sr.journeyStatusId     AS tripJourneyStatusId,
              js.journeyStatusName   AS tripJourneyStatusName
         FROM CompanyBidVehicleAssignment cba
         JOIN DriverRequest dr  ON cba.driverRequestUniqueId  = dr.driverRequestUniqueId
         JOIN ShipperRequest sr ON cba.shipperRequestUniqueId = sr.shipperRequestUniqueId
         LEFT JOIN JourneyStatus js ON js.journeyStatusId = sr.journeyStatusId
        WHERE cba.assignmentDeletedAt IS NULL
          AND cba.vehicleUniqueId IN (?)
          AND cba.assignmentStatus NOT IN ('completed','cancelled_by_company','cancelled_by_shipper','cancelled_by_driver','rejected_by_driver')
        ORDER BY cba.assignmentUpdatedAt DESC`,
      [vehicleIds],
    );
    for (const trip of tripRows || []) {
      if (!tripsByVehicle.has(trip.vehicleUniqueId)) {
        tripsByVehicle.set(trip.vehicleUniqueId, trip);
      }
    }
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  result.data = result.data.map((row) => {
    const trip = tripsByVehicle.get(row.vehicleUniqueId) || null;
    const dueDate = row.nextServiceDueDate
      ? new Date(row.nextServiceDueDate)
      : null;
    if (dueDate) dueDate.setHours(0, 0, 0, 0);
    const serviceDue = Boolean(dueDate && dueDate <= today);
    return {
      ...row,
      tripActive: Boolean(trip),
      tripAssignmentStatus: trip ? trip.tripAssignmentStatus : null,
      tripJourneyStatusId: trip ? trip.tripJourneyStatusId : null,
      tripJourneyStatusName: trip ? trip.tripJourneyStatusName : null,
      serviceDue,
      // Dispatch can assign this truck only when approved, pool flag is active,
      // no live assignment holds it, and no service is due.
      isAssignable:
        row.approvalStatus === "approved" &&
        row.fleetAvailabilityStatus === "active" &&
        !trip &&
        !serviceDue,
      lastActivityAt: trip?.tripUpdatedAt || row.companyVehicleUpdatedAt || null,
    };
  });

  return result;
};

exports.removeVehicle = async (
  companyVehicleUniqueId,
  deletedBy,
  user = {},
) => {
  const [rows] = await db().query(
    `SELECT companyVehicleUniqueId, companyUniqueId, vehicleUniqueId
     FROM CompanyVehicle
     WHERE companyVehicleUniqueId = ? AND companyVehicleDeletedAt IS NULL
     LIMIT 1`,
    [companyVehicleUniqueId],
  );
  const fleetRow = rows[0];
  if (!fleetRow) {
    throw new AppError(
      "Fleet assignment not found or already removed",
      AppError.NOT_FOUND,
    );
  }

  // Fleet removal is a dispatch action, but it also ends company ownership;
  // require owner/manager/dispatcher rather than plain membership.
  await assertCompanyManageAccess(
    user,
    fleetRow.companyUniqueId,
    FLEET_MANAGER_ROLE_IDS,
  );

  await insertHistoryRecord({
    sourceTable: "CompanyVehicle",
    conditions: { companyVehicleUniqueId },
    changeType: "DELETE",
    changedByUserId: deletedBy,
  });

  const now = currentDate();
  const [res] = await db().query(
    `UPDATE CompanyVehicle
     SET fleetAvailabilityStatus = 'inactive',
         assignmentEndDate = COALESCE(assignmentEndDate, ?),
         companyVehicleDeletedAt = ?, companyVehicleDeletedBy = ?,
         companyVehicleUpdatedAt = ?, companyVehicleUpdatedBy = ?
     WHERE companyVehicleUniqueId = ? AND companyVehicleDeletedAt IS NULL`,
    [now, now, deletedBy, now, deletedBy, companyVehicleUniqueId],
  );
  if (res.affectedRows === 0) {
    throw new AppError(
      "Fleet assignment not found or already removed",
      AppError.NOT_FOUND,
    );
  }

  // If this company legally owns the vehicle, removing it from the fleet ends
  // and soft-deletes that ownership (the vehicle itself still exists). A
  // driver/individual ownership is never touched.
  await endActiveOwnership({
    vehicleUniqueId: fleetRow.vehicleUniqueId,
    roleId: OWNER_ROLE_IDS.COMPANY,
    ownerUniqueId: fleetRow.companyUniqueId,
    endDate: now,
    changedBy: deletedBy,
    softDelete: true,
  });

  return { message: "Vehicle removed from company fleet", data: null };
};

// Resolve the owning company for a fleet row and verify the caller may touch it.
async function assertCompanyVehicleAccess(user, companyVehicleUniqueId) {
  const [rows] = await db().query(
    `SELECT companyUniqueId FROM CompanyVehicle
     WHERE companyVehicleUniqueId = ? AND companyVehicleDeletedAt IS NULL`,
    [companyVehicleUniqueId],
  );
  if (!rows || rows.length === 0) {
    throw new AppError(
      "Fleet assignment not found or already removed",
      AppError.NOT_FOUND,
    );
  }
  return assertCompanyManageAccess(
    user,
    rows[0].companyUniqueId,
    FLEET_MANAGER_ROLE_IDS,
  );
}

// Partial update of a fleet assignment's status and/or dates (D2).
//
// The console's vehicle edit form pointed at `/api/company/fleet/:id`, which the
// backend never mounted — the real mount has no generic PATCH. Identity
// (companyUniqueId / vehicleUniqueId) is fixed at assignment time, and removal
// has its own DELETE endpoint, so only these three fields are editable here.
const UPDATABLE_FLEET_COLUMNS = {
  assignmentStartDate: "assignmentStartDate",
  assignmentEndDate: "assignmentEndDate",
};

exports.updateCompanyVehicle = async (
  companyVehicleUniqueId,
  changes = {},
  user = {},
) => {
  await assertCompanyVehicleAccess(user, companyVehicleUniqueId);

  const [currentRows] = await db().query(
    `SELECT vehicleUniqueId, companyUniqueId, approvalStatus
       FROM CompanyVehicle
      WHERE companyVehicleUniqueId = ?
      LIMIT 1`,
    [companyVehicleUniqueId],
  );
  const current = currentRows[0];
  if (!current) {
    throw new AppError("Company vehicle not found", AppError.NOT_FOUND);
  }

  const setParts = [];
  const values = [];
  const statusUpdate = resolveFleetAvailabilityStatus(changes, {
    required: false,
  });
  if (statusUpdate.provided) {
    if (statusUpdate.value === "active" && current.approvalStatus !== "approved") {
      throw new AppError(
        "Cannot activate a vehicle before company approval",
        AppError.CONFLICT,
      );
    }
    setParts.push("fleetAvailabilityStatus = ?");
    values.push(statusUpdate.value);
  }
  for (const [field, column] of Object.entries(UPDATABLE_FLEET_COLUMNS)) {
    if (changes[field] !== undefined) {
      setParts.push(`${column} = ?`);
      values.push(changes[field]);
    }
  }
  if (setParts.length === 0) {
    throw new AppError(
      "No updatable fields provided. Expected at least one of: fleetAvailabilityStatus, assignmentStartDate, assignmentEndDate.",
      AppError.BAD_REQUEST,
    );
  }
  if (statusUpdate.provided && statusUpdate.value === "active") {
    await assertNoDriverHasOtherActiveFleetAssociation(
      current.vehicleUniqueId,
      current.companyUniqueId,
    );
  }

  await insertHistoryRecord({
    sourceTable: "CompanyVehicle",
    conditions: { companyVehicleUniqueId },
    changeType: "UPDATE",
    changedByUserId: user.userUniqueId,
  });

  setParts.push("companyVehicleUpdatedBy = ?", "companyVehicleUpdatedAt = ?");
  values.push(user.userUniqueId, currentDate(), companyVehicleUniqueId);

  await db().query(
    `UPDATE CompanyVehicle SET ${setParts.join(", ")} WHERE companyVehicleUniqueId = ?`,
    values,
  );

  const [updated] = await db().query(
    `SELECT companyVehicleUniqueId, companyUniqueId, vehicleUniqueId,
            fleetAvailabilityStatus, assignmentStartDate, assignmentEndDate,
            companyVehicleUpdatedAt
     FROM CompanyVehicle WHERE companyVehicleUniqueId = ?`,
    [companyVehicleUniqueId],
  );
  const row = updated?.[0] ?? null;
  return {
    message: "Fleet assignment updated successfully",
    data: row
      ? {
          ...row,
          // Legacy alias for existing clients.
          assignmentStatus: row.fleetAvailabilityStatus,
        }
      : null,
  };
};

// Company Owner/Manager approval or rejection for driver-submitted fleet links.
exports.updateCompanyVehicleApproval = async (
  companyVehicleUniqueId,
  changes = {},
  user = {},
) => {
  const [currentRows] = await db().query(
    `SELECT companyVehicleUniqueId, vehicleUniqueId, companyUniqueId, approvalStatus
       FROM CompanyVehicle
      WHERE companyVehicleUniqueId = ? AND companyVehicleDeletedAt IS NULL
      LIMIT 1`,
    [companyVehicleUniqueId],
  );
  const current = currentRows[0];
  if (!current) {
    throw new AppError("Company vehicle not found", AppError.NOT_FOUND);
  }

  // Only Company Owner or Manager (or platform admin) can approve/reject.
  await assertCompanyManageAccess(user, current.companyUniqueId);

  const nextApproval = changes.approvalStatus;
  if (!["approved", "rejected"].includes(nextApproval)) {
    throw new AppError(
      "approvalStatus must be 'approved' or 'rejected'",
      AppError.BAD_REQUEST,
    );
  }

  if (nextApproval === "approved") {
    const [dup] = await db().query(
      `SELECT cv.companyUniqueId, tc.companyName
         FROM CompanyVehicle cv
         JOIN TransportCompany tc ON cv.companyUniqueId = tc.companyUniqueId
        WHERE cv.vehicleUniqueId = ?
          AND cv.companyUniqueId <> ?
          AND cv.approvalStatus = 'approved'
          AND cv.fleetAvailabilityStatus = 'active'
          AND cv.companyVehicleDeletedAt IS NULL
        LIMIT 1`,
      [current.vehicleUniqueId, current.companyUniqueId],
    );
    if (dup.length > 0) {
      const existing = dup[0].companyName
        ? `"${dup[0].companyName}"`
        : "another company";
      throw new AppError(
        `Vehicle is already approved in ${existing}`,
        AppError.CONFLICT,
      );
    }
    await assertNoDriverHasOtherActiveFleetAssociation(
      current.vehicleUniqueId,
      current.companyUniqueId,
    );
  }

  await insertHistoryRecord({
    sourceTable: "CompanyVehicle",
    conditions: { companyVehicleUniqueId },
    changeType: "UPDATE",
    changedByUserId: user.userUniqueId,
  });

  const now = currentDate();
  const nextFleetStatus = nextApproval === "approved" ? "active" : "inactive";
  const reason = changes.approvalReason ? String(changes.approvalReason).trim() : null;

  await db().query(
    `UPDATE CompanyVehicle
        SET approvalStatus = ?,
            fleetAvailabilityStatus = ?,
            approvalReason = ?,
            approvedBy = ?,
            approvedAt = ?,
            companyVehicleUpdatedBy = ?,
            companyVehicleUpdatedAt = ?
      WHERE companyVehicleUniqueId = ?`,
    [
      nextApproval,
      nextFleetStatus,
      reason,
      user.userUniqueId,
      now,
      user.userUniqueId,
      now,
      companyVehicleUniqueId,
    ],
  );

  const [updated] = await db().query(
    `SELECT companyVehicleUniqueId, companyUniqueId, vehicleUniqueId,
            fleetAvailabilityStatus, approvalStatus, approvalReason,
            approvedBy, approvedAt, assignmentStartDate, assignmentEndDate,
            companyVehicleUpdatedAt
       FROM CompanyVehicle
      WHERE companyVehicleUniqueId = ?`,
    [companyVehicleUniqueId],
  );

  return {
    message:
      nextApproval === "approved"
        ? "Vehicle approved for company fleet"
        : "Vehicle rejected from company fleet",
    data: updated?.[0] ?? null,
  };
};
