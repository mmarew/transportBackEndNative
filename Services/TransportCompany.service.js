"use strict";

const { v4: uuidv4 } = require("uuid");
const { currentDate } = require("../Utils/CurrentDate");
const AppError = require("../Utils/AppError");
const {
  usersRoles,
  companyRoles,
  companyStatusList,
} = require("../Utils/ListOfSeedData");
const {
  db,
  paginate,
  resolveOwnerUserUniqueIds,
} = require("./CompanyHelper.service");
const { getData } = require("../CRUD/Read/ReadData");
const { addMember } = require("./CompanyMembership.service");
const { sendCompanyCreatedAlert } = require("../Utils/TelegramNotifier");
const {
  recordStatusChange,
  recordProfileChanges,
} = require("../Utils/CompanyProfileHistory");
const {
  initializeCompanyStatus,
  syncCompanyStatus,
  getCompanyStatus,
} = require("./CompanyStatus.service");
const {
  grantCompanyTrialAtApproval,
} = require("./CompanySubscription.service");

const COMPANY_NO_SUBSCRIPTION_STATUS_ID = companyStatusList.find(
  ({ statusName }) => statusName === "inactive_no_subscription",
).statusId;
const COMPANY_DOCUMENT_STATUS_IDS_TO_REFRESH = new Set(
  companyStatusList
    .filter(({ statusName }) =>
      [
        "inactive_required_documents_missing",
        "inactive_pending_approval",
      ].includes(statusName),
    )
    .map(({ statusId }) => statusId),
);

/**
 * Creates a new transport company and auto-assigns the creator as owner.
 *
 * @param {Object} data - Company data
 * @param {string} data.companyName - Legal name of the company
 * @param {string} [data.companyRegistrationNumber] - Business registration ID
 * @param {string} [data.companyPhone] - Contact phone
 * @param {string} [data.companyEmail] - Contact email
 * @param {string} [data.companyAddress] - Physical address
 * @param {string} data.createdByUserUniqueId - Unique ID of the creator
 * @param {Object} [data.user] - Authenticated user object for role check
 * @returns {Promise<Object>} Success message and new companyUniqueId
 * @throws {AppError} 409 if company name/phone/email already exists
 */
