"use strict";

const { pool } = require("../../Middleware/Database.config");
const { v4: uuidv4 } = require("uuid");
const { currentDate } = require("../../Utils/CurrentDate");
const {
  prepareAndCreateNewBalance,
} = require("../UserBalance.service/UserBalance.post.service");
const { transactionStorage } = require("../../Utils/TransactionContext");
const logger = require("../../Utils/logger");
const { DOMAIN } = require("../../Utils/Constants");
const { resolvePaymentOwner } = require("../PaymentOwner.service");

const AppError = require("../../Utils/AppError");

// Create

/**
 * Initiates a payment process using the SantimPay service.
 *
 * This service function:
 * 1. Ensures the "santimpay" deposit source exists.
 * 2. Creates a pending deposit record in the local database.
 * 3. Generates a signed payment URL from SantimPay using ES256 algorithm.
 * 4. Returns the payment URL for the client to redirect the user.
 *
 * @param {Object} params - The initialization parameters.
 * @param {string} params.userUniqueId - Users.userUniqueId or TransportCompany.companyUniqueId.
 * @param {string} params.ownerType - 'DRIVER' or 'COMPANY'.
 * @param {string} [params.driverUniqueId] - Deprecated driver alias.
 * @param {number|string} params.depositAmount - The amount to deposit in ETB.
 * @param {string} [params.phoneNumber=""] - Optional phone number for the payment gateway.
 * @param {string} [params.userDepositCreatedBy] - Acting human Users.userUniqueId.
 * @returns {Promise<Object>} - An object containing the transaction ID, payment URL, amount, and status.
 * @throws {AppError} - If deposit source creation fails or payment initiation fails.
 */
const initiateSantimPayPaymentService = async ({
  userUniqueId,
  ownerType,
  driverUniqueId,
  depositAmount,
  phoneNumber = "",
  userDepositCreatedBy,
}) => {
  const { generatePaymentUrl } = require("../../Utils/SantimPayService");
  const { createDepositSource } = require("../DepositSource.service");
  const owner = resolvePaymentOwner({ ownerType, userUniqueId, driverUniqueId });

  // 1. Get or create SantimPay deposit source
  // Note: createDepositSource should also be refactored, assuming it might return older format for now
  // but if it's already refactored it would throw or return data.
  // Checking typical pattern:
  const depositSourceResult = await createDepositSource({
    sourceKey: "santimpay",
    sourceLabel: "SantimPay Automatic Payment",
    user: {
      // This column stays a FK to Users, so use the human actor.
      userUniqueId:
        userDepositCreatedBy ||
        (owner.ownerType === "DRIVER" ? owner.userUniqueId : null),
    },
  });

  // Handle older format if still exists, but transition to data directly
  const depositSourceUniqueId = depositSourceResult?.data
    ? depositSourceResult.data.depositSourceUniqueId
    : depositSourceResult.depositSourceUniqueId;
  if (!depositSourceUniqueId) {
    throw new AppError(
      "Failed to get deposit source",
      AppError.INTERNAL_SERVER_ERROR,
    );
  }
  const userDepositUniqueId = uuidv4();
  const paymentReason =
    owner.ownerType === "COMPANY"
      ? `Company Deposit - ${depositAmount} ETB`
      : `Driver Deposit - ${depositAmount} ETB`;
  // Placeholder required because UserDeposit.depositURL is NOT NULL. It is
  // replaced with the real checkout URL immediately after the gateway call.
  const depositURL = userDepositUniqueId;
  const depositData = {
    userDepositUniqueId,
    userUniqueId: owner.userUniqueId,
    ownerType: owner.ownerType,
    depositAmount: parseFloat(depositAmount),
    depositSourceUniqueId,
    depositURL,
    depositStatus: "PENDING",
    userDepositCreatedBy,
  };
  await createUserDeposit(depositData);

  // 4. Generate SantimPay payment URL
  const paymentUrl = await generatePaymentUrl({
    id: userDepositUniqueId,
    amount: parseFloat(depositAmount),
    paymentReason: paymentReason,
    phoneNumber: phoneNumber,
  });

  // Persist the checkout URL as the deposit's original reference. The webhook
  // stores the gateway txnId in externalTransactionId instead of overwriting
  // this value.
  const executor = transactionStorage.getStore() || pool;
  await executor.query(
    `UPDATE UserDeposit SET depositURL = ? WHERE userDepositUniqueId = ?`,
    [paymentUrl, userDepositUniqueId],
  );

  return {
    userDepositUniqueId,
    paymentUrl,
    depositAmount: parseFloat(depositAmount),
    status: "PENDING",
  };
};

