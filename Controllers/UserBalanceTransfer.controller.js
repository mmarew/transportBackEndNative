const service = require("../Services/UserBalanceTransfer.service");
const ServerResponder = require("../Utils/ServerResponder");
const AppError = require("../Utils/AppError");
const { usersRoles } = require("../Utils/ListOfSeedData");
const { executeInTransaction } = require("../Utils/DatabaseTransaction");
const {
  resolvePaymentOwner,
  ownerExists,
} = require("../Services/PaymentOwner.service");

const isPlatformAdmin = (user) =>
  [usersRoles.adminRoleId, usersRoles.supperAdminRoleId].includes(
    Number(user?.roleId),
  );

const isAllowedTransferActor = (user) =>
  isPlatformAdmin(user) ||
  [usersRoles.driverRoleId, usersRoles.systemRoleId].includes(
    Number(user?.roleId),
  );

exports.createTransfer = async (req, res, next) => {
  try {
    const { toDriverUniqueId, transferredAmount, reason } = req.body;
    const user = req.user;
    const userUniqueId = user?.userUniqueId;

    if (!userUniqueId) {
      throw new AppError("Authorization header missing", AppError.UNAUTHORIZED);
    }

    if (!isAllowedTransferActor(user)) {
      throw new AppError("Access denied", AppError.FORBIDDEN);
    }

    // Derive the source account from the authenticated session, never from
    // client input. Admins may still target any existing account; non-admins
    // may only move funds out of their own account.
    const fromDriverUniqueId = isPlatformAdmin(user)
      ? req.body?.fromDriverUniqueId || userUniqueId
      : userUniqueId;

    // Target account must be supplied by the caller, but it is validated
    // against server-side ownership records before any balance movement.
    const resolvedToDriverUniqueId =
      toDriverUniqueId === "self" ? userUniqueId : toDriverUniqueId;

    if (!resolvedToDriverUniqueId) {
      throw new AppError("Target account is required", AppError.BAD_REQUEST);
    }

    const fromOwner = resolvePaymentOwner({ driverUniqueId: fromDriverUniqueId });
    const toOwner = resolvePaymentOwner({ driverUniqueId: resolvedToDriverUniqueId });

    const fromExists = await ownerExists(fromOwner);
    const toExists = await ownerExists(toOwner);
    if (!fromExists || !toExists) {
      throw new AppError("Payment owner not found", AppError.NOT_FOUND);
    }

    // Non-admin actors can only source funds from their own account.
    if (!isPlatformAdmin(user) && fromDriverUniqueId !== userUniqueId) {
      throw new AppError("Access denied", AppError.FORBIDDEN);
    }

    // The initiating user is always recorded as transferredBy, regardless of
    // any value supplied in the URL or request body.
    const transferredBy = userUniqueId;

    const result = await executeInTransaction(async () => {
      return await service.createTransfer(
        fromDriverUniqueId,
        resolvedToDriverUniqueId,
        transferredAmount,
        reason,
        transferredBy,
        fromDriverUniqueId === resolvedToDriverUniqueId,
      );
    });

    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.getAllTransfers = async (req, res, next) => {
  try {
    let {
      page = 1,
      limit = 10,
      fromDriverUniqueId,
      toDriverUniqueId,
      depositTransferUniqueId,
      sortBy = "transferTime",
      sortOrder = "DESC",
    } = req.query;

    const user = req?.user;
    if (!isPlatformAdmin(user)) {
      const selfId = user?.userUniqueId;
      if (fromDriverUniqueId === "self") fromDriverUniqueId = selfId;
      if (toDriverUniqueId === "self") toDriverUniqueId = selfId;
      if (
        (fromDriverUniqueId && fromDriverUniqueId !== selfId) ||
        (toDriverUniqueId && toDriverUniqueId !== selfId)
      ) {
        throw new AppError("Access denied", AppError.FORBIDDEN);
      }
      if (!fromDriverUniqueId && !toDriverUniqueId) {
        fromDriverUniqueId = selfId;
      }
    }

    const result = await service.getAllTransfers({
      page,
      limit,
      fromDriverUniqueId,
      toDriverUniqueId,
      depositTransferUniqueId,
      sortBy,
      sortOrder,
    });
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.getTransferByUniqueId = async (req, res, next) => {
  try {
    const { depositTransferUniqueId } = req.params;
    const result = await service.getTransferByUniqueId(depositTransferUniqueId);
    const user = req?.user;
    if (!isPlatformAdmin(user) && result) {
      const selfId = user?.userUniqueId;
      if (
        result.fromDriverUniqueId !== selfId &&
        result.toDriverUniqueId !== selfId
      ) {
        throw new AppError("Access denied", AppError.FORBIDDEN);
      }
    }
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.getTransfersByFromDriverId = async (req, res, next) => {
  try {
    let { fromDriverUniqueId } = req.params;
    const { page = 1, limit = 10 } = req.query;
    const user = req?.user;
    if (fromDriverUniqueId === "self") fromDriverUniqueId = user?.userUniqueId;
    if (!isPlatformAdmin(user) && fromDriverUniqueId !== user?.userUniqueId) {
      throw new AppError("Access denied", AppError.FORBIDDEN);
    }
    const result = await service.getTransfersByFromDriverId(
      fromDriverUniqueId,
      { page, limit },
    );
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.getTransfersByToDriverId = async (req, res, next) => {
  try {
    let { toDriverUniqueId } = req.params;
    const { page = 1, limit = 10 } = req.query;
    const user = req?.user;
    if (toDriverUniqueId === "self") toDriverUniqueId = user?.userUniqueId;
    if (!isPlatformAdmin(user) && toDriverUniqueId !== user?.userUniqueId) {
      throw new AppError("Access denied", AppError.FORBIDDEN);
    }
    const result = await service.getTransfersByToDriverId(toDriverUniqueId, {
      page,
      limit,
    });
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.updateTransferByUniqueId = async (req, res, next) => {
  try {
    const { depositTransferUniqueId } = req.params;
    const updateData = req.body;
    const user = req.user;
    const userUniqueId = user?.userUniqueId;

    if (!isPlatformAdmin(user)) {
      throw new AppError("Access denied", AppError.FORBIDDEN);
    }

    const result = await executeInTransaction(async () => {
      return await service.updateTransferByUniqueId(
        depositTransferUniqueId,
        updateData,
        userUniqueId,
      );
    });
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.deleteTransferByUniqueId = async (req, res, next) => {
  try {
    const { depositTransferUniqueId } = req.params;
    const user = req.user;

    if (!isPlatformAdmin(user)) {
      throw new AppError("Access denied", AppError.FORBIDDEN);
    }

    const result = await executeInTransaction(async () => {
      return await service.deleteTransferByUniqueId(
        depositTransferUniqueId,
      );
    });
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};