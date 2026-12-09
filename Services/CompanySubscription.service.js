"use strict";

const { pool } = require("../Middleware/Database.config");
const { v4: uuidv4 } = require("uuid");
const { currentDate } = require("../Utils/CurrentDate");
const AppError = require("../Utils/AppError");
const logger = require("../Utils/logger");
const { transactionStorage } = require("../Utils/TransactionContext");
const { executeInTransaction } = require("../Utils/DatabaseTransaction");
const { usersRoles } = require("../Utils/ListOfSeedData");
const {
  getUnassignedFreePlans,
} = require("./UserSubscription/read.service");

// Free gifts can be switched off (e.g. to test a company that has to pay
// before it can operate). Enabled unless explicitly disabled.
const isFreeGiftsEnabled = () => {
  const raw = process.env.FREE_GIFTS_ENABLED;
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return true;
  }
  return !["false", "0", "no", "off"].includes(
    String(raw).trim().toLowerCase(),
  );
};

/**
 * Grant a free trial to a company at approval time.
 * Skips silently if the company already has an active subscription.
 *
 * @param {string} companyUniqueId - The company's unique ID
 * @param {string} approvedByUserId - The admin/user who approved the company
 * @returns {Promise<Object>} { granted, subscription } or error
 */
async function grantCompanyTrialAtApproval(companyUniqueId, approvedByUserId) {
  if (!approvedByUserId) {
    throw new AppError("Approving user is required to grant a company trial", AppError.BAD_REQUEST);
  }

  if (!isFreeGiftsEnabled()) {
    logger.info("Free gifts disabled — skipping company trial grant", {
      companyUniqueId,
    });
    return {
      granted: false,
      subscription: null,
      reason: "freeGiftsDisabled",
    };
  }

  return executeInTransaction(async (conn) => {
    const [[company]] = await conn.query(
      `SELECT approvalStatus
       FROM TransportCompany
       WHERE companyUniqueId = ? AND isDeleted = FALSE
       FOR UPDATE`,
      [companyUniqueId],
    );
    if (!company) {
      throw new AppError("Company not found", AppError.NOT_FOUND);
    }
    if (company.approvalStatus !== "approved") {
      return {
        granted: false,
        subscription: null,
        reason: "companyNotApproved",
      };
    }

    const [[activeSub]] = await conn.query(
      `SELECT userSubscriptionUniqueId
       FROM UserSubscription
       WHERE ownerType = 'COMPANY' AND userUniqueId = ?
         AND userSubscriptionDeletedAt IS NULL
         AND CURDATE() BETWEEN DATE(startDate) AND DATE(endDate)
       LIMIT 1`,
      [companyUniqueId],
    );
    if (activeSub) {
      return {
        granted: false,
        subscription: null,
        reason: "alreadyHasActiveSubscription",
      };
    }

    const unassignedFreePlans = await getUnassignedFreePlans(
      {
        ownerType: "COMPANY",
        userUniqueId: companyUniqueId,
        limit: 1,
      },
      conn,
    );
    const plan = unassignedFreePlans?.data?.[0];
    if (!plan) {
      logger.warn("No free COMPANY/BOTH plan available for trial grant", {
        companyUniqueId,
      });
      return {
        granted: false,
        subscription: null,
        reason: "noFreePlanAvailable",
      };
    }

    if (!plan.durationInDays || Number(plan.durationInDays) <= 0) {
      throw new AppError(
        "Free company plan has no valid duration",
        AppError.INTERNAL_SERVER_ERROR,
      );
    }

    const userSubscriptionUniqueId = uuidv4();
    const today = currentDate();
    const startDate = today;
    const endDate = new Date(today);
    endDate.setDate(endDate.getDate() + Number(plan.durationInDays));

    await conn.query(
      `INSERT INTO UserSubscription
        (userSubscriptionUniqueId, userUniqueId, ownerType,
         subscriptionPlanPricingUniqueId, startDate, endDate,
         userSubscriptionCreatedBy, userSubscriptionCreatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        userSubscriptionUniqueId,
        companyUniqueId,
        "COMPANY",
        plan.subscriptionPlanPricingUniqueId,
        startDate,
        endDate,
        approvedByUserId,
        currentDate(),
      ],
    );

    return {
      granted: true,
      subscription: { userSubscriptionUniqueId },
      subscriptionUniqueId: userSubscriptionUniqueId,
    };
  });
}

/**
 * Resolve the company's access status for UI / auth gates.
 * Precedence mirrors the driver model:
 *   1. pending_approval → approvalStatus != 'approved' after document checks
 *   2. banned         → active CompanyBan
 *   3. active         → active UserSubscription(ownerType='COMPANY')
 *   4. active_balance → netBalance > 0  (balance alone permits operations)
 *   5. grace_period   → free subscription expired ≤ 2 days ago
 *   6. grace_period_expired → free subscription expired > 2 days ago
 *   7. no_subscription → nothing active
 *
 * @param {string} companyUniqueId - The company's unique ID
 * @param {Object} actor - Optional { userUniqueId, roleId } for admin checks
 * @returns {Promise<Object>} Status object
 */
async function resolveCompanyAccessStatus(companyUniqueId) {
  const connection = transactionStorage.getStore() || pool;

  // ── 1. Not approved ──
  const [[company]] = await connection.query(
    `SELECT approvalStatus FROM TransportCompany
       WHERE companyUniqueId = ? AND isDeleted = FALSE AND companyDeletedAt IS NULL`,
    [companyUniqueId],
  );
  if (!company) {
    return {
      status: "pending_approval",
      canOperate: false,
      canManageAccount: false,
      reason: "Company not approved",
      subscription: null,
      gracePeriod: null,
      balance: null,
    };
  }
  if (company.approvalStatus === "suspended") {
    return {
      status: "banned",
      canOperate: false,
      canManageAccount: false,
      reason: "Company suspended by admin",
      subscription: null,
      gracePeriod: null,
      balance: null,
    };
  }
  // ── 2. Banned ──
  const [[activeBan]] = await connection.query(
    `SELECT companyBanId FROM CompanyBan
       WHERE companyUniqueId = ? AND isActive = TRUE AND banExpiresAt > NOW()
     LIMIT 1`,
    [companyUniqueId],
  );
  if (activeBan) {
    return {
      status: "banned",
      canOperate: false,
      canManageAccount: false,
      reason: "Company under active ban",
      subscription: null,
      gracePeriod: null,
      balance: null,
    };
  }

  // ── 3. Required company documents ──
  const [documentRows] = await connection.query(
    `SELECT rdr.documentTypeId, rdr.isExpirationDateRequired,
            dt.documentTypeName, ad.attachedDocumentId,
            ad.attachedDocumentAcceptance, ad.documentExpirationDate,
            (ad.documentExpirationDate < CURRENT_DATE()) AS isExpired
     FROM RoleDocumentRequirements rdr
     JOIN DocumentTypes dt ON dt.documentTypeId = rdr.documentTypeId
     LEFT JOIN AttachedDocuments ad
       ON ad.documentTypeId = rdr.documentTypeId
       AND ad.attachedDocumentAcceptance != 'DELETED'
       AND (
         (ad.ownerType = 'company' AND ad.ownerUniqueId = ?)
         OR (
           ad.ownerType = 'user'
           AND ad.ownerUniqueId = (
             SELECT cm.userUniqueId
             FROM CompanyMembership cm
             WHERE cm.companyUniqueId = ?
               AND cm.membershipStatus = 'active'
               AND cm.membershipDeletedAt IS NULL
             ORDER BY cm.membershipStartDate ASC
             LIMIT 1
           )
         )
       )
     WHERE rdr.roleId = ?
       AND rdr.isDocumentMandatory = TRUE
       AND rdr.roleDocumentRequirementDeletedAt IS NULL
     ORDER BY rdr.documentTypeId, ad.attachedDocumentId DESC`,
    [companyUniqueId, companyUniqueId, usersRoles.companyRoleId],
  );
  const latestDocuments = new Map();
  for (const row of documentRows) {
    if (!latestDocuments.has(Number(row.documentTypeId))) {
      latestDocuments.set(Number(row.documentTypeId), row);
    }
  }

  const rejectedDocuments = [];
  const expiredDocuments = [];
  const missingDocuments = [];
  const pendingDocuments = [];
  for (const row of latestDocuments.values()) {
    if (!row.attachedDocumentId) {
      missingDocuments.push(row.documentTypeName);
    } else if (row.attachedDocumentAcceptance === "REJECTED") {
      rejectedDocuments.push(row.documentTypeName);
    } else if (row.attachedDocumentAcceptance === "PENDING") {
      pendingDocuments.push(row.documentTypeName);
    } else if (row.attachedDocumentAcceptance !== "ACCEPTED") {
      missingDocuments.push(row.documentTypeName);
    } else if (
      Number(row.isExpirationDateRequired) === 1 &&
      (row.isExpired === true || Number(row.isExpired) === 1)
    ) {
      expiredDocuments.push(row.documentTypeName);
    }
  }
  const documentIssue = rejectedDocuments.length
    ? {
        status: "documents_rejected",
        reason: `Required company documents were rejected: ${rejectedDocuments.join(", ")}`,
      }
    : expiredDocuments.length
      ? {
          status: "documents_expired",
          reason: `Required company documents have expired: ${expiredDocuments.join(", ")}`,
        }
      : missingDocuments.length
        ? {
            status: "documents_missing",
            reason: `Required company documents are missing: ${missingDocuments.join(", ")}`,
          }
        : pendingDocuments.length
          ? {
              status: "documents_pending",
              reason: `Required company documents are awaiting admin review: ${pendingDocuments.join(", ")}`,
            }
          : null;
  if (documentIssue) {
    return {
      ...documentIssue,
      canOperate: false,
      canManageAccount: true,
      subscription: null,
      gracePeriod: null,
      balance: null,
    };
  }

  if (company.approvalStatus !== "approved") {
    return {
      status: "pending_approval",
      canOperate: false,
      canManageAccount: false,
      reason: "Company not approved",
      subscription: null,
      gracePeriod: null,
      balance: null,
    };
  }

  // The wallet balance is independent of the access status: a company with an
  // active (e.g. free trial) plan can still hold funds for its next purchase.
  // Always report it so the UI does not mistake "no balance field" for "empty
  // wallet" and disable the subscribe button.
  const [[balanceRow]] = await connection.query(
    `SELECT netBalance FROM UserBalance
       WHERE ownerType = 'COMPANY' AND userUniqueId = ?
       ORDER BY userBalanceId DESC LIMIT 1`,
    [companyUniqueId],
  );
  const netBalance = Number(balanceRow?.netBalance || 0);

  // ── 4. Active subscription ──
  const [[activeSub]] = await connection.query(
    `SELECT us.*, sp.isFree, sp.audience, spp.price
     FROM UserSubscription us
     JOIN SubscriptionPlanPricing spp ON us.subscriptionPlanPricingUniqueId = spp.subscriptionPlanPricingUniqueId
     JOIN SubscriptionPlan sp ON spp.subscriptionPlanUniqueId = sp.subscriptionPlanUniqueId
     WHERE us.ownerType = 'COMPANY'
       AND us.userUniqueId = ?
       AND us.userSubscriptionDeletedAt IS NULL
       AND CURDATE() BETWEEN DATE(us.startDate) AND DATE(us.endDate)
     LIMIT 1`,
    [companyUniqueId],
  );
  if (activeSub) {
    const isFree = activeSub?.isFree === 1 || activeSub?.isFree === true;
    return {
      status: "active",
      canOperate: true,
      canManageAccount: true,
      reason: "Active subscription",
      subscription: {
        uniqueId: activeSub.userSubscriptionUniqueId,
        type: isFree ? "free" : "paid",
        audience: activeSub?.audience || "DRIVER",
        price: Number(activeSub?.price || 0),
        startDate: String(activeSub?.startDate || ""),
        endDate: String(activeSub?.endDate || ""),
        daysRemaining:
          activeSub?.endDate
            ? Math.max(
                0,
                Math.floor(
                  (new Date(activeSub.endDate) - new Date()) / 86400000
                ),
              )
            : 0,
      },
      gracePeriod: null,
      balance: netBalance,
    };
  }

  // ── 5. Active balance (≥ 1 ETB) ──
  if (netBalance > 0) {
    return {
      status: "active_balance",
      // A positive wallet is only used to buy a plan; it must not unlock
      // operational actions (bid / assign). Only an active subscription does.
      canOperate: false,
      canManageAccount: true,
      reason: "Positive balance — purchase a subscription to operate",
      subscription: null,
      gracePeriod: null,
      balance: netBalance,
    };
  }

  // ── 6. Grace period (free trial expired ≤ 2 days ago) ──
  const [[expiredSub]] = await connection.query(
    `SELECT us.*, sp.isFree, sp.audience, spp.price, DATE(us.endDate) AS endDateOnly
     FROM UserSubscription us
     JOIN SubscriptionPlanPricing spp ON us.subscriptionPlanPricingUniqueId = spp.subscriptionPlanPricingUniqueId
     JOIN SubscriptionPlan sp ON spp.subscriptionPlanUniqueId = sp.subscriptionPlanUniqueId
     WHERE us.ownerType = 'COMPANY'
       AND us.userUniqueId = ?
       AND us.userSubscriptionDeletedAt IS NULL
       AND DATE(us.endDate) >= CURDATE() - INTERVAL 2 DAY
     LIMIT 1`,
    [companyUniqueId],
  );
  if (expiredSub) {
    const daysRemaining =
      expiredSub?.endDateOnly
        ? Math.max(
            0,
            Math.floor(
              (new Date(expiredSub.endDateOnly) - new Date()) / 86400000
            ),
          ) + 1
        : 0;
    return {
      status: "grace_period",
      canOperate: false, // operational actions blocked; finance still works
      canManageAccount: true,
      reason: "Free trial grace period",
      subscription: {
        uniqueId: expiredSub.userSubscriptionUniqueId,
        type: expiredSub?.isFree === true ? "free" : "paid",
        audience: expiredSub?.audience || "DRIVER",
        price: Number(expiredSub?.price || 0),
        daysRemaining,
      },
      gracePeriod: {
        isActive: true,
        daysRemaining,
        expiresAt: new Date(
          new Date(expiredSub.endDateOnly).getTime() + 2 * 86400000
        ).toISOString(),
        totalGraceDays: 2,
      },
      balance: null,
    };
  }

  // ── 7. Grace period expired ──
  const [[reallyExpiredSub]] = await connection.query(
    `SELECT us.*, sp.isFree, sp.audience, spp.price, DATE(us.endDate) AS endDateOnly
     FROM UserSubscription us
     JOIN SubscriptionPlanPricing spp ON us.subscriptionPlanPricingUniqueId = spp.subscriptionPlanPricingUniqueId
     JOIN SubscriptionPlan sp ON spp.subscriptionPlanUniqueId = sp.subscriptionPlanUniqueId
     WHERE us.ownerType = 'COMPANY'
       AND us.userUniqueId = ?
       AND us.userSubscriptionDeletedAt IS NULL
       AND DATE(us.endDate) < CURDATE() - INTERVAL 2 DAY
     LIMIT 1`,
    [companyUniqueId],
  );
  if (reallyExpiredSub) {
    return {
      status: "grace_period_expired",
      canOperate: false,
      canManageAccount: false,
      reason: "Free trial expired",
      subscription: {
        uniqueId: reallyExpiredSub.userSubscriptionUniqueId,
        type: reallyExpiredSub?.isFree === true ? "free" : "paid",
        audience: reallyExpiredSub?.audience || "DRIVER",
        price: Number(reallyExpiredSub?.price || 0),
        daysRemaining: 0,
      },
      gracePeriod: null,
      balance: null,
    };
  }

  // ── 8. No subscription at all ──
  return {
    status: "no_subscription",
    canOperate: false,
    canManageAccount: false,
    reason: "No active subscription or balance",
    subscription: null,
    gracePeriod: null,
    balance: null,
  };
}

/**
 * Check whether the actor (member or admin) may operate on this company.
 * Throws AppError 403 with a safe message if not allowed.
 *
 * @param {string} companyUniqueId - The company's unique ID
 * @param {Object} user - The requesting user (from req.user)
 * @returns {Promise<void>} Throws if not allowed
 */
async function assertCompanyCanOperate(companyUniqueId) {
  const status = await resolveCompanyAccessStatus(companyUniqueId);

  if (status.status === "pending_approval") {
    throw new AppError(
      "Company registration not yet approved",
      AppError.FORBIDDEN,
    );
  }
  if (status.status === "banned") {
    throw new AppError(
      "Company is currently suspended",
      AppError.FORBIDDEN,
    );
  }
  if (status.status === "documents_missing") {
    throw new AppError(
      "Required company documents are missing or pending",
      AppError.FORBIDDEN,
    );
  }
  if (status.status === "documents_pending") {
    throw new AppError(
      "Required company documents are awaiting admin review",
      AppError.FORBIDDEN,
    );
  }
  if (status.status === "documents_rejected") {
    throw new AppError(
      "Required company documents have been rejected",
      AppError.FORBIDDEN,
    );
  }
  if (status.status === "documents_expired") {
    throw new AppError(
      "Required company documents have expired",
      AppError.FORBIDDEN,
    );
  }
  if (status.status === "grace_period") {
    throw new AppError(
      "Free trial in grace period — operational actions blocked",
      AppError.FORBIDDEN,
    );
  }
  if (status.status === "grace_period_expired") {
    throw new AppError(
      "Free trial expired — please deposit and purchase a subscription",
      AppError.FORBIDDEN,
    );
  }
  if (status.status === "no_subscription") {
    throw new AppError(
      "No active subscription or balance — please deposit and purchase a subscription",
      AppError.FORBIDDEN,
    );
  }
  if (!status.canOperate) {
    throw new AppError(
      status.reason || "Company cannot perform operational actions",
      AppError.FORBIDDEN,
    );
  }
}

/**
 * Company finance access middleware: resolves the company from the row
 * and checks that the caller is an active member (owner / manager) or admin.
 * Injects `companyUniqueId` for downstream use.
 *
 * @param {Object} req - Express request
 * @param {Object} res - Express response
 * @param {Function} next - Express next middleware
 */
async function companyFinanceMiddleware(req, res, next) {
  const companyUniqueId = req.params.companyUniqueId || req.body?.companyUniqueId;
  if (!companyUniqueId) {
    return next(new AppError("Company ID is required", AppError.BAD_REQUEST));
  }

  const user = req?.user || {};

  // Platform admins bypass membership check
  if (user.roleId === 3 || user.roleId === 6) {
    req.companyUniqueId = companyUniqueId;
    return next();
  }

  // Must be an active CompanyMembership member with owner or manager role
  const [[membership]] = await pool.query(
    `SELECT membershipId FROM CompanyMembership
       WHERE userUniqueId = ? AND companyUniqueId = ?
         AND membershipStatus = 'active' AND membershipDeletedAt IS NULL
         AND companyRoleUniqueId IN (?, ?)
     LIMIT 1`,
    [
      user?.userUniqueId,
      companyUniqueId,
      8, // owner roleId
      10, // manager roleId
    ],
  );

  if (!membership) {
    throw new AppError(
      "Access Denied: you cannot make payments for this company",
      AppError.FORBIDDEN,
    );
  }

  req.companyUniqueId = companyUniqueId;
  next();
}

module.exports = {
  grantCompanyTrialAtApproval,
  resolveCompanyAccessStatus,
  assertCompanyCanOperate,
  companyFinanceMiddleware,
  isFreeGiftsEnabled,
};