exports.createCompany = async (data) => {
  const {
    companyName,
    companyRegistrationNumber,
    companyPhone,
    companyEmail,
    companyAddress,
    createdByUserUniqueId,
  } = data;
  const user = data.user;
  const isSystemAdmin =
    user &&
    (user.roleId === usersRoles.adminRoleId ||
      user.roleId === usersRoles.supperAdminRoleId);

  // ── Resolve the intended company owner ─────────────────────────────────────
  // Non-system-admins create on their own behalf. An admin/superAdmin creates
  // on behalf of a company-admin user, which must be named explicitly.
  let ownerUserUniqueId = user?.userUniqueId;
  if (isSystemAdmin) {
    ownerUserUniqueId = data.companyOwnerUserUniqueId;
    if (!ownerUserUniqueId) {
      throw new AppError(
        "companyOwnerUserUniqueId is required when creating a company as an admin",
        AppError.BAD_REQUEST,
      );
    }
    const [[ownerRole]] = await db().query(
      `SELECT ur.userUniqueId
       FROM UserRole ur
       WHERE ur.userUniqueId = ? AND ur.roleId = ?
       LIMIT 1`,
      [ownerUserUniqueId, usersRoles.companyAdminRoleId],
    );
    if (!ownerRole) {
      throw new AppError(
        "The designated company owner must be an existing company admin user (roleId 7)",
        AppError.BAD_REQUEST,
      );
    }
  }

  // Duplicate check for critical fields
  const dupCheckFields = {
    companyName: "name",
    companyRegistrationNumber: "registration number",
    companyPhone: "phone number",
    companyEmail: "email address",
  };

  const checks = [];
  const checkParams = [];

  for (const field in dupCheckFields) {
    if (data[field]) {
      checks.push(`${field} = ?`);
      checkParams.push(data[field]);
    }
  }

  if (checks.length > 0) {
    const [existing] = await db().query(
      `SELECT companyName, companyRegistrationNumber, companyPhone, companyEmail 
       FROM TransportCompany 
       WHERE (${checks.join(" OR ")}) AND isDeleted = 0`,
      checkParams,
    );

    if (existing.length > 0) {
      for (const field in dupCheckFields) {
        if (data[field] && existing.some((e) => e[field] === data[field])) {
          throw new AppError(
            `A company with this ${dupCheckFields[field]} already exists`,
            AppError.CONFLICT,
          );
        }
      }
    }
  }

  const companyUniqueId = uuidv4();
  const values = [
    companyUniqueId,
    companyName,
    companyRegistrationNumber || null,
    companyPhone || null,
    companyEmail || null,
    companyAddress || null,
    createdByUserUniqueId,
    currentDate(),
  ];
  await db().query(
    `INSERT INTO TransportCompany
      (companyUniqueId, companyName, companyRegistrationNumber, companyPhone,
       companyEmail, companyAddress, approvalStatus,
       companyCreatedBy, companyCreatedAt)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    values,
  );
  await initializeCompanyStatus(companyUniqueId, createdByUserUniqueId);

  // ── Auto-link the owner as an owner-role member ─────────────────────────────
  // Applied for system admins too, so an admin-created company still has an
  // owner for approval (member requirement) and data-segregation visibility.
  const memberResult = await addMember({
    companyUniqueId,
    userUniqueId: ownerUserUniqueId,
    companyRoleUniqueId: companyRoles.ownerUniqueId,
    membershipStartDate: currentDate(),
    createdByUserUniqueId,
    skipApprovalCheck: true,
    // Provisioning runs inside the authenticated company-creation flow; there
    // is no membership yet to check, so the ownership link is system-created.
    systemInitiated: true,
  });

  // Best-effort Telegram alert so the owner can confirm a newly created
  // company immediately. Never blocks or fails the creation itself.
  if (user) {
    void sendCompanyCreatedAlert({
      companyName,
      companyRegistrationNumber,
      companyPhone,
      companyEmail,
      companyAddress,
      companyUniqueId,
      creatorName: user.fullName,
      creatorPhone: user.phoneNumber,
      creatorRoleId: user.roleId,
    });
  }

  return {
    message: "Company created successfully",
    data: {
      companyUniqueId,
      ownerUserUniqueId,
      membershipUniqueId: memberResult?.data?.membershipUniqueId ?? null,
    },
  };
};

/**
 * Retrieves a list of transport companies with data segregation for non-admins.
 * For admins/superAdmins, each company includes a `documentCompliance` summary
 * so the admin dashboard can show doc status without extra API calls.
 *
 * @param {Object} [filters={}] - Query filters (companyName, approvalStatus, etc.)
 * @param {Object} [user={}] - Authenticated user object for access control
 * @returns {Promise<Object>} Paginated list of companies
 */
exports.getCompanies = async (filters = {}, user = {}) => {
  const { page, limit, offset } = paginate(filters);
  const clauses = ["TransportCompany.isDeleted = 0"];
  const params = [];

  const isAdmin =
    user.roleId === usersRoles.adminRoleId ||
    user.roleId === usersRoles.supperAdminRoleId;

  // Company owners/admins also get the full compliance picture for their own companies.
  // They can only ever see their own companies (membership filter below), so this is safe.
  const isCompanyAdmin = user.roleId === usersRoles.companyAdminRoleId;
  const showCompliance = isAdmin || isCompanyAdmin;

  // Data Segregation:
  // - Admins/SuperAdmins: see all companies
  // - Drivers and queue org admins: see all APPROVED companies
  //   (drivers need them for vehicle registration; queue admins need company lookup)
  // - Company admins and dispatchers (logged in with those roles): only the
  //   companies they created or can administer. A driver-role membership does
  //   not count here — that link is used only for the driver login.
  // - Other non-admins (shippers, etc.): only see companies they belong to
  if (!isAdmin) {
    if (
      user.roleId === usersRoles.driverRoleId ||
      user.roleId === usersRoles.queueOrgAdminRoleId
    ) {
      clauses.push("TransportCompany.approvalStatus = 'approved'");
    } else if (
      user.roleId === usersRoles.companyAdminRoleId ||
      user.roleId === usersRoles.dispatcherRoleId
    ) {
      clauses.push(
        `(TransportCompany.companyCreatedBy = ?
          OR TransportCompany.companyUniqueId IN (
            SELECT companyUniqueId FROM CompanyMembership
            WHERE userUniqueId = ?
              AND membershipDeletedAt IS NULL
              AND membershipStatus = 'active'
              AND companyRoleUniqueId IN (?, ?, ?)
          ))`,
      );
      params.push(
        user.userUniqueId,
        user.userUniqueId,
        companyRoles.ownerUniqueId,
        companyRoles.managerUniqueId,
        companyRoles.dispatcherUniqueId,
      );
    } else {
      clauses.push(
        `TransportCompany.companyUniqueId IN (
          SELECT companyUniqueId FROM CompanyMembership
          WHERE userUniqueId = ? AND membershipDeletedAt IS NULL
        )`,
      );
      params.push(user.userUniqueId);
    }
  }

  if (filters.companyUniqueId) {
    clauses.push("TransportCompany.companyUniqueId = ?");
    params.push(filters.companyUniqueId);
  }
  if (filters.companyName) {
    clauses.push("TransportCompany.companyName LIKE ?");
    params.push(`%${filters.companyName}%`);
  }
  if (filters.approvalStatus) {
    clauses.push("TransportCompany.approvalStatus = ?");
    params.push(filters.approvalStatus);
  }
  if (filters.isDeleted !== undefined) {
    clauses[0] = `TransportCompany.isDeleted = ${filters.isDeleted ? 1 : 0}`;
  }

  const where = `WHERE ${clauses.join(" AND ")}`;
  const executor = db();

  // ── 1. Paginated list of companies ──────────────────────────────────────────
  const [companies] = await executor.query(
    `SELECT TransportCompany.*,
            csc.companyStatusUniqueId AS currentStatusUniqueId,
            csc.statusId AS currentStatusId,
            cs.statusName AS currentStatusName,
            csc.companyStatusDescription AS currentStatusDescription,
            csc.companyStatusCurrentVersion AS currentStatusVersion,
            csc.changedAt AS currentStatusChangedAt
     FROM TransportCompany
     LEFT JOIN CompanyStatusCurrent csc
       ON csc.companyUniqueId = TransportCompany.companyUniqueId
     LEFT JOIN CompanyStatuses cs ON cs.statusId = csc.statusId
     ${where}
     ORDER BY TransportCompany.companyCreatedAt DESC
     LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );
  for (const company of companies) {
    if (
      Number(company.isDeleted) === 0 &&
      !company.companyDeletedAt &&
      COMPANY_DOCUMENT_STATUS_IDS_TO_REFRESH.has(
        Number(company.currentStatusId),
      )
    ) {
      const statusActor = user.userUniqueId || company.companyCreatedBy;
      await syncCompanyStatus(company.companyUniqueId, statusActor);
      const currentStatus = await getCompanyStatus(company.companyUniqueId);
      company.currentStatusUniqueId = currentStatus?.companyStatusUniqueId;
      company.currentStatusId = currentStatus?.statusId;
      company.currentStatusName = currentStatus?.status;
      company.currentStatusDescription = currentStatus?.reason;
      company.currentStatusVersion = currentStatus?.version;
      company.currentStatusChangedAt = currentStatus?.changedAt;
    }

    if (
      Number(company.currentStatusId) === COMPANY_NO_SUBSCRIPTION_STATUS_ID &&
      company.currentStatusName === "inactive_no_subscription" &&
      company.approvalStatus === "approved" &&
      user.userUniqueId
    ) {
      await grantCompanyTrialAtApproval(
        company.companyUniqueId,
        user.userUniqueId,
      );
      await syncCompanyStatus(company.companyUniqueId, user.userUniqueId);
      const currentStatus = await getCompanyStatus(company.companyUniqueId);
      company.currentStatusUniqueId = currentStatus?.companyStatusUniqueId;
      company.currentStatusId = currentStatus?.statusId;
      company.currentStatusName = currentStatus?.status;
      company.currentStatusDescription = currentStatus?.reason;
      company.currentStatusVersion = currentStatus?.version;
      company.currentStatusChangedAt = currentStatus?.changedAt;
    }
  }
  const [[{ total }]] = await executor.query(
    `SELECT COUNT(*) AS total FROM TransportCompany ${where}`,
    params,
  );

  // ── 2. Batch document compliance — for admins AND company owners/admins
  // Returns EVERY required doc per company so they know exactly which to upload/chase.
  let complianceMap = {};
  if (showCompliance && companies.length > 0) {
    const companyIds = companies.map((c) => c.companyUniqueId);
    const placeholders = companyIds.map(() => "?").join(", ");

    // One query: every company × every required doc (mandatory + optional),
    // LEFT JOINed to actual uploads. Companies with zero uploads still appear.
    const [docRows] = await executor.query(
      `SELECT
         c.companyUniqueId,
         rdr.documentTypeId,
         rdr.isDocumentMandatory,
         rdr.isExpirationDateRequired,
         rdr.isFileNumberRequired,
         dt.documentTypeName,
         dt.documentTypeDescription,
         ad.attachedDocumentUniqueId,
         ad.attachedDocumentName,
         ad.attachedDocumentAcceptance,
         ad.attachedDocumentAcceptanceReason,
         ad.documentExpirationDate,
         ad.attachedDocumentFileNumber,
         ad.attachedDocumentCreatedAt,
         CASE
           WHEN ad.attachedDocumentId IS NULL          THEN 'NOT_ATTACHED'
           ELSE ad.attachedDocumentAcceptance
         END AS docStatus
       FROM TransportCompany c
       JOIN RoleDocumentRequirements rdr
         ON rdr.roleId = 8
         AND rdr.roleDocumentRequirementDeletedAt IS NULL
       JOIN DocumentTypes dt ON dt.documentTypeId = rdr.documentTypeId
       LEFT JOIN AttachedDocuments ad
         ON ad.documentTypeId = rdr.documentTypeId
         AND ad.ownerType = 'company'
         AND ad.ownerUniqueId = c.companyUniqueId
         AND ad.attachedDocumentAcceptance != 'DELETED'
       WHERE c.companyUniqueId IN (${placeholders})
       ORDER BY c.companyUniqueId, rdr.isDocumentMandatory DESC, dt.documentTypeId`,
      companyIds,
    );

    // Group rows per company in JS — zero extra queries
    for (const row of docRows) {
      if (!complianceMap[row.companyUniqueId]) {
        complianceMap[row.companyUniqueId] = {
          accepted: [],
          pending: [],
          rejected: [],
          notAttached: [],
          isCompliant: false,
        };
      }
      const entry = complianceMap[row.companyUniqueId];
      const doc = {
        documentTypeId: row.documentTypeId,
        documentTypeName: row.documentTypeName,
        documentTypeDescription: row.documentTypeDescription,
        isDocumentMandatory: Boolean(row.isDocumentMandatory),
        isExpirationDateRequired: Boolean(row.isExpirationDateRequired),
        isFileNumberRequired: Boolean(row.isFileNumberRequired),
        attachedDocumentUniqueId: row.attachedDocumentUniqueId ?? null,
        attachedDocumentName: row.attachedDocumentName ?? null,
        attachedDocumentAcceptance: row.attachedDocumentAcceptance ?? null,
        acceptanceReason: row.attachedDocumentAcceptanceReason ?? null,
        documentExpirationDate: row.documentExpirationDate ?? null,
        fileNumber: row.attachedDocumentFileNumber ?? null,
        uploadedAt: row.attachedDocumentCreatedAt ?? null,
      };

      if (row.docStatus === "ACCEPTED") {
        entry.accepted.push(doc);
      } else if (row.docStatus === "PENDING") {
        entry.pending.push(doc);
      } else if (row.docStatus === "REJECTED") {
        entry.rejected.push(doc);
      } else {
        entry.notAttached.push(doc);
      }
    }

    // isCompliant = all mandatory docs are in ACCEPTED list
    for (const id of companyIds) {
      if (!complianceMap[id]) {
        continue;
      }
      const e = complianceMap[id];
      const mandatoryNotDone = [
        ...e.pending,
        ...e.rejected,
        ...e.notAttached,
      ].filter((d) => d.isDocumentMandatory);
      e.isCompliant = mandatoryNotDone.length === 0 && e.accepted.length > 0;
      // handy counts
      e.counts = {
        accepted: e.accepted.length,
        pending: e.pending.length,
        rejected: e.rejected.length,
        notAttached: e.notAttached.length,
      };
    }
  }

  // ── 3. Resolve each company's owner via its owner-role membership ─────────
  const ownerMap = await resolveOwnerUserUniqueIds(
    companies.map((c) => c.companyUniqueId),
  );
  const ownerIds = [...new Set(Object.values(ownerMap).filter(Boolean))];
  let ownerProfiles = {};
  if (ownerIds.length > 0) {
    const placeholders = ownerIds.map(() => "?").join(", ");
    const [ownerRows] = await executor.query(
      `SELECT userUniqueId, fullName, email, phoneNumber
       FROM Users WHERE userUniqueId IN (${placeholders})`,
      ownerIds,
    );
    ownerProfiles = Object.fromEntries(
      ownerRows.map((r) => [r.userUniqueId, r]),
    );
  }

  // ── 4. Merge compliance + owner profile into each company row ─────────────
  const data = companies.map((c) => {
    const ownerUserUniqueId = ownerMap[c.companyUniqueId] ?? c.companyCreatedBy;
    const owner = ownerProfiles[ownerUserUniqueId];
    const {
      currentStatusUniqueId,
      currentStatusId,
      currentStatusName,
      currentStatusDescription,
      currentStatusVersion,
      currentStatusChangedAt,
      ...company
    } = c;
    const ownerProfile = owner
      ? {
          userUniqueId: ownerUserUniqueId,
          fullName: owner.fullName,
          email: owner.email,
          phoneNumber: owner.phoneNumber,
        }
      : null;
    return {
      ...company,
      companyStatusCurrent: currentStatusUniqueId
        ? {
            companyStatusUniqueId: currentStatusUniqueId,
            statusId: currentStatusId,
            statusName: currentStatusName,
            description: currentStatusDescription,
            currentVersion: currentStatusVersion,
            changedAt: currentStatusChangedAt,
          }
        : null,
      documentCompliance: complianceMap[c.companyUniqueId] ?? null,
      ownerProfile,
    };
  });

  return {
    message: "Companies fetched successfully",
    data,
    pagination: {
      currentPage: page,
      limit,
      totalItems: total,
      totalPages: Math.ceil(total / limit) || 1,
    },
  };
};

