const service = require("../Services/UserSubscription");
const ServerResponder = require("../Utils/ServerResponder");
const AppError = require("../Utils/AppError");
const { usersRoles } = require("../Utils/ListOfSeedData");
const { executeInTransaction } = require("../Utils/DatabaseTransaction");

const isPlatformAdmin = (user) =>
  [usersRoles.adminRoleId, usersRoles.supperAdminRoleId].includes(
    Number(user?.roleId),
  );

// Create
exports.createUserSubscription = async (req, res, next) => {
  try {
    const { subscriptionPlanPricingUniqueId, startDate, endDate } = req.body;
    const user = req.user;

    let userUniqueId =
      req?.params?.userUniqueId || req?.params?.driverUniqueId;
    if (userUniqueId === "self") {
      userUniqueId = user?.userUniqueId;
    }

    if (!isPlatformAdmin(user) && userUniqueId !== user?.userUniqueId) {
      throw new AppError("Access denied", AppError.FORBIDDEN);
    }

    const result = await executeInTransaction(async () => {
      return await service.createUserSubscription({
        ownerType: "DRIVER",
        userUniqueId,
        driverUniqueId: userUniqueId,
        subscriptionPlanPricingUniqueId,
        startDate,
        endDate,
        userSubscriptionCreatedBy: user?.userUniqueId,
      });
    });
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

// Update by UUID - Dynamic update
exports.updateUserSubscriptionByUniqueId = async (req, res, next) => {
  try {
    const { userSubscriptionUniqueId } = req.params;
    const updateData = req.body;

    const result = await executeInTransaction(async () => {
      return await service.updateUserSubscriptionByUniqueId(
        userSubscriptionUniqueId,
        updateData,
      );
    });
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

// Delete by UUID
exports.deleteUserSubscriptionByUniqueId = async (req, res, next) => {
  try {
    const { userSubscriptionUniqueId } = req.params;
    const user = req.user;
    const userUniqueId = user?.userUniqueId;

    const result = await executeInTransaction(async () => {
      return await service.deleteUserSubscriptionByUniqueId(
        userSubscriptionUniqueId,
        userUniqueId,
      );
    });
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

/**
 * Unified GET controller for user subscriptions
 * Handles: /api/userSubscription?driverUniqueId=self&isActive=true
 *          /api/userSubscription?userSubscriptionUniqueId=uuid
 *          /api/userSubscription?driverUniqueId=uuid&isActive=true
 */
exports.getUserSubscriptions = async (req, res, next) => {
  try {
    const user = req?.user;

    // Extract query parameters
    const {
      page = 1,
      limit = 10,
      userSubscriptionUniqueId,
      subscriptionPlanUniqueId,
      isActive,
      isFree,
      startDateBefore,
      startDateAfter,
      endDateBefore,
      endDateAfter,
      planName,
      planDescription,
      sortBy = "userSubscriptionId",
      sortOrder = "DESC",
    } = req.query;

    // Handle 'self' pattern for userUniqueId or the deprecated driverUniqueId
    let userUniqueId = req.query.userUniqueId || req.query.driverUniqueId;
    const isSelf = userUniqueId === "self";
    if (isSelf) {
      userUniqueId = user?.userUniqueId;
    }
    if (!isPlatformAdmin(user)) {
      if (userUniqueId && userUniqueId !== user?.userUniqueId) {
        throw new AppError("Access denied", AppError.FORBIDDEN);
      }
      userUniqueId = user?.userUniqueId;
    }
    const ownerType =
      req.query.ownerType ||
      (isSelf || req.query.driverUniqueId ? "DRIVER" : undefined);

    // Build filter object
    const filters = {
      page: parseInt(page),
      limit: parseInt(limit),
      userSubscriptionUniqueId,
      ownerType,
      userUniqueId,
      driverUniqueId: isPlatformAdmin(user)
        ? req.query.driverUniqueId
        : undefined,
      subscriptionPlanUniqueId,
      isActive:
        isActive !== undefined
          ? isActive === "true" || isActive === true
          : undefined,
      isFree:
        isFree !== undefined ? isFree === "true" || isFree === true : undefined,
      startDateBefore,
      startDateAfter,
      endDateBefore,
      endDateAfter,
      planName,
      planDescription,
      sortBy,
      sortOrder: sortOrder.toUpperCase(),
    };

    // Get filtered subscriptions using unified service
    const result = await service.getUserSubscriptionsWithFilters(filters);
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};
