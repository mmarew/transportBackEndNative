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
const { usersRoles, companyRoles } = require("../Utils/ListOfSeedData");
const { insertHistoryRecord } = require("./History/History.service");
const {
  assertDriverHasNoOtherActiveCompanyAssociation,
} = require("./DriverCompanyAssociation.service");

/**
 * Adds a new member to a company with a specific role ID.
 *
 * @param {Object} data - Membership data
 * @param {string} data.companyUniqueId - ID of the company
 * @param {string} data.userUniqueId - ID of the user (or "self")
 * @param {string} data.companyRoleUniqueId - Valid UUID of the company role
 * @param {string} data.membershipStartDate - ISO date
 * @param {string} [data.membershipEndDate] - Optional ISO date
 * @param {string} data.createdByUserUniqueId - ID of the creator
 * @param {boolean} [data.skipApprovalCheck=false] - For system auto-linking
 * @returns {Promise<Object>} Success message and new membershipUniqueId
 */
exports.addMember = async (data) => {
  const {
    companyUniqueId,
    userUniqueId,
    companyRoleUniqueId,
    membershipStartDate,
    membershipEndDate,
    createdByUserUniqueId,
    skipApprovalCheck = false,
    actor,
    systemInitiated = false,
  } = data;

  // Only the company's owner/manager (or a platform admin) may add members.
  // Internal callers (company provisioning) pass systemInitiated: true.
  if (!systemInitiated) {
    await assertCompanyManageAccess(actor, companyUniqueId);
  }

  // Verify company exists
  const [companyRow] = await getData({
    tableName: "TransportCompany",
    conditions: { companyUniqueId, isDeleted: 0 },
  });
  if (!companyRow) throw new AppError("Company not found", AppError.NOT_FOUND);
  const company = companyRow;

  // Status check (unless skipped for initial creation)
  if (!skipApprovalCheck && company.approvalStatus !== "approved") {
    throw new AppError("Company is not approved yet", AppError.BAD_REQUEST);
  }

  // Company-side driver registration creates the explicit company membership
  // relation. Do not allow a second active company tie through membership or
  // fleet; deactivate the current one before adding this driver.
  if (companyRoleUniqueId === companyRoles.driverUniqueId) {
    await assertDriverHasNoOtherActiveCompanyAssociation(userUniqueId, {
      allowedCompanyUniqueIds: [companyUniqueId],
    });
  }

  const [existing] = await db().query(
    "SELECT membershipUniqueId, membershipDeletedAt FROM CompanyMembership WHERE companyUniqueId = ? AND userUniqueId = ? AND companyRoleUniqueId = ?",
    [companyUniqueId, userUniqueId, companyRoleUniqueId],
  );
  if (existing.length > 0) {
    return { message: "Member already exists", data: { membershipUniqueId: existing[0].membershipUniqueId } };
  }

  const membershipUniqueId = uuidv4();
  await db().query(
    `INSERT INTO CompanyMembership
      (membershipUniqueId, companyUniqueId, userUniqueId, companyRoleUniqueId,
       membershipStatus, membershipStartDate, membershipEndDate,
       membershipCreatedBy, membershipCreatedAt)
     VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
    [
      membershipUniqueId,
      companyUniqueId,
      userUniqueId,
      companyRoleUniqueId, // This is now a UUID from the schema
      membershipStartDate,
      membershipEndDate || null,
      createdByUserUniqueId,
      currentDate(),
    ],
  );
  return { message: "Member added successfully", data: { membershipUniqueId } };
};

/**
   * Retrieves a list of company members with roles and user profile details.
   * Performs JOINs with CompanyRoles and Users tables.
   *
   * @param {Object} [filters={}] - Query filters (userUniqueId, companyUniqueId, companyRoleUniqueId, companyRoleName, membershipStatus, etc.)
   * @param {Object} [user={}] - Authenticated user object for data segregation
   * @returns {Promise<Object>} Paginated list of members with fullName, role name, etc.
   */
exports.getMembers = async (filters = {}, user = {}) => {
  const { page, limit, offset } = paginate(filters);
  const clauses = ["cm.membershipDeletedAt IS NULL"];
  const params = [];

  // Data Segregation: Non-admins only see members of companies they belong to
  if (
    user.roleId !== usersRoles.adminRoleId &&
      user.roleId !== usersRoles.supperAdminRoleId
  ) {
    clauses.push(
      `cm.companyUniqueId IN (
        SELECT companyUniqueId FROM CompanyMembership 
        WHERE userUniqueId = ? AND membershipDeletedAt IS NULL
      )`,
    );
    params.push(user.userUniqueId);
  }

  if (filters.companyUniqueId) {
    clauses.push("cm.companyUniqueId = ?");
    params.push(filters.companyUniqueId);
  }
  if (filters.userUniqueId) {
    clauses.push("cm.userUniqueId = ?");
    params.push(filters.userUniqueId);
  }
  // `membershipRole` is kept as a legacy alias for `companyRoleUniqueId`.
  const roleUniqueId = filters.companyRoleUniqueId || filters.membershipRole;
  if (roleUniqueId) {
    clauses.push("cm.companyRoleUniqueId = ?");
    params.push(roleUniqueId);
  }
  if (filters.companyRoleName) {
    clauses.push("LOWER(cr.companyRoleName) = LOWER(?)");
    params.push(filters.companyRoleName);
  }
  if (filters.membershipStatus !== undefined) {
    clauses.push("cm.membershipStatus = ?");
    params.push(filters.membershipStatus);
  }
  if (filters.search) {
    const search = String(filters.search).trim();
    if (search) {
      clauses.push(
        "(u.fullName LIKE ? OR u.phoneNumber LIKE ? OR u.email LIKE ?)",
      );
      const like = `%${search}%`;
      params.push(like, like, like);
    }
  }

  const where = `WHERE ${clauses.join(" AND ")}`;
  return paginatedQuery(
    `SELECT cm.*, 
            cr.companyRoleName, cr.companyRoleDescription,
            u.fullName, u.phoneNumber, u.email,
            ursc.statusId AS statusId,
            st.statusName AS statusName,
            st.statusDescription AS statusDescription
     FROM CompanyMembership cm
     JOIN CompanyRoles cr ON cm.companyRoleUniqueId = cr.companyRoleUniqueId
     JOIN Users u ON cm.userUniqueId = u.userUniqueId
     LEFT JOIN UserRole ur
            ON ur.userUniqueId = u.userUniqueId
           AND ur.roleId = ${usersRoles.driverRoleId}
           AND ur.userRoleDeletedAt IS NULL
     LEFT JOIN UserRoleStatusCurrent ursc ON ursc.userRoleId = ur.userRoleId
     LEFT JOIN Statuses st ON st.statusId = ursc.statusId
     ${where} 
     ORDER BY cm.membershipCreatedAt DESC`,
    `SELECT COUNT(*) AS total FROM CompanyMembership cm
     JOIN CompanyRoles cr ON cm.companyRoleUniqueId = cr.companyRoleUniqueId
     JOIN Users u ON cm.userUniqueId = u.userUniqueId
     ${where}`,
    params,
    page,
    limit,
    offset,
  );
};

exports.activateMember = async (membershipUniqueId, updatedBy, user = {}) => {
  const [existing] = await db().query(
    "SELECT membershipUniqueId, companyUniqueId, userUniqueId, companyRoleUniqueId, membershipStatus FROM CompanyMembership WHERE membershipUniqueId = ? AND membershipDeletedAt IS NULL",
    [membershipUniqueId],
  );
  if (existing.length === 0) {throw new AppError("Membership not found", AppError.NOT_FOUND);}
  await assertCompanyManageAccess(user, existing[0].companyUniqueId);

  if (
    existing[0].companyRoleUniqueId === companyRoles.driverUniqueId &&
    existing[0].membershipStatus !== "active"
  ) {
    await assertDriverHasNoOtherActiveCompanyAssociation(
      existing[0].userUniqueId,
      { allowedCompanyUniqueIds: [existing[0].companyUniqueId] },
    );
  }

  await insertHistoryRecord({
    sourceTable: "CompanyMembership",
    conditions: { membershipUniqueId },
    changeType: "UPDATE",
    changedByUserId: updatedBy,
  });

  await db().query(
    `UPDATE CompanyMembership
     SET membershipStatus = 'active', membershipEndDate = NULL, membershipUpdatedBy = ?, membershipUpdatedAt = ?
     WHERE membershipUniqueId = ?`,
    [updatedBy, currentDate(), membershipUniqueId],
  );
  return { message: "Member activated successfully", data: null };
};

exports.deactivateMember = async (membershipUniqueId, updatedBy, user = {}) => {
  const [existing] = await db().query(
    "SELECT membershipUniqueId, companyUniqueId FROM CompanyMembership WHERE membershipUniqueId = ? AND membershipDeletedAt IS NULL",
    [membershipUniqueId],
  );
  if (existing.length === 0) {throw new AppError("Membership not found", AppError.NOT_FOUND);}
  await assertCompanyManageAccess(user, existing[0].companyUniqueId);

  await insertHistoryRecord({
    sourceTable: "CompanyMembership",
    conditions: { membershipUniqueId },
    changeType: "UPDATE",
    changedByUserId: updatedBy,
  });

  await db().query(
    `UPDATE CompanyMembership
     SET membershipStatus = 'inactive', membershipEndDate = ?, membershipUpdatedBy = ?, membershipUpdatedAt = ?
     WHERE membershipUniqueId = ?`,
    [currentDate(), updatedBy, currentDate(), membershipUniqueId],
  );
  return { message: "Member deactivated successfully", data: null };
};

exports.deleteMember = async (membershipUniqueId, deletedBy, user = {}) => {
  const [existing] = await db().query(
    "SELECT membershipUniqueId, companyUniqueId FROM CompanyMembership WHERE membershipUniqueId = ? AND membershipDeletedAt IS NULL",
    [membershipUniqueId],
  );
  if (existing.length === 0) {throw new AppError("Membership not found", AppError.NOT_FOUND);}
  await assertCompanyManageAccess(user, existing[0].companyUniqueId);

  await insertHistoryRecord({
    sourceTable: "CompanyMembership",
    conditions: { membershipUniqueId },
    changeType: "DELETE",
    changedByUserId: deletedBy,
  });

  await db().query(
    `UPDATE CompanyMembership
     SET membershipDeletedAt = ?, membershipDeletedBy = ?
     WHERE membershipUniqueId = ?`,
    [currentDate(), deletedBy, membershipUniqueId],
  );
  return { message: "Member deleted successfully", data: null };
};

// Partial update of a membership's role and/or dates (D1).
//
// The console's "edit member" form submitted to `/api/company/members/:id`,
// which does not exist; the real mount is `/api/company/memberships` and it had
// no generic update. Role and dates are the only fields a membership edit may
// change — identity (companyUniqueId / userUniqueId) is fixed at creation, and
// active/deleted state has dedicated activate/deactivate/delete endpoints.
const UPDATABLE_COLUMNS = {
  companyRoleUniqueId: "companyRoleUniqueId",
  membershipStartDate: "membershipStartDate",
  membershipEndDate: "membershipEndDate",
};

exports.updateMember = async (membershipUniqueId, changes = {}, user = {}) => {
  const [existing] = await db().query(
    `SELECT membershipUniqueId, companyUniqueId, userUniqueId, companyRoleUniqueId,
            membershipStatus, membershipStartDate, membershipEndDate
     FROM CompanyMembership
     WHERE membershipUniqueId = ? AND membershipDeletedAt IS NULL`,
    [membershipUniqueId],
  );
  if (existing.length === 0) {
    throw new AppError("Membership not found", AppError.NOT_FOUND);
  }
  await assertCompanyManageAccess(user, existing[0].companyUniqueId);

  const nextCompanyRoleUniqueId =
    changes.companyRoleUniqueId || existing[0].companyRoleUniqueId;
  if (
    changes.companyRoleUniqueId &&
    changes.companyRoleUniqueId !== existing[0].companyRoleUniqueId
  ) {
    const [dup] = await db().query(
      `SELECT membershipUniqueId FROM CompanyMembership
       WHERE companyUniqueId = ? AND userUniqueId = ?
         AND companyRoleUniqueId = ? AND membershipUniqueId <> ?
         AND membershipDeletedAt IS NULL`,
      [
        existing[0].companyUniqueId,
        existing[0].userUniqueId,
        changes.companyRoleUniqueId,
        membershipUniqueId,
      ],
    );
    if (dup.length > 0) {
      throw new AppError("Member already has this role in the company", AppError.CONFLICT);
    }
  }
  if (
    nextCompanyRoleUniqueId === companyRoles.driverUniqueId &&
    existing[0].membershipStatus === "active" &&
    changes.companyRoleUniqueId &&
    changes.companyRoleUniqueId !== existing[0].companyRoleUniqueId
  ) {
    await assertDriverHasNoOtherActiveCompanyAssociation(
      existing[0].userUniqueId,
      { allowedCompanyUniqueIds: [existing[0].companyUniqueId] },
    );
  }

  const setParts = [];
  const values = [];
  for (const [field, column] of Object.entries(UPDATABLE_COLUMNS)) {
    if (changes[field] !== undefined) {
      setParts.push(`${column} = ?`);
      values.push(changes[field]);
    }
  }
  if (setParts.length === 0) {
    throw new AppError(
      "No updatable fields provided. Expected at least one of: companyRoleUniqueId, membershipStartDate, membershipEndDate.",
      AppError.BAD_REQUEST,
    );
  }

  await insertHistoryRecord({
    sourceTable: "CompanyMembership",
    conditions: { membershipUniqueId },
    changeType: "UPDATE",
    changedByUserId: user.userUniqueId,
  });

  setParts.push("membershipUpdatedBy = ?", "membershipUpdatedAt = ?");
  values.push(user.userUniqueId, currentDate(), membershipUniqueId);

  await db().query(
    `UPDATE CompanyMembership SET ${setParts.join(", ")} WHERE membershipUniqueId = ?`,
    values,
  );

  const [updated] = await db().query(
    `SELECT membershipUniqueId, companyUniqueId, userUniqueId, companyRoleUniqueId,
            membershipStatus, membershipStartDate, membershipEndDate, membershipUpdatedAt
     FROM CompanyMembership WHERE membershipUniqueId = ?`,
    [membershipUniqueId],
  );
  return { message: "Member updated successfully", data: updated?.[0] ?? null };
};