/**
 * Generates a signed token for SantimPay checkout.
 *
 * @param {Object} params - The parameters.
 * @param {number|string} params.depositAmount - The amount to deposit.
 * @param {string} [params.reason] - Optional reason for payment.
 * @returns {Promise<Object>} - Object containing the signed token.
 */

/**
 * Generates a signed token for SantimPay checkout.
 *
 * @param {Object} params - The parameters.
 * @param {number|string} params.depositAmount - The amount to deposit.
 * @param {string} [params.reason] - Optional reason for payment.
 * @returns {Promise<Object>} - Object containing the signed token.
 */
const getSignedTokenService = async ({ depositAmount, reason }) => {
  const {
    getSantimPayClient,
    generateSignedTokenForInitiatePayment,
  } = require("../../Utils/SantimPayService");
  const client = getSantimPayClient();
  const paymentReason = reason || `Platform Deposit - ${depositAmount} ETB`;
  const token = generateSignedTokenForInitiatePayment(
    depositAmount,
    paymentReason,
    client,
  );
  return {
    signedToken: token,
    merchantId: client.merchantId,
    amount: parseFloat(depositAmount),
    reason: paymentReason,
  };
};

const handleSantimPayWebhookService = async ({ webhookData, signedToken }) => {
  const { verifyWebhookToken } = require("../../Utils/SantimPayService");

  // 1. Verify the webhook token for security
  if (!signedToken) {
    throw new AppError("Missing Signed-Token header", AppError.UNAUTHORIZED);
  }
  if (!verifyWebhookToken(signedToken, webhookData)) {
    throw new AppError("Invalid webhook signature", AppError.UNAUTHORIZED);
  }

  const { txnId, thirdPartyId, Status, amount, paymentVia, message } =
    webhookData;
  if (!txnId || !thirdPartyId || !Status) {
    throw new AppError(
      "Missing required webhook fields: txnId, thirdPartyId, or status",
      AppError.BAD_REQUEST,
    );
  }

  // Use the request transaction so the status update and the balance credit
  // commit or roll back together.
  const executor = transactionStorage.getStore() || pool;

  // Lock the row for the whole decision. Concurrent/duplicate deliveries
  // serialize here, and the second one sees the committed terminal status.
  const [rows] = await executor.query(
    `SELECT * FROM UserDeposit
     WHERE userDepositUniqueId = ? AND userDepositDeletedAt IS NULL
     FOR UPDATE`,
    [thirdPartyId],
  );
  const deposit = rows[0] || null;
  if (!deposit) {
    throw new AppError(
      `Deposit not found for userDepositUniqueId: ${thirdPartyId}`,
      AppError.NOT_FOUND,
    );
  }

  const currentStatus = String(deposit.depositStatus || "").toUpperCase();
  const normalizedStatus = String(Status).toUpperCase();

  // Idempotent acknowledgement: never credit or extend a completed deposit.
  if (currentStatus === "COMPLETED") {
    if (
      deposit.externalTransactionId &&
      deposit.externalTransactionId !== txnId
    ) {
      logger.warn("SantimPay webhook txnId mismatch on completed deposit", {
        userDepositUniqueId: thirdPartyId,
        storedTransactionId: deposit.externalTransactionId,
        incomingTransactionId: txnId,
      });
    }
    return {
      userDepositUniqueId: thirdPartyId,
      txnId,
      status: "COMPLETED",
      updated: false,
      message: "Webhook already processed",
    };
  }

  // Only SantimPay-initiated deposits are eligible. Manual deposits use
  // requested/approved/rejected and must never be completed by a webhook.
  if (!["PENDING", "FAILED"].includes(currentStatus)) {
    return {
      userDepositUniqueId: thirdPartyId,
      txnId,
      status: deposit.depositStatus,
      updated: false,
      message: "Deposit is not eligible for SantimPay webhook updates",
    };
  }

  let newStatus;
  switch (normalizedStatus) {
    case "COMPLETED":
      newStatus = "COMPLETED";
      break;
    case "FAILED":
    case "DECLINED":
      newStatus = "FAILED";
      break;
    case "PENDING":
      newStatus = "PENDING";
      break;
    default:
      return {
        userDepositUniqueId: thirdPartyId,
        txnId,
        status: deposit.depositStatus,
        updated: false,
        message: "Unrecognized SantimPay status",
      };
  }

  // A failure event for an already-failed deposit is a terminal no-op.
  if (currentStatus === "FAILED" && newStatus !== "COMPLETED") {
    return {
      userDepositUniqueId: thirdPartyId,
      txnId,
      status: currentStatus,
      updated: false,
      message: "Deposit already failed",
    };
  }

  // 2. Never trust the webhook amount or currency for crediting. Compare in
  // integer cents against the amount stored when the deposit was created.
  const amountProvided =
    amount !== undefined && amount !== null && amount !== "";
  const expectedCents = Math.round(
    Number(deposit.depositAmount) * DOMAIN.CENTS_PER_CURRENCY_UNIT,
  );
  const receivedCents = Math.round(
    Number(amount) * DOMAIN.CENTS_PER_CURRENCY_UNIT,
  );
  const amountMatches =
    amountProvided &&
    Number.isFinite(expectedCents) &&
    Number.isFinite(receivedCents) &&
    expectedCents === receivedCents;

  const webhookCurrency = webhookData.currency ?? webhookData.Currency;
  const currencyMatches =
    webhookCurrency === undefined ||
    webhookCurrency === null ||
    String(webhookCurrency).trim().toUpperCase() === "ETB";

  const verificationFailed =
    newStatus === "COMPLETED" && (!amountMatches || !currencyMatches);

  if (verificationFailed) {
    const failureReason = JSON.stringify({
      reason: "Payment verification failed: amount or currency mismatch",
      paymentVia: paymentVia || null,
    });
    const [mismatchResult] = await executor.query(
      `UPDATE UserDeposit
       SET depositStatus = 'FAILED',
           externalTransactionId = ?,
           depositTime = ?,
           acceptRejectReason = ?
       WHERE userDepositUniqueId = ? AND depositStatus = ?`,
      [
        txnId,
        currentDate(),
        failureReason,
        thirdPartyId,
        deposit.depositStatus,
      ],
    );
    logger.warn("SantimPay webhook amount/currency mismatch", {
      userDepositUniqueId: thirdPartyId,
      txnId,
      amountMatched: amountMatches,
      currencyMatched: currencyMatches,
    });
    return {
      userDepositUniqueId: thirdPartyId,
      txnId,
      status: "FAILED",
      updated: mismatchResult.affectedRows === 1,
      reason: "AMOUNT_MISMATCH",
    };
  }

  const reasonData = {
    reason: message || `Payment via ${paymentVia || "SantimPay"}`,
    paymentVia: paymentVia || null,
  };
  const reasonMessage = JSON.stringify(reasonData);

  // Conditional transition: only the status read under the lock can move.
  // depositURL is intentionally left untouched; the gateway reference lives
  // in externalTransactionId from now on.
  const [updateResult] = await executor.query(
    `UPDATE UserDeposit
     SET depositStatus = ?,
         externalTransactionId = ?,
         depositTime = ?,
         acceptRejectReason = ?
     WHERE userDepositUniqueId = ? AND depositStatus = ?`,
    [
      newStatus,
      txnId,
      currentDate(),
      reasonMessage,
      thirdPartyId,
      deposit.depositStatus,
    ],
  );

  if (updateResult.affectedRows === 0) {
    return {
      userDepositUniqueId: thirdPartyId,
      txnId,
      status: deposit.depositStatus,
      updated: false,
      message: "Webhook already applied",
    };
  }

  if (newStatus === "COMPLETED") {
    // Credit the stored amount, which was verified above. The ledger also
    // dedupes creation rows by transactionUniqueId as a second guard.
    // *CreatedBy must be a Users row: for a company this is the member who
    // initiated the deposit, never companyUniqueId.
    const balanceOwnerType = deposit.ownerType || "DRIVER";
    const balanceCreatedBy =
      deposit.userDepositCreatedBy ||
      (balanceOwnerType === "DRIVER" ? deposit.userUniqueId : null);
    await prepareAndCreateNewBalance({
      addOrDeduct: "add",
      amount: expectedCents / DOMAIN.CENTS_PER_CURRENCY_UNIT,
      userUniqueId: deposit.userUniqueId,
      ownerType: balanceOwnerType,
      transactionType: "Deposit",
      transactionUniqueId: thirdPartyId,
      userBalanceCreatedBy: balanceCreatedBy,
    });
  }

  return {
    userDepositUniqueId: thirdPartyId,
    txnId,
    status: newStatus,
    updated: true,
  };
};

module.exports = {
  initiateSantimPayPaymentService,
  getSignedTokenService,
  handleSantimPayWebhookService,
};

const { createUserDeposit } = require("./create.service");
