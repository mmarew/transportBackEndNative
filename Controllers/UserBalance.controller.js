const ServerResponder = require("../Utils/ServerResponder");
const { usersRoles } = require("../Utils/ListOfSeedData");
const { executeInTransaction } = require("../Utils/DatabaseTransaction");
const {
  getAlluserBalances,
  getuserBalanceById,
  getDriverLastBalanceByUserUniqueId,
  getuserBalanceByDateRange,
  getUserBalanceByFilterServices,
} = require("../Services/UserBalance.service/UserBalance.get.service.js");
const {
  updateUserBalance,
} = require("../Services/UserBalance.service/UserBalance.update.service.js");
const {
  deleteUserBalance,
} = require("../Services/UserBalance.service/UserBalance.delete.service.js");
const prepareAndCreateNewBalance = require("../Services/UserBalance.service/UserBalance.post.service.js");

// Create a new driver balance record
exports.createUserBalance = async (req, res, next) => {
  try {
    const user = req?.user;
    const result = await executeInTransaction(async () => {
      // Never insert a client-supplied netBalance. prepareAndCreateNewBalance
      // derives it from amount + addOrDeduct (and the current balance), which is
      // the only trustworthy source for a wallet movement. The creator is the
      // authenticated caller, not a body field.
      return await prepareAndCreateNewBalance.prepareAndCreateNewBalance({
        ...req.body,
        userBalanceCreatedBy: user?.userUniqueId,
      });
    });
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};


const isPlatformAdmin = (user) =>
  [usersRoles.adminRoleId, usersRoles.supperAdminRoleId].includes(
    Number(user?.roleId),
  );

// Get all driver balance records
exports.getAlluserBalances = async (req, res, next) => {
  try {
    if (!isPlatformAdmin(req?.user)) {
      throw new (require("../Utils/AppError"))(
        "Admin access required",
        require("../Utils/AppError").FORBIDDEN,
      );
    }
    const result = await getAlluserBalances();
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

// Get a driver balance record by ID
exports.getuserBalanceById = async (req, res, next) => {
  try {
    const user = req?.user;
    const result = await getuserBalanceById(req.params.userBalanceUniqueId);
    const ownerId = result?.data?.userUniqueId || result?.data?.driverUniqueId;
    if (!isPlatformAdmin(user) && ownerId && ownerId !== user?.userUniqueId) {
      throw new (require("../Utils/AppError"))(
        "You can only read your own balance",
        require("../Utils/AppError").FORBIDDEN,
      );
    }
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

// Update a driver balance record by ID
exports.updateUserBalance = async (req, res, next) => {
  try {
    const user = req?.user;
    if (!isPlatformAdmin(user)) {
      throw new (require("../Utils/AppError"))(
        "Admin access required",
        require("../Utils/AppError").FORBIDDEN,
      );
    }
    const userUniqueId = user?.userUniqueId;
    const body = {
      ...req.body,

      userBalanceCreatedOrUpdatedBy: userUniqueId,
    };
    const result = await executeInTransaction(async () => {
      return await updateUserBalance(
        req.params.userBalanceUniqueId,
        body,
      );
    });
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

// Delete a driver balance record by ID
exports.deleteUserBalance = async (req, res, next) => {
  try {
    if (!isPlatformAdmin(req?.user)) {
      throw new (require("../Utils/AppError"))(
        "Admin access required",
        require("../Utils/AppError").FORBIDDEN,
      );
    }
    const result = await executeInTransaction(async () => {
      return await deleteUserBalance(req.params.userBalanceUniqueId);
    });
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.getDriverLastBalanceByUserUniqueId = async (req, res, next) => {
  try {
    const params = req?.params;
    let userUniqueId = params?.driverUniqueId;
    const fromDate = params?.fromDate,
      toDate = params?.toDate,
      offset = params?.length;

    const user = req.user;

    if (userUniqueId === "self") {
      userUniqueId = user?.userUniqueId;
    }

    // Non-admins may only read their own balance.
    if (!isPlatformAdmin(user) && userUniqueId !== user?.userUniqueId) {
      throw new (require("../Utils/AppError"))(
        "You can only read your own balance",
        require("../Utils/AppError").FORBIDDEN,
      );
    }
    let result = "";
    if (!fromDate && !toDate) {
      result = await getDriverLastBalanceByUserUniqueId(userUniqueId);
    } else if (fromDate && toDate) {
      result = await getuserBalanceByDateRange({
        fromDate,
        toDate,
        userUniqueId,
        offset,
      });
    }
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.getDriverCurrentBalance = async (req, res, next) => {
  try {
    const { driverUniqueId } = req.params;
    const user = req?.user;
    if (!isPlatformAdmin(user) && driverUniqueId !== "self" && driverUniqueId !== user?.userUniqueId) {
      throw new (require("../Utils/AppError"))(
        "You can only read your own balance",
        require("../Utils/AppError").FORBIDDEN,
      );
    }
    const resolved = driverUniqueId === "self" ? user?.userUniqueId : driverUniqueId;
    const result = await getDriverLastBalanceByUserUniqueId(resolved);
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.getUserBalanceByFilter = async (req, res, next) => {
  try {
    const { query } = req;
    let userUniqueId = query?.userUniqueId;
    const isSelf = userUniqueId === "self";
    if (isSelf) {
      userUniqueId = req.user?.userUniqueId;
      query.userUniqueId = userUniqueId;
    }

    // Admins may read across owners; everyone else is pinned to their own
    // balance rows.
    if (!isPlatformAdmin(req?.user)) {
      userUniqueId = req?.user?.userUniqueId;
      query.userUniqueId = userUniqueId;
      query.driverUniqueId = undefined;
    }

    const result = await getUserBalanceByFilterServices(query);
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};
