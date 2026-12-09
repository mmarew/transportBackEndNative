"use strict";

const ServerResponder = require("../Utils/ServerResponder");
const { executeInTransaction } = require("../Utils/DatabaseTransaction");
const { currentDate } = require("../Utils/CurrentDate");
const { PAGINATION, DOMAIN } = require("../Utils/Constants");
const AppError = require("../Utils/AppError");
const depositService = require("../Services/UserDeposit");
const subscriptionService = require("../Services/UserSubscription");
const {
  getDriverLastBalanceByUserUniqueId,
  getuserBalanceByDateRange,
} = require("../Services/UserBalance.service/UserBalance.get.service");
const {
  assertCompanyPayerAccess,
  assertOwnerExists,
} = require("../Services/PaymentOwner.service");
const { assertCompanyAccess } = require("../Services/CompanyHelper.service");

// The owner of a company payment is always the company from the URL. The
// caller must be an active owner/manager member (or a platform admin), and the
// company must be approved. Never trust a client-supplied owner.
async function authorizeCompany(req) {
  const companyUniqueId = req?.params?.companyUniqueId;
  const user = req?.user;
  await assertCompanyPayerAccess(user, companyUniqueId);
  const owner = { ownerType: "COMPANY", userUniqueId: companyUniqueId };
  await assertOwnerExists(owner);
  return owner;
}

