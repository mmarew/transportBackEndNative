const service = require("../Services/UserBalanceTransfer.service");
const ServerResponder = require("../Utils/ServerResponder");
const AppError = require("../Utils/AppError");
const { usersRoles } = require("../Utils/ListOfSeedData");
const { executeInTransaction } = require("../Utils/DatabaseTransaction");

const isPlatformAdmin = (user) =>
  [usersRoles.adminRoleId, usersRoles.supperAdminRoleId].includes(
    Number(user?.roleId),
  );

exports.createTransfer = async (req, res, next) => {
  try {
    const { fromDriverUniqueId, toDriverUniqueId, transferredAmount, reason } =
      req.body;
    let transferredBy = req?.params?.transferredBy;
    const user = req.user;
    const userUniqueId = user?.userUniqueId;
    if (transferredBy === "self") {
      transferredBy = userUniqueId;
    }

    if (
      !isPlatformAdmin(user) &&
      (fromDriverUniqueId !== userUniqueId || transferredBy !== userUniqueId)
    ) {
      throw new AppError("Access denied", AppError.FORBIDDEN);
    }

    const result = await executeInTransaction(async () => {
      return await service.createTransfer(
        fromDriverUniqueId,
        toDriverUniqueId,
        transferredAmount,
        reason,
        transferredBy,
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
    if (!isPlatformAdmin(user) && result?.data) {
      const selfId = user?.userUniqueId;
      if (
        result.data.fromDriverUniqueId !== selfId &&
        result.data.toDriverUniqueId !== selfId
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
