"use strict";

const { pool } = require("../../Middleware/Database.config");
const { v4: uuidv4 } = require("uuid");
const { currentDate } = require("../../Utils/CurrentDate");
const {
  prepareAndCreateNewBalance,
} = require("../UserBalance.service/UserBalance.post.service");
const { getPricingWithFilters } = require("../SubscriptionPlanPricing.service");
const AppError = require("../../Utils/AppError");
const logger = require("../../Utils/logger");
const { transactionStorage } = require("../../Utils/TransactionContext");
const { getUserSubscriptionsWithFilters } = require("./read.service");
const { getDaysBetweenDates, addDays } = require("./helpers.service");
const { executeInTransaction } = require("../../Utils/DatabaseTransaction");
const { insertHistoryRecord } = require("../History/History.service");
const {
  resolvePaymentOwner,
  assertOwnerExists,
} = require("../PaymentOwner.service");

const shiftPaidSubscriptionsForFreeGrant = async ({
  userUniqueId,
  ownerType,
  freeEndDate,
  durationInDays,
  updatedBy,
  executor,
}) => {
  const [paidSubscriptions] = await executor.query(
    `SELECT ds.userSubscriptionUniqueId, ds.startDate, ds.endDate
     FROM UserSubscription ds
     JOIN SubscriptionPlanPricing spp
       ON ds.subscriptionPlanPricingUniqueId = spp.subscriptionPlanPricingUniqueId
     JOIN SubscriptionPlan sp
       ON spp.subscriptionPlanUniqueId = sp.subscriptionPlanUniqueId
     WHERE ds.ownerType = ? AND ds.userUniqueId = ?
       AND sp.isFree = FALSE
       AND ds.userSubscriptionDeletedAt IS NULL
       AND DATE(ds.endDate) >= CURDATE()
     ORDER BY ds.startDate ASC, ds.userSubscriptionId ASC
     FOR UPDATE`,
    [ownerType, userUniqueId],
  );

  for (const subscription of paidSubscriptions) {
    await insertHistoryRecord({
      sourceTable: "UserSubscription",
      conditions: {
        userSubscriptionUniqueId: subscription.userSubscriptionUniqueId,
      },
      changeType: "UPDATE",
      changedByUserId: updatedBy,
    });

    await executor.query(
      `UPDATE UserSubscription
       SET endDate = GREATEST(
             DATE_ADD(endDate, INTERVAL ? DAY),
             CASE
               WHEN DATE(startDate) <= CURDATE()
                 THEN DATE_ADD(?, INTERVAL 1 DAY)
               ELSE DATE_ADD(endDate, INTERVAL ? DAY)
             END
           ),
           startDate = CASE
             WHEN DATE(startDate) <= CURDATE()
               THEN DATE_ADD(?, INTERVAL 1 DAY)
               ELSE DATE_ADD(startDate, INTERVAL ? DAY)
           END,
           userSubscriptionUpdatedBy = ?,
           userSubscriptionUpdatedAt = ?
       WHERE userSubscriptionUniqueId = ?`,
      [
        durationInDays,
        freeEndDate,
        durationInDays,
        freeEndDate,
        durationInDays,
        updatedBy,
        currentDate(),
        subscription.userSubscriptionUniqueId,
      ],
    );
  }
};

