const logger = require("../../Utils/logger");
const { v4: uuidv4 } = require("uuid");
const { pool } = require("../../Middleware/Database.config");
const { transactionStorage } = require("../../Utils/TransactionContext");
const { currentDate } = require("../../Utils/CurrentDate");
const AppError = require("../../Utils/AppError");
const { resolvePaymentOwner } = require("../PaymentOwner.service");

const db = (connection) =>
  transactionStorage.getStore() || connection || pool;

const getDriverLastBalance = async (owner, connection = null) => {
  // Backwards compatible with the old `getDriverLastBalance(driverUniqueId)`.
  const resolvedOwner =
    typeof owner === "string"
      ? resolvePaymentOwner({ driverUniqueId: owner })
      : resolvePaymentOwner(owner || {});

  const sql = `
    SELECT *
    FROM UserBalance
    WHERE ownerType = ? AND userUniqueId = ?
    ORDER BY userBalanceId DESC
    LIMIT 1
  `;
  const executor = db(connection);
  const [result] = await executor.query(sql, [
    resolvedOwner.ownerType,
    resolvedOwner.userUniqueId,
  ]);

  if (result.length === 0) {
    throw new AppError("No balance record found", AppError.NOT_FOUND);
  }

  return result[0];
};

// create new balance by adding or deducting amount from current balance
const prepareAndCreateNewBalance = async ({
  amount,
  addOrDeduct,
  userUniqueId,
  ownerType,
  driverUniqueId,
  transactionUniqueId,
  transactionType,
  userBalanceCreatedBy,
  allowNegative = true,
}) => {
  const owner = resolvePaymentOwner({
    ownerType,
    userUniqueId,
    driverUniqueId,
  });

  //  validation to all incoming args
  if (
    amount === undefined ||
    amount === null ||
    !addOrDeduct ||
    !transactionUniqueId ||
    !transactionType
  ) {
    throw new AppError("All balance inputs are required", AppError.BAD_REQUEST);
  }

  let netBalance = 0;
  try {
    const currentBalance = await getDriverLastBalance(owner);
    logger.debug(
      "prepareAndCreateNewBalance ~ currentBalance:",
      currentBalance,
    );
    netBalance = Number(currentBalance?.netBalance || 0);
  } catch {
    // If no previous balance, netBalance remains 0
  }

  // Deductions are allowed to drive the net balance negative (debt): 0 or
  // insufficient balance does NOT block a deduction (e.g. a commission). The
  // resulting deficit is a driver/company debt against the platform.
  const newBalance =
    addOrDeduct === "add"
      ? netBalance + Number(amount)
      : netBalance - Number(amount);

  if (
    addOrDeduct === "deduct" &&
    !allowNegative &&
    newBalance < 0
  ) {
    throw new AppError(
      "Insufficient balance for this transfer",
      AppError.BAD_REQUEST,
    );
  }

  if (addOrDeduct === "add" && newBalance <= 0 && Number(amount) > 0) {
    throw new AppError(
      "User balance overflow or incorrect addition",
      AppError.BAD_REQUEST,
    );
  }

  const newNetBalanceData = {
    ownerType: owner.ownerType,
    userUniqueId: owner.userUniqueId,
    transactionType,
    transactionUniqueId,
    netBalance: newBalance,
    userBalanceCreatedBy,
  };
  return await createUserBalance(newNetBalanceData);
};

const createUserBalance = async (data, connection = null) => {
  logger.debug("createUserBalance ~ data:", data);
  const executor = db(connection);

  const owner = resolvePaymentOwner({
    ownerType: data?.ownerType,
    userUniqueId: data?.userUniqueId,
    driverUniqueId: data?.driverUniqueId,
  });

  // *CreatedBy keeps its FK to Users. A company id must never be written here;
  // company writes must pass the acting member's Users.userUniqueId.
  const userBalanceCreatedBy =
    data?.userBalanceCreatedBy ||
    (owner.ownerType === "DRIVER" ? owner.userUniqueId : null);
  if (!userBalanceCreatedBy) {
    throw new AppError(
      "userBalanceCreatedBy is required for company balances",
      AppError.BAD_REQUEST,
    );
  }

  // Verify existence of data transactionUniqueId in userBalance
  const transactionTime = currentDate();
  const sqlToGetData = `
    SELECT * FROM UserBalance 
    WHERE transactionUniqueId = ? AND transactionType = ? AND ownerType = ?
  `;
  const targetedTransactionType = data?.transactionType;
  // transactionUniqueId is the business transaction's OWN unique id (deposit,
  // commission, transfer, subscription, refund). A transaction may legitimately
  // produce several balance rows sharing that id: a "creation" row plus any
  // "reversal"/"adjustment" rows (e.g. deposit amount edits, delete reversals,
  // commission corrections). Only "creation" rows are deduped for idempotency
  // (double-approve, double-commission, double-refund must not double-write);
  // reversal/adjustment rows are always appended so the ledger keeps the full,
  // traceable lineage of that transaction.
  const [existingRecords] = await executor.query(sqlToGetData, [
    data.transactionUniqueId,
    targetedTransactionType,
    owner.ownerType,
  ]);

  const adjustmentType = data?.userBalanceAdjustmentType || "creation";
  if (targetedTransactionType === "Transfer") {
    // eslint-disable-next-line no-magic-numbers -- transfer matching requires both records
    if (existingRecords.length >= 2) {
      return existingRecords[0];
    }
  } else if (adjustmentType === "creation" && existingRecords.length > 0) {
    return existingRecords[0];
  }

  const sqlInsert = `
    INSERT INTO UserBalance (
      userBalanceUniqueId, userUniqueId, ownerType, transactionType, 
      transactionUniqueId, transactionTime, netBalance,
      userBalanceAdjustmentType, userBalanceCreatedBy, userBalanceCreatedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;
  const userBalanceUniqueId = uuidv4();
  const transactionType = data?.transactionType;
  const transactionUniqueId = data?.transactionUniqueId;
  const netBalance = data?.netBalance;
  const values = [
    userBalanceUniqueId,
    owner.userUniqueId,
    owner.ownerType,
    transactionType,
    transactionUniqueId,
    transactionTime,
    netBalance,
    adjustmentType,
    userBalanceCreatedBy,
    currentDate(),
  ];

  await executor.query(sqlInsert, values);

  return {
    userBalanceUniqueId,
    ownerType: owner.ownerType,
    userUniqueId: owner.userUniqueId,
    transactionType,
    transactionUniqueId,
    transactionTime,
    netBalance,
  };
};

module.exports = { createUserBalance, prepareAndCreateNewBalance };