/**
 * Asserts the caller may modify the given company's profile.
 *
 * Platform Admin (3) / SuperAdmin (6) may edit any company. Everyone else must
 * be an active member of that specific company, and hold a company role that
 * can edit company-level data (owner / manager / dispatcher) — mirroring the
 * rule AuthorizeDocumentAccess uses for company-owned documents.
 *
 * @param {string} companyUniqueId
 * @param {Object} [user] - Authenticated user object ({ userUniqueId, roleId })
 * @throws {AppError} 401 when no user, 403 when not permitted
 * @returns {Promise<void>}
 */
const assertCompanyEditableBy = async (companyUniqueId, user) => {
  if (!user?.userUniqueId) {
    throw new AppError("Authentication required", AppError.UNAUTHORIZED);
  }

  const isPlatformAdmin =
    user.roleId === usersRoles.adminRoleId ||
    user.roleId === usersRoles.supperAdminRoleId;

  if (isPlatformAdmin) return;

  const [membershipRows] = await db().query(
    `SELECT companyRoleUniqueId
     FROM CompanyMembership
     WHERE userUniqueId = ?
       AND companyUniqueId = ?
       AND membershipStatus = 'active'
       AND membershipDeletedAt IS NULL
     LIMIT 1`,
    [user.userUniqueId, companyUniqueId],
  );

  if (!membershipRows.length) {
    throw new AppError(
      "Forbidden: you are not an active member of this company.",
      AppError.FORBIDDEN,
    );
  }

  const editableCompanyRoles = new Set([
    companyRoles.ownerUniqueId,
    companyRoles.managerUniqueId,
    companyRoles.dispatcherUniqueId,
  ]);

  if (!editableCompanyRoles.has(membershipRows[0].companyRoleUniqueId)) {
    throw new AppError(
      "Forbidden: your company role does not permit editing company details.",
      AppError.FORBIDDEN,
    );
  }
};

