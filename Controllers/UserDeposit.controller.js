const ServerResponder = require("../Utils/ServerResponder");
const { executeInTransaction } = require("../Utils/DatabaseTransaction");
const {
  notifyDepositStatusChangedSafely,
} = require("../Utils/DepositSocket");
const service = require("../Services/UserDeposit");
const { currentDate } = require("../Utils/CurrentDate");
const { HTTP_STATUS, PAGINATION, DOMAIN } = require("../Utils/Constants");
const { usersRoles } = require("../Utils/ListOfSeedData");

const isPlatformAdmin = (user) =>
  [usersRoles.adminRoleId, usersRoles.supperAdminRoleId].includes(
    Number(user?.roleId),
  );

// Create
exports.createUserDeposit = async (req, res, next) => {
  try {
    const result = await executeInTransaction(async () => {
      const userUniqueId = req?.user?.userUniqueId;
      const body = req?.body || {};
      // This route is the driver's *manual* deposit request. The owner, the
      // status and the primary key are server-side decisions: without an
      // explicit allow-list a driver could mass-assign depositStatus
      // ("approved"/"COMPLETED"), userDepositUniqueId or any other column
      // through the .unknown(true) validator. Only the fields a depositor may
      // legitimately supply are copied; an admin approves the request later.
      const deposit = {
        depositAmount: body.depositAmount,
        accountUniqueId: body.accountUniqueId,
        depositSourceUniqueId: body.depositSourceUniqueId,
        depositURL: body.depositURL,
        externalTransactionId: body.externalTransactionId,
        // Driver route: the owner is always the authenticated user.
        ownerType: "DRIVER",
        userUniqueId,
        driverUniqueId: userUniqueId,
        userDepositCreatedBy: userUniqueId,
        depositTime: currentDate(),
        // Manual deposits always start as `requested`; only an admin can
        // approve them (PUT /api/finance/userDeposit/:id).
        depositStatus: "requested",
      };
      return await service.createUserDeposit(deposit);
    });
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.getUserDeposit = async (req, res, next) => {
  try {
    const query = req.query;

    let userUniqueId = req?.query?.userUniqueId || req?.query?.driverUniqueId;
    const isSelf = userUniqueId === "self";
    if (isSelf) {
      userUniqueId = req?.user?.userUniqueId;
    }

    // Admins may read across owners; everyone else is pinned to their own
    // DRIVER deposits. Without this, a driver could pass ownerType=COMPANY and
    // a company id to read another company's payment history.
    let ownerType;
    if (isPlatformAdmin(req?.user)) {
      ownerType =
        query?.ownerType ||
        (isSelf || query?.driverUniqueId ? "DRIVER" : undefined);
    } else {
      userUniqueId = req?.user?.userUniqueId;
      ownerType = "DRIVER";
    }
    const filter = {
      ...query,
      ownerType,
      userUniqueId,
      // A non-admin must never be able to steer the read with the deprecated
      // driver alias either. The service prefers userUniqueId, but pinning the
      // alias here keeps the isolation intact if that ordering changes.
      driverUniqueId: isPlatformAdmin(req?.user)
        ? query?.driverUniqueId
        : undefined,
      page: parseInt(query?.page) || 1,
      limit: parseInt(query?.limit) || PAGINATION.DEFAULT_PAGE_SIZE,
      sortBy: query?.sortBy || "depositTime",
      sortOrder: query?.sortOrder || "DESC",
    };

    const result = await service.getUserDeposit({
      ...filter,
    });

    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

// Update
exports.updateUserDepositByUniqueId = async (req, res, next) => {
  try {
    const result = await executeInTransaction(async () => {
      const user = req?.user;
      const userUniqueId = user?.userUniqueId;
      const body = { ...req.body, userDepositCreatedOrUpdatedBy: userUniqueId };
      const { userDepositUniqueId } = req.params;
      return await service.updateUserDepositByUniqueId(
        userDepositUniqueId,
        body,
      );
    });

    // Manual approvals/rejections change the wallet balance too, but until now
    // only the gateway webhook/reconciler pushed `deposit_status`. Without this
    // an admin approving a bank transfer left the driver's (or company's)
    // wallet stale until a manual refresh. Fire after the commit, never await,
    // so a socket hiccup cannot fail the admin's approval.
    if (req?.body?.depositStatus !== undefined) {
      const deposit = Array.isArray(result?.data)
        ? result.data[0]
        : result?.data;
      if (deposit) {
        void notifyDepositStatusChangedSafely({
          ownerType: deposit.ownerType,
          ownerUniqueId: deposit.userUniqueId,
          userDepositUniqueId: deposit.userDepositUniqueId,
          status: deposit.depositStatus,
        });
      }
    }

    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

// Delete
exports.deleteUserDepositByUniqueId = async (req, res, next) => {
  try {
    const result = await executeInTransaction(async () => {
      const user = req?.user;
      const userDepositDeletedBy = user?.userUniqueId;
      const { userDepositUniqueId } = req.params;
      return await service.deleteUserDepositByUniqueId(
        userDepositUniqueId,
        userDepositDeletedBy,
      );
    });
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.initiateSantimPayPayment = async (req, res, next) => {
  try {
    const result = await executeInTransaction(async () => {
      const userUniqueId = req?.user?.userUniqueId;
      // Like the company flow, allow a payment phone number in the body and
      // fall back to the profile number.
      const phoneNumber = req?.body?.phoneNumber || req?.user?.phoneNumber;
      const { depositAmount } = req.body;

      if (!depositAmount || depositAmount < DOMAIN.MIN_SANTIMPAY_DEPOSIT) {
        const AppError = require("../Utils/AppError");
        throw new AppError(
          `The minimum SantimPay deposit is ${DOMAIN.MIN_SANTIMPAY_DEPOSIT} ETB`,
          AppError.BAD_REQUEST,
        );
      }

      if (!phoneNumber) {
        const AppError = require("../Utils/AppError");
        throw new AppError(
          "Phone number not found in user profile. Please update your profile.",
          AppError.BAD_REQUEST,
        );
      }

      return await service.initiateSantimPayPaymentService({
        ownerType: "DRIVER",
        userUniqueId,
        driverUniqueId: userUniqueId,
        depositAmount,
        phoneNumber: phoneNumber || "",
        userDepositCreatedBy: userUniqueId,
      });
    });

    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.initiateYagoutPayPayment = async (req, res, next) => {
  try {
    const result = await executeInTransaction(async () => {
      const userUniqueId = req?.user?.userUniqueId;
      const phoneNumber = req?.body?.phoneNumber || req?.user?.phoneNumber;
      const { depositAmount } = req.body;

      if (!depositAmount || depositAmount < DOMAIN.MIN_YAGOUTPAY_DEPOSIT) {
        const AppError = require("../Utils/AppError");
        throw new AppError(
          `The minimum YagoutPay deposit is ${DOMAIN.MIN_YAGOUTPAY_DEPOSIT} ETB`,
          AppError.BAD_REQUEST,
        );
      }

      if (!phoneNumber) {
        const AppError = require("../Utils/AppError");
        throw new AppError(
          "Phone number not found in user profile. Please update your profile.",
          AppError.BAD_REQUEST,
        );
      }

      return await service.initiateYagoutPayPaymentService({
        ownerType: "DRIVER",
        userUniqueId,
        driverUniqueId: userUniqueId,
        depositAmount,
        phoneNumber,
        description: req?.body?.description,
        userDepositCreatedBy: userUniqueId,
      });
    });

    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.handleYagoutPayWebhook = async (req, res) => {
  try {
    const result = await executeInTransaction(async () => {
      // The signature is computed over the exact bytes YagoutPay sent, so the
      // raw body captured by the JSON parser is used, never a re-serialized
      // req.body.
      const rawBody = req.rawBody || Buffer.from(JSON.stringify(req.body || {}));
      const signatureHeader =
        req.headers["x-yagoutpay-signature"] ||
        req.headers["X-YagoutPay-Signature"];

      return await service.handleYagoutPayWebhookService({
        rawBody,
        signatureHeader,
      });
    });

    // The transaction is committed, so the wallet can now read the new row.
    // Fire-and-forget: a live socket must never delay or fail the gateway ack.
    if (result?.updated) {
      void notifyDepositStatusChangedSafely({
        ownerType: result.ownerType,
        ownerUniqueId: result.userUniqueId,
        userDepositUniqueId: result.userDepositUniqueId,
        status: result.status,
      });
    }

    // Always acknowledge so YagoutPay does not retry a delivery we cannot use.
    ServerResponder(res, result, HTTP_STATUS.OK);
  } catch (error) {
    require("../Utils/logger").error("YagoutPay webhook processing failed", {
      message: error.message,
    });
    ServerResponder(
      res,
      {
        status: "error",
        error: error.message || "Webhook processing failed",
      },
      HTTP_STATUS.OK,
    );
  }
};

exports.handleSantimPayWebhook = async (req, res) => {
  try {
    const result = await executeInTransaction(async () => {
      const webhookData = req.body;
      const signedToken =
        req.headers["signed-token"] || req.headers["Signed-Token"];

      return await service.handleSantimPayWebhookService({
        webhookData,
        signedToken,
      });
    });

    // The transaction is committed, so the wallet can now read the new row.
    // Fire-and-forget: a live socket must never delay or fail the gateway ack.
    if (result?.updated) {
      void notifyDepositStatusChangedSafely({
        ownerType: result.ownerType,
        ownerUniqueId: result.userUniqueId,
        userDepositUniqueId: result.userDepositUniqueId,
        status: result.status,
      });
    }

    // Always return 200 to SantimPay to acknowledge receipt
    ServerResponder(res, result, HTTP_STATUS.OK);
  } catch (error) {
    const logger = require("../Utils/logger");
    logger.error("SantimPay webhook processing failed", {
      message: error.message,
      txnId: req?.body?.txnId,
      thirdPartyId: req?.body?.thirdPartyId,
      status: req?.body?.Status,
    });
    // Still return 200 to prevent SantimPay from retrying, but log it locally if needed
    // or just return a controlled error response with 200
    ServerResponder(
      res,
      {
        status: "error",
        error: error.message || "Webhook processing failed",
      },
      HTTP_STATUS.OK,
    );
  }
};

// Webhook handler

exports.getSignedToken = async (req, res, next) => {
  try {
    const result = await service.getSignedTokenService(req.body);
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};