const createUserSubscriptionInTransaction = async ({
  userUniqueId,
  ownerType,
  driverUniqueId,
  subscriptionPlanPricingUniqueId,
  userSubscriptionCreatedBy,
}) => {
  const owner = resolvePaymentOwner({
    ownerType,
    userUniqueId,
    driverUniqueId,
  });
  await assertOwnerExists(owner);

  const userSubscriptionUniqueId = uuidv4();
  const today = currentDate();
  const activePricing = await getPricingWithFilters({
    subscriptionPlanPricingUniqueId,
    isActive: true,
  });
  const activePricingData = activePricing?.data?.[0];
  logger.debug("@activePricingData", {
    activePricingData,
    subscriptionPlanPricingUniqueId,
  });
  if (!activePricingData) {
    throw new AppError(
      "There is no such kind of plan pricing.",
      AppError.BAD_REQUEST,
    );
  }

  // A company cannot buy a driver-only plan (and vice versa). Existing plans
  // default to DRIVER, so driver behaviour is unchanged.
  const audience = activePricingData?.audience || "DRIVER";
  if (
    owner.ownerType === "COMPANY" &&
    audience !== "COMPANY" &&
    audience !== "BOTH"
  ) {
    throw new AppError(
      "This plan is not available for companies.",
      AppError.BAD_REQUEST,
    );
  }
  if (
    owner.ownerType === "DRIVER" &&
    audience !== "DRIVER" &&
    audience !== "BOTH"
  ) {
    throw new AppError(
      "This plan is not available for drivers.",
      AppError.BAD_REQUEST,
    );
  }

  const isFree = activePricingData?.isFree;
  const price = activePricingData?.price;
  const effectiveFrom = activePricingData?.effectiveFrom;
  const effectiveTo = activePricingData?.effectiveTo;

  // Use durationInDays from pricing when available; only compute from dates if BOTH are set
  let durationInDays = activePricingData?.durationInDays;
  if (
    durationInDays === null ||
    durationInDays === undefined ||
    durationInDays <= 0
  ) {
    if (effectiveFrom && effectiveTo) {
      durationInDays = getDaysBetweenDates(effectiveFrom, effectiveTo);
    } else {
      throw new AppError(
        "durationInDays is missing for this pricing configuration.",
        AppError.BAD_REQUEST,
      );
    }
  }
  let savedEndDate = null,
    savedStartDate = null;
  const executor = transactionStorage.getStore() || pool;

  // Decision: one paid subscription per company. Buying while the free trial
  // is still running is allowed — the paid term is chained after the trial so
  // the company never loses coverage. Drivers keep the legacy queued/overlap
  // behaviour so the current free-trial flow is unchanged.
  if (owner.ownerType === "COMPANY") {
    const [companySubscriptions] = await executor.query(
      `SELECT us.userSubscriptionUniqueId, us.startDate, us.endDate,
              sp.isFree,
              (CURDATE() BETWEEN DATE(us.startDate) AND DATE(us.endDate)) AS isCurrentlyActive
         FROM UserSubscription us
         JOIN SubscriptionPlanPricing spp
           ON us.subscriptionPlanPricingUniqueId = spp.subscriptionPlanPricingUniqueId
         JOIN SubscriptionPlan sp
           ON spp.subscriptionPlanUniqueId = sp.subscriptionPlanUniqueId
        WHERE us.ownerType = 'COMPANY' AND us.userUniqueId = ?
          AND us.userSubscriptionDeletedAt IS NULL
          AND DATE(us.endDate) >= CURDATE()
        ORDER BY us.startDate ASC
        FOR UPDATE`,
      [owner.userUniqueId],
    );

    const scheduledPaidSubscription = companySubscriptions.find(
      (row) => !Number(row.isFree),
    );
    if (scheduledPaidSubscription) {
      throw new AppError(
        "A paid subscription already exists or is scheduled for this company",
        AppError.CONFLICT,
      );
    }

    if (!isFree) {
      const activeFreeSubscription = companySubscriptions.find(
        (row) => Number(row.isFree) && Number(row.isCurrentlyActive) === 1,
      );
      if (activeFreeSubscription) {
        // Early upgrade: close the gap — paid coverage starts the day the
        // trial ends, so the paid value is added on top of what is left.
        savedStartDate = activeFreeSubscription.endDate;
        savedEndDate = activeFreeSubscription.endDate;
      }
    }
  }

  if (isFree) {
    if (owner.ownerType === "COMPANY") {
      await executor.query(
        "SELECT companyUniqueId FROM TransportCompany WHERE companyUniqueId = ? FOR UPDATE",
        [owner.userUniqueId],
      );
    } else {
      await executor.query(
        "SELECT userUniqueId FROM Users WHERE userUniqueId = ? FOR UPDATE",
        [owner.userUniqueId],
      );
    }
    const [previousFreeSubscriptions] = await executor.query(
      `SELECT ds.userSubscriptionUniqueId
       FROM UserSubscription ds
       JOIN SubscriptionPlanPricing spp
         ON ds.subscriptionPlanPricingUniqueId = spp.subscriptionPlanPricingUniqueId
       JOIN SubscriptionPlan sp
         ON spp.subscriptionPlanUniqueId = sp.subscriptionPlanUniqueId
       WHERE ds.ownerType = ? AND ds.userUniqueId = ?
         AND sp.isFree = TRUE
         AND ds.subscriptionPlanPricingUniqueId = ?
         AND ds.userSubscriptionDeletedAt IS NULL
       LIMIT 1
       FOR UPDATE`,
      [owner.ownerType, owner.userUniqueId, subscriptionPlanPricingUniqueId],
    );
    if (previousFreeSubscriptions.length > 0) {
      throw new AppError(
        "You have already used your free trial.",
        AppError.BAD_REQUEST,
      );
    }

    const freeEndDate = addDays(today, durationInDays);
    await shiftPaidSubscriptionsForFreeGrant({
      userUniqueId: owner.userUniqueId,
      ownerType: owner.ownerType,
      freeEndDate,
      durationInDays,
      updatedBy:
        userSubscriptionCreatedBy ||
        (owner.ownerType === "DRIVER" ? owner.userUniqueId : null),
      executor,
    });
  } else if (owner.ownerType !== "COMPANY") {
    // Drivers keep the legacy "chain after the latest subscription" behaviour.
    // A company is limited to one active subscription and starts immediately.
    const activeSubscription = await getUserSubscriptionsWithFilters({
      ownerType: owner.ownerType,
      userUniqueId: owner.userUniqueId,
      limit: 1,
    });
    const activeSubscriptionData = activeSubscription?.data?.[0];
    if (activeSubscriptionData) {
      savedEndDate = activeSubscriptionData?.endDate;
      savedStartDate = savedEndDate;
    }
  }

  const balanceCreatedBy =
    userSubscriptionCreatedBy ||
    (owner.ownerType === "DRIVER" ? owner.userUniqueId : null);
  if (!balanceCreatedBy) {
    throw new AppError(
      "userSubscriptionCreatedBy is required for company subscriptions",
      AppError.BAD_REQUEST,
    );
  }

  // Decision: company charges are deducted automatically from the prepaid
  // wallet. Unlike driver debt, a company subscription requires enough
  // balance to cover the plan price.
  if (!isFree && owner.ownerType === "COMPANY") {
    const [balanceRows] = await executor.query(
      `SELECT netBalance FROM UserBalance
       WHERE ownerType = ? AND userUniqueId = ?
       ORDER BY userBalanceId DESC LIMIT 1`,
      [owner.ownerType, owner.userUniqueId],
    );
    const currentBalance = Number(balanceRows?.[0]?.netBalance || 0);
    if (currentBalance < Number(price || 0)) {
      throw new AppError(
        "Insufficient company balance for this subscription",
        AppError.BAD_REQUEST,
      );
    }
  }

  const payLoadOfSubscription = {
    addOrDeduct: activePricingData?.isFree ? "add" : "deduct",
    amount: price,
    userUniqueId: owner.userUniqueId,
    ownerType: owner.ownerType,
    transactionUniqueId: userSubscriptionUniqueId,
    transactionType: "Subscription",
    isFree,
    userBalanceCreatedBy: balanceCreatedBy,
  };
  logger.debug(
    "createUserSubscription ~ payLoadOfSubscription:",
    payLoadOfSubscription,
  );
  // 1. Deduct/add balance for subscription
  // Note: prepareAndCreateNewBalance now throws AppError
  const balanceResult = await prepareAndCreateNewBalance(payLoadOfSubscription);
  logger.debug("@balanceResult", balanceResult);

  // 2. Insert subscription record
  const startDate = isFree ? today : savedStartDate || today;
  const nextDate = addDays(isFree ? today : savedEndDate || today, durationInDays);
  const sql = `
    INSERT INTO UserSubscription 
    (userSubscriptionUniqueId, userUniqueId, ownerType, subscriptionPlanPricingUniqueId, startDate, endDate, userSubscriptionCreatedBy, userSubscriptionCreatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `;
  const values = [
    userSubscriptionUniqueId,
    owner.userUniqueId,
    owner.ownerType,
    subscriptionPlanPricingUniqueId,
    startDate,
    nextDate,
    balanceCreatedBy,
    currentDate(),
  ];
  const [insertResult] = await executor.query(sql, values);
  if (insertResult.affectedRows === 0) {
    throw new AppError(
      "Failed to create subscription",
      AppError.INTERNAL_SERVER_ERROR,
    );
  }
  const result = {
    userSubscriptionUniqueId,
    ownerType: owner.ownerType,
    userUniqueId: owner.userUniqueId,
    subscriptionPlanPricingUniqueId,
  };

  // Fetch the newly created subscription with full plan details
  const newSubscription = await getUserSubscriptionsWithFilters({
    userSubscriptionUniqueId,
    limit: 1,
  });
  return {
    message: "Subscription created successfully",
    data: newSubscription?.data?.[0] || result,
    pagination: {
      currentPage: 1,
      limit: 1,
      totalItems: newSubscription?.pagination?.totalItems || 1,
      totalPages: 1,
    },
    filters: {
      userSubscriptionUniqueId,
      ownerType: owner.ownerType,
      userUniqueId: owner.userUniqueId,
    },
  };
};

const createUserSubscription = async (params) =>
  executeInTransaction(() => createUserSubscriptionInTransaction(params));

// Update by UUID - Dynamic update (only updates provided fields)

module.exports = {
  createUserSubscription,
};
