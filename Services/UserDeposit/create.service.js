"use strict";

const { pool } = require("../../Middleware/Database.config");
const { v4: uuidv4 } = require("uuid");
const { currentDate } = require("../../Utils/CurrentDate");

const {
  sendSocketIONotificationToAdmin,
} = require("../../Utils/Notifications");
const { getData } = require("../../CRUD/Read/ReadData");
const AppError = require("../../Utils/AppError");

const { transactionStorage } = require("../../Utils/TransactionContext");
const messageTypes = require("../../Utils/MessageTypes");
const {
  resolvePaymentOwner,
  assertOwnerExists,
} = require("../PaymentOwner.service");

// Create

// Create
const createUserDeposit = async (data) => {
  const {
    userDepositUniqueId: provideduserDepositUniqueId,
    userUniqueId,
    ownerType,
    driverUniqueId,
    depositAmount,
    depositSourceUniqueId,
    accountUniqueId,
    depositTime,
    depositURL,
    externalTransactionId,
    depositStatus,
    userDepositCreatedBy,
  } = data;

  const owner = resolvePaymentOwner({ ownerType, userUniqueId, driverUniqueId });

  // Use provided userDepositUniqueId if available, otherwise generate a new one
  const userDepositUniqueId = provideduserDepositUniqueId || uuidv4();
  const isAutomatic = depositStatus === "PENDING";

  // Check if required fields are provided
  if (!depositAmount || !depositSourceUniqueId) {
    throw new AppError("Missing required fields to create deposit", AppError.BAD_REQUEST);
  }

  // For manual deposits: accountUniqueId and depositTime are REQUIRED
  if (!isAutomatic) {
    if (!accountUniqueId) {
      throw new AppError(
        "accountUniqueId is required for manual deposits",
        AppError.BAD_REQUEST,
      );
    }
    if (!depositTime) {
      throw new AppError("depositTime is required for manual deposits", AppError.BAD_REQUEST);
    }
  }

  // Validate depositAmount
  if (isNaN(depositAmount) || depositAmount <= 0) {
    throw new AppError("Invalid deposit amount", AppError.BAD_REQUEST);
  }

  // Validate depositTime (required for manual, optional for automatic)
  if (depositTime && isNaN(new Date(depositTime).getTime())) {
    throw new AppError("Invalid deposit time", AppError.BAD_REQUEST);
  }
  // Validate depositURL
  if (depositURL && typeof depositURL !== "string") {
    throw new AppError("Invalid deposit URL", AppError.BAD_REQUEST);
  }
  // Validate externalTransactionId (SantimPay txnId / bank reference)
  if (
    externalTransactionId !== undefined &&
    externalTransactionId !== null &&
    (typeof externalTransactionId !== "string" ||
      externalTransactionId.length === 0 ||
      externalTransactionId.length > 255)
  ) {
    throw new AppError("Invalid external transaction ID", AppError.BAD_REQUEST);
  }
  // Validate depositSourceUniqueId
  if (
    typeof depositSourceUniqueId !== "string" ||
    depositSourceUniqueId.length === 0
  ) {
    throw new AppError("Invalid deposit source unique ID", AppError.BAD_REQUEST);
  }
  // Validate accountUniqueId
  if (
    accountUniqueId &&
    (typeof accountUniqueId !== "string" || accountUniqueId.length === 0)
  ) {
    throw new AppError("Invalid account unique ID", AppError.BAD_REQUEST);
  }

  // The owner must exist and, for companies, be approved.
  await assertOwnerExists(owner);

  // An external proof of payment may settle at most one deposit.
  if (externalTransactionId) {
    const [existingExternal] = await (transactionStorage.getStore() || pool).query(
      `SELECT userDepositUniqueId FROM UserDeposit
       WHERE externalTransactionId = ? LIMIT 1`,
      [externalTransactionId],
    );
    if (existingExternal.length > 0) {
      throw new AppError(
        "External transaction ID already exists",
        AppError.CONFLICT,
      );
    }
  }

  // check if depositURL existed before
  if (depositURL) {
    const existedURL = await getData({
      tableName: "UserDeposit",
      conditions: {
        depositURL: depositURL,
      },
    });
    if (existedURL?.length > 0) {
      return { message: "Deposit URL already exists", data: null };
      // throw new AppError("Deposit URL already exists", AppError.BAD_REQUEST);
    }
  }

  // Default depositStatus to "requested" for manual cases
  const finalDepositStatus = depositStatus || "requested";
  const finalAccountUniqueId = isAutomatic
    ? accountUniqueId || null
    : accountUniqueId;
  const finalDepositTime = isAutomatic
    ? depositTime || currentDate()
    : depositTime;

  // Prepare SQL query
  const sql = `
    INSERT INTO UserDeposit (
      userDepositUniqueId,
      userUniqueId,
      ownerType,
      depositAmount,
      depositSourceUniqueId,
      accountUniqueId,
      depositTime,
      depositURL,
      externalTransactionId,
      depositStatus,
      userDepositCreatedBy
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;
  const executor = transactionStorage.getStore() || pool;

  // *CreatedBy is a human actor with a FK to Users. A company must pass the
  // acting member; it must never fall back to companyUniqueId.
  const createdBy =
    userDepositCreatedBy ||
    (owner.ownerType === "DRIVER" ? owner.userUniqueId : null);
  if (!createdBy) {
    throw new AppError(
      "userDepositCreatedBy is required for company deposits",
      AppError.BAD_REQUEST,
    );
  }

  const [insertResult] = await executor.query(sql, [
    userDepositUniqueId,
    owner.userUniqueId,
    owner.ownerType,
    depositAmount,
    depositSourceUniqueId,
    finalAccountUniqueId,
    finalDepositTime,
    depositURL,
    externalTransactionId || null,
    finalDepositStatus,
    createdBy,
  ]);
  if (!insertResult.affectedRows) {
    throw new AppError("Failed to insert deposit data", AppError.INTERNAL_SERVER_ERROR);
  }

  // Fetch inserted row via consolidated getter
  const fullData = await getUserDeposit({
    userDepositUniqueId,
    ownerType: owner.ownerType,
    userUniqueId: owner.userUniqueId,
    limit: 1,
  });
  const result = Array.isArray(fullData?.data)
    ? fullData.data[0]
    : fullData?.data;
  sendSocketIONotificationToAdmin({
    message: {
      message:
        owner.ownerType === "COMPANY"
          ? "Deposit created by company"
          : "Deposit created by driver",
      messageType: messageTypes?.create_deposit_By_driver,
      data: result,
    },
  });
  return {
    message: "Deposit created successfully",
    data: result,
  };
};

// Removed specialized GET helpers in favor of consolidated getUserDeposit

module.exports = {
  createUserDeposit,
};

const { getUserDeposit } = require("./read.service");
