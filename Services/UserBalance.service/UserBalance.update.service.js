const { pool } = require("../../Middleware/Database.config");
const AppError = require("../../Utils/AppError");
const { currentDate } = require("../../Utils/CurrentDate");
const { transactionStorage } = require("../../Utils/TransactionContext");
const { insertHistoryRecord } = require("../History/History.service");

const updateUserBalance = async (userBalanceUniqueId, data) => {
  await insertHistoryRecord({
    sourceTable: "UserBalance",
    conditions: { userBalanceUniqueId },
    changeType: "UPDATE",
    changedByUserId: data.userBalanceCreatedOrUpdatedBy,
  });
  const sql = `
    UPDATE UserBalance
    SET userUniqueId = ?, transactionType = ?, 
        transactionUniqueId = ?, transactionTime = ?, netBalance = ?,
        userBalanceUpdatedBy = ?,
        userBalanceUpdatedAt = ?
    WHERE userBalanceUniqueId = ?
  `;
  // Keep the values in the same order as the placeholders above:
  //   1 userUniqueId, 2 transactionType, 3 transactionUniqueId,
  //   4 transactionTime, 5 netBalance, 6 updatedBy, 7 updatedAt,
  //   8 WHERE userBalanceUniqueId.
  // userBalanceCreatedBy and userBalanceCreatedAt are immutable audit fields.
  const values = [
    data.userUniqueId,
    data.transactionType,
    data.transactionUniqueId,
    data.transactionTime,
    data.netBalance,
    data.userBalanceCreatedOrUpdatedBy,
    currentDate(),
    userBalanceUniqueId,
  ];

  const [result] = await (transactionStorage.getStore() || pool).query(sql, values);

  if (result.affectedRows === 0) {
    throw new AppError("Driver balance not found", AppError.NOT_FOUND);
  }

  return { message: "User balance updated successfully", data: result };
};
module.exports = { updateUserBalance };