exports.createCompanyDeposit = async (req, res, next) => {
  try {
    const result = await executeInTransaction(async () => {
      const owner = await authorizeCompany(req);
      const {
        depositAmount,
        depositSourceUniqueId,
        accountUniqueId,
        depositURL,
        externalTransactionId,
        depositTime,
      } = req.body;

      return await depositService.createUserDeposit({
        ...owner,
        depositAmount,
        depositSourceUniqueId,
        accountUniqueId,
        depositURL,
        externalTransactionId,
        depositTime: depositTime || currentDate(),
        depositStatus: "requested",
        userDepositCreatedBy: req?.user?.userUniqueId,
      });
    });
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.getCompanyDeposits = async (req, res, next) => {
  try {
    const owner = await authorizeCompany(req);
    const query = req.query;
    const result = await depositService.getUserDeposit({
      ...query,
      ...owner,
      // A company route can only ever see its own deposits.
      driverUniqueId: undefined,
      page: parseInt(query?.page) || 1,
      limit: parseInt(query?.limit) || PAGINATION.DEFAULT_PAGE_SIZE,
      sortBy: query?.sortBy || "depositTime",
      sortOrder: query?.sortOrder || "DESC",
    });
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.initiateCompanySantimPay = async (req, res, next) => {
  try {
    const result = await executeInTransaction(async () => {
      const owner = await authorizeCompany(req);
      const { depositAmount } = req.body;
      const phoneNumber = req?.body?.phoneNumber || req?.user?.phoneNumber;

      if (!depositAmount || depositAmount < DOMAIN.MIN_SANTIMPAY_DEPOSIT) {
        throw new AppError(
          `The minimum SantimPay deposit is ${DOMAIN.MIN_SANTIMPAY_DEPOSIT} ETB`,
          AppError.BAD_REQUEST,
        );
      }
      if (!phoneNumber) {
        throw new AppError(
          "Phone number not found. Please provide a payment phone number.",
          AppError.BAD_REQUEST,
        );
      }

      return await depositService.initiateSantimPayPaymentService({
        ...owner,
        depositAmount,
        phoneNumber,
        userDepositCreatedBy: req?.user?.userUniqueId,
      });
    });
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.initiateCompanyYagoutPay = async (req, res, next) => {
  try {
    const result = await executeInTransaction(async () => {
      const owner = await authorizeCompany(req);
      const { depositAmount } = req.body;
      const phoneNumber = req?.body?.phoneNumber || req?.user?.phoneNumber;

      if (!depositAmount || depositAmount < DOMAIN.MIN_YAGOUTPAY_DEPOSIT) {
        throw new AppError(
          `The minimum YagoutPay deposit is ${DOMAIN.MIN_YAGOUTPAY_DEPOSIT} ETB`,
          AppError.BAD_REQUEST,
        );
      }
      if (!phoneNumber) {
        throw new AppError(
          "Phone number not found. Please provide a payment phone number.",
          AppError.BAD_REQUEST,
        );
      }

      return await depositService.initiateYagoutPayPaymentService({
        ...owner,
        depositAmount,
        phoneNumber,
        description: req?.body?.description,
        userDepositCreatedBy: req?.user?.userUniqueId,
      });
    });
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.reconcileCompanyDeposits = async (req, res, next) => {
  try {
    const owner = await authorizeCompany(req);
    const result = await depositService.reconcileSantimPayDeposits({
      ...owner,
      userDepositUniqueId: req?.body?.userDepositUniqueId,
    });
    ServerResponder(res, {
      message: "Deposit statuses reconciled",
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

exports.getCompanyBalance = async (req, res, next) => {
  try {
    const owner = await authorizeCompany(req);
    const { fromDate, toDate, offset } = req.query;
    let result;
    if (fromDate && toDate) {
      result = await getuserBalanceByDateRange({
        fromDate,
        toDate,
        userUniqueId: owner.userUniqueId,
        ownerType: owner.ownerType,
        offset,
      });
    } else {
      result = await getDriverLastBalanceByUserUniqueId(
        owner.userUniqueId,
        owner.ownerType,
      );
    }
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.createCompanySubscription = async (req, res, next) => {
  try {
    const result = await executeInTransaction(async () => {
      const owner = await authorizeCompany(req);
      const { subscriptionPlanPricingUniqueId } = req.body;
      return await subscriptionService.createUserSubscription({
        ...owner,
        subscriptionPlanPricingUniqueId,
        userSubscriptionCreatedBy: req?.user?.userUniqueId,
      });
    });
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.getCompanySubscriptions = async (req, res, next) => {
  try {
    const owner = await authorizeCompany(req);
    const query = req.query;
    const isActive =
      query?.isActive !== undefined
        ? query.isActive === "true" || query.isActive === true
        : undefined;
    const result = await subscriptionService.getUserSubscriptionsWithFilters({
      ...query,
      ...owner,
      isActive,
      driverUniqueId: undefined,
      page: parseInt(query?.page) || 1,
      limit: parseInt(query?.limit) || PAGINATION.DEFAULT_PAGE_SIZE,
      sortBy: query?.sortBy || "userSubscriptionId",
      sortOrder: query?.sortOrder || "DESC",
    });
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.getCompanySubscriptionHistory = async (req, res, next) => {
  try {
    const owner = await authorizeCompany(req);
    const query = req.query;
    const result = await subscriptionService.getUserSubscriptionsWithFilters({
      ...query,
      ...owner,
      driverUniqueId: undefined,
      page: parseInt(query?.page) || 1,
      limit: parseInt(query?.limit) || PAGINATION.DEFAULT_PAGE_SIZE,
      sortBy: query?.sortBy || "userSubscriptionId",
      sortOrder: query?.sortOrder || "DESC",
    });
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

async function resolveCompanyAccessStatus(companyUniqueId) {
  const { resolveCompanyAccessStatus } =
    require("../Services/CompanySubscription.service");
  return resolveCompanyAccessStatus(companyUniqueId);
}

exports.getCompanyAccountStatus = async (req, res, next) => {
  try {
    const companyUniqueId = req?.params?.companyUniqueId;
    if (!companyUniqueId) {
      return next(new AppError("Company ID is required", AppError.BAD_REQUEST));
    }
    // The status payload includes the company's wallet balance and
    // subscription, so it is not public. Platform admins pass; everyone else
    // must be an active member of this exact company. `assertCompanyAccess` is
    // used (not `authorizeCompany`) so a pending/unapproved company's own
    // members can still read their approval state.
    await assertCompanyAccess(req?.user, companyUniqueId);
    const status = await resolveCompanyAccessStatus(companyUniqueId);
    ServerResponder(res, {
      companyUniqueId,
      status: status.status,
      canOperate: status.canOperate,
      canManageAccount: status.canManageAccount,
      reason: status.reason,
      subscription: status.subscription,
      gracePeriod: status.gracePeriod,
      balance: status.balance,
    });
  } catch (error) {
    next(error);
  }
};