/**
 * Updates an existing transport company's profile.
 * NOTE: Company Logo is now managed via the Documents system (Profile Photo ID 4).
 *
 * @param {string} companyUniqueId - ID of the company to update
 * @param {Object} data - Fields to update
 * @param {string} updatedBy - ID of the user performing the update
 * @returns {Promise<Object>} Success message
 * @throws {AppError} 404 if not found, 409 on duplicate fields
 */
exports.updateCompany = async (companyUniqueId, data, updatedBy, user) => {
  // The route guard only proves the caller holds the CompanyAdmin *role*. Without
  // this membership check, any company admin could rewrite any other company's
  // profile by guessing its id.
  await assertCompanyEditableBy(companyUniqueId, user);

  const allowed = [
    "companyName",
    "companyRegistrationNumber",
    "companyPhone",
    "companyEmail",
    "companyAddress",
  ];
  // Duplicate check for critical fields
  const dupCheckFields = {
    companyName: "name",
    companyRegistrationNumber: "registration number",
    companyPhone: "phone number",
    companyEmail: "email address",
  };

  const checks = [];
  const checkParams = [];

  for (const field in dupCheckFields) {
    if (data[field]) {
      checks.push(`${field} = ?`);
      checkParams.push(data[field]);
    }
  }

  if (checks.length > 0) {
    const [existing] = await db().query(
      `SELECT companyName, companyRegistrationNumber, companyPhone, companyEmail 
       FROM TransportCompany 
       WHERE (${checks.join(" OR ")}) AND companyUniqueId != ? AND isDeleted = 0`,
      [...checkParams, companyUniqueId],
    );

    if (existing.length > 0) {
      for (const field in dupCheckFields) {
        if (data[field] && existing.some((e) => e[field] === data[field])) {
          throw new AppError(
            `A company with this ${dupCheckFields[field]} already exists`,
            AppError.CONFLICT,
          );
        }
      }
    }
  }

  const setParts = [];
  const vals = [];

  for (const k of allowed) {
    if (data[k] !== undefined) {
      setParts.push(`${k} = ?`);
      vals.push(data[k]);
    }
  }
  if (setParts.length === 0) {
    throw new AppError("No fields to update", AppError.BAD_REQUEST);
  }

  // Fetch current values BEFORE the update so we can diff them for history
  const [[currentRow]] = await db().query(
    `SELECT companyName, companyRegistrationNumber, companyPhone, companyEmail, companyAddress
     FROM TransportCompany WHERE companyUniqueId = ? AND isDeleted = 0 LIMIT 1`,
    [companyUniqueId],
  );
  if (!currentRow) {
    throw new AppError("Company not found", AppError.NOT_FOUND);
  }

  setParts.push("companyUpdatedBy = ?", "companyUpdatedAt = ?");
  vals.push(updatedBy, currentDate(), companyUniqueId);

  const [res] = await db().query(
    `UPDATE TransportCompany SET ${setParts.join(", ")} WHERE companyUniqueId = ? AND isDeleted = 0`,
    vals,
  );
  if (res.affectedRows === 0) {
    throw new AppError("Company not found", AppError.NOT_FOUND);
  }

  // Write one history row per field that actually changed
  await recordProfileChanges({
    companyUniqueId,
    oldData: currentRow,
    newData: data,
    changedBy: updatedBy,
  });

  // Return the persisted row. The frontend merges this response into its company
  // cache and renders "Member since" from it, so returning `data: null` forced
  // the client to trust its own optimistic copy and silently dropped any
  // server-side normalization.
  const [[updatedRow]] = await db().query(
    // `documentCompliance` is a derived summary assembled in getCompanies(), not a
    // column — selecting it here fails with ER_BAD_FIELD_ERROR.
    `SELECT companyUniqueId, companyName, companyRegistrationNumber, companyPhone,
            companyEmail, companyAddress, approvalStatus, companyCreatedAt
     FROM TransportCompany WHERE companyUniqueId = ? AND isDeleted = 0 LIMIT 1`,
    [companyUniqueId],
  );

  return { message: "Company updated successfully", data: updatedRow ?? null };
};

