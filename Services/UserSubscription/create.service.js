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

const shiftPaidSubscriptionsForFreeGrant = async ({
  driverUniqueId,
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
     WHERE ds.driverUniqueId = ?
       AND sp.isFree = FALSE
       AND ds.userSubscriptionDeletedAt IS NULL
       AND DATE(ds.endDate) >= CURDATE()
     ORDER BY ds.startDate ASC, ds.userSubscriptionId ASC
     FOR UPDATE`,
    [driverUniqueId],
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
  driverUniqueId,
  subscriptionPlanPricingUniqueId,
  userSubscriptionCreatedBy,
}) => {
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
  if (isFree) {
    await executor.query(
      "SELECT userUniqueId FROM Users WHERE userUniqueId = ? FOR UPDATE",
      [driverUniqueId],
    );
    const [previousFreeSubscriptions] = await executor.query(
      `SELECT ds.userSubscriptionUniqueId
       FROM UserSubscription ds
       JOIN SubscriptionPlanPricing spp
         ON ds.subscriptionPlanPricingUniqueId = spp.subscriptionPlanPricingUniqueId
       JOIN SubscriptionPlan sp
         ON spp.subscriptionPlanUniqueId = sp.subscriptionPlanUniqueId
       WHERE ds.driverUniqueId = ?
         AND sp.isFree = TRUE
         AND ds.subscriptionPlanPricingUniqueId = ?
         AND ds.userSubscriptionDeletedAt IS NULL
       LIMIT 1
       FOR UPDATE`,
      [driverUniqueId, subscriptionPlanPricingUniqueId],
    );
    if (previousFreeSubscriptions.length > 0) {
      throw new AppError(
        "You have already used your free trial.",
        AppError.BAD_REQUEST,
      );
    }

    const freeEndDate = addDays(today, durationInDays);
    await shiftPaidSubscriptionsForFreeGrant({
      driverUniqueId,
      freeEndDate,
      durationInDays,
      updatedBy: userSubscriptionCreatedBy || driverUniqueId,
      executor,
    });
  } else {
    const activeSubscription = await getUserSubscriptionsWithFilters({
      driverUniqueId,
      limit: 1,
    });
    const activeSubscriptionData = activeSubscription?.data?.[0];
    if (activeSubscriptionData) {
      savedEndDate = activeSubscriptionData?.endDate;
      savedStartDate = savedEndDate;
    }
  }

  const payLoadOfSubscription = {
    addOrDeduct: activePricingData?.isFree ? "add" : "deduct",
    amount: price,
    driverUniqueId,
    transactionUniqueId: userSubscriptionUniqueId,
    transactionType: "Subscription",
    isFree,
    userBalanceCreatedBy: driverUniqueId,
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
    (userSubscriptionUniqueId, driverUniqueId, subscriptionPlanPricingUniqueId, startDate, endDate, userSubscriptionCreatedBy, userSubscriptionCreatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `;
  const values = [
    userSubscriptionUniqueId,
    driverUniqueId,
    subscriptionPlanPricingUniqueId,
    startDate,
    nextDate,
    userSubscriptionCreatedBy || driverUniqueId,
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
    driverUniqueId,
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
      driverUniqueId,
    },
  };
};

const createUserSubscription = async (params) =>
  executeInTransaction(() => createUserSubscriptionInTransaction(params));

// Update by UUID - Dynamic update (only updates provided fields)

module.exports = {
  createUserSubscription,
};