exports.approveCompany = async (
  companyUniqueId,
  approvalStatus,
  approvalReason,
  approvedBy,
) => {
  // ── Guard 1: Company must exist ───────────────────────────────────────────
  const [companyRow] = await getData({
    tableName: "TransportCompany",
    conditions: { companyUniqueId, isDeleted: 0 },
  });
  if (!companyRow) throw new AppError("Company not found", AppError.NOT_FOUND);
  const company = companyRow;

  // ── Guard 2: Valid status transitions ─────────────────────────────────────
  // pending   → approved | rejected
  // approved  → suspended | rejected
  // suspended → approved | rejected
  // rejected  → pending (re-submission flow only)
  const current = company.approvalStatus;

  // if (!validTransitions[current]?.includes(approvalStatus)) {
  //   throw new AppError(
  //     `Cannot change approval status from '${current}' to '${approvalStatus}'`,
  //     422,
  //   );
  // }

  // ── Guard 3: Rejection must include a reason ──────────────────────────────
  if (approvalStatus === "rejected" && !approvalReason?.trim()) {
    throw new AppError(
      "A reason is required when rejecting a company",
      AppError.UNPROCESSABLE_ENTITY,
    );
  }

  // ── Guard 4: Document compliance — only when approving ───────────────────
  // All mandatory company documents (roleId=8) must be ACCEPTED before approval.
  if (approvalStatus === "approved") {
    // Also look for documents under the company owner's userUniqueId as a fallback.
    // Documents uploaded before the auto-company-detection fix may be stored
    // with ownerType='user' instead of ownerType='company'.
    const [[ownerRow]] = await db().query(
      `SELECT userUniqueId FROM CompanyMembership
       WHERE companyUniqueId = ? AND membershipStatus = 'active' AND membershipDeletedAt IS NULL
       ORDER BY membershipStartDate ASC LIMIT 1`,
      [companyUniqueId],
    );
    const ownerUserUniqueId = ownerRow?.userUniqueId ?? null;

    const [docRows] = await db().query(
      `SELECT
         rdr.documentTypeId,
         rdr.isDocumentMandatory,
         dt.documentTypeName,
         ad.attachedDocumentAcceptance
       FROM RoleDocumentRequirements rdr
       JOIN DocumentTypes dt ON dt.documentTypeId = rdr.documentTypeId
       LEFT JOIN AttachedDocuments ad
         ON ad.documentTypeId = rdr.documentTypeId
         AND (
               (ad.ownerType = 'company' AND ad.ownerUniqueId = ?)
            OR (ad.ownerType = 'user'    AND ad.ownerUniqueId = ?)
         )
         AND ad.attachedDocumentAcceptance != 'DELETED'
       WHERE rdr.roleId = 8
         AND rdr.roleDocumentRequirementDeletedAt IS NULL`,
      [companyUniqueId, ownerUserUniqueId ?? ""],
    );

    const missingMandatory = docRows.filter(
      (d) =>
        Number(d.isDocumentMandatory) === 1 &&
        d.attachedDocumentAcceptance !== "ACCEPTED",
    );

    if (missingMandatory.length > 0) {
      const names = missingMandatory
        .map(
          (d) =>
            `"${d.documentTypeName}" (${d.attachedDocumentAcceptance ?? "NOT_ATTACHED"})`,
        )
        .join(", ");
      throw new AppError(
        `Cannot approve: the following mandatory documents are not yet accepted — ${names}`,
        AppError.UNPROCESSABLE_ENTITY,
      );
    }

    // ── Guard 5: Company must have at least one active member ───────────────
    const [[{ memberCount }]] = await db().query(
      `SELECT COUNT(*) AS memberCount
       FROM CompanyMembership
       WHERE companyUniqueId = ? AND membershipDeletedAt IS NULL`,
      [companyUniqueId],
    );
    if (Number(memberCount) === 0) {
      throw new AppError(
        "Cannot approve a company with no members. At least one member (owner/admin) must be registered.",
        AppError.UNPROCESSABLE_ENTITY,
      );
    }
  }

  // ── All guards passed — execute status change ─────────────────────────────
  const [res] = await db().query(
    `UPDATE TransportCompany
     SET approvalStatus = ?, approvalReason = ?, approvedBy = ?, approvedAt = ?,
         companyUpdatedBy = ?, companyUpdatedAt = ?
     WHERE companyUniqueId = ? AND isDeleted = 0`,
    [
      approvalStatus,
      approvalReason || null,
      approvedBy,
      currentDate(),
      approvedBy,
      currentDate(),
      companyUniqueId,
    ],
  );
  if (res.affectedRows === 0) {
    throw new AppError("Company not found", AppError.NOT_FOUND);
  }

  // Record status transition in the append-only audit log
  await recordStatusChange({
    companyUniqueId,
    fromStatus: current,
    toStatus: approvalStatus,
    changedBy: approvedBy,
    source: "document_approval",
    reason: approvalReason || null,
  });
  if (approvalStatus === "approved") {
    await grantCompanyTrialAtApproval(companyUniqueId, approvedBy);
  }
  await syncCompanyStatus(companyUniqueId, approvedBy);

  return { message: `Company ${approvalStatus}`, data: null };
};

exports.deleteCompany = async (companyUniqueId, deletedBy) => {
  const [res] = await db().query(
    `UPDATE TransportCompany
     SET isDeleted = 1, companyDeletedAt = ?, companyDeletedBy = ?
     WHERE companyUniqueId = ? AND isDeleted = 0`,
    [currentDate(), deletedBy, companyUniqueId],
  );
  if (res.affectedRows === 0) {
    throw new AppError(
      "Company not found or already deleted",
      AppError.NOT_FOUND,
    );
  }
  return { message: "Company deleted successfully", data: null };
};
