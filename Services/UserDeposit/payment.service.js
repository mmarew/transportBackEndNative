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
 * Shared shape for a gateway-initiated (hosted checkout) deposit.
 *
 * Both gateways follow the same contract: the deposit unique id is generated up
 * front (the gateway uses it as its own reference), the checkout session is
 * created, and then the PENDING UserDeposit row is inserted exactly once with
 * the final checkout URL. There is no placeholder URL and no follow-up UPDATE.
 *
 * Note the ordering is deliberate: the row only exists once the gateway has
 * accepted the request. A gateway failure rolls back the surrounding
 * transaction, so it cannot leave an orphan PENDING deposit behind.
 */
const ensureGatewayDepositSource = async ({
  sourceKey,
  sourceLabel,
  owner,
  userDepositCreatedBy,
}) => {
  const { createDepositSource } = require("../DepositSource.service");

  // The deposit source is a lookup row, created on first use.
  const depositSourceResult = await createDepositSource({
    sourceKey,
    sourceLabel,
    user: {
      // This column stays a FK to Users, so use the human actor.
      userUniqueId:
        userDepositCreatedBy ||
        (owner.ownerType === "DRIVER" ? owner.userUniqueId : null),
    },
  });

  const depositSourceUniqueId = depositSourceResult?.data
    ? depositSourceResult.data.depositSourceUniqueId
    : depositSourceResult.depositSourceUniqueId;
  if (!depositSourceUniqueId) {
    throw new AppError(
      "Failed to get deposit source",
      AppError.INTERNAL_SERVER_ERROR,
    );
  }

  return depositSourceUniqueId;
};

/**
 * Insert the gateway deposit with its final checkout URL in a single write.
 */
const createGatewayDeposit = async ({
  userDepositUniqueId,
  owner,
  depositAmount,
  depositSourceUniqueId,
  depositURL,
  userDepositCreatedBy,
}) =>
  createUserDeposit({
    userDepositUniqueId,
    userUniqueId: owner.userUniqueId,
    ownerType: owner.ownerType,
    depositAmount: parseFloat(depositAmount),
    depositSourceUniqueId,
    depositURL,
    depositStatus: "PENDING",
    userDepositCreatedBy,
  });

const buildPaymentReason = (owner, depositAmount) =>
  owner.ownerType === "COMPANY"
    ? `Company Deposit - ${depositAmount} ETB`
    : `Driver Deposit - ${depositAmount} ETB`;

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

  const owner = resolvePaymentOwner({
    ownerType,
    userUniqueId,
    driverUniqueId,
  });

  const depositSourceUniqueId = await ensureGatewayDepositSource({
    sourceKey: "santimpay",
    sourceLabel: "SantimPay Automatic Payment",
    owner,
    userDepositCreatedBy,
  });

  // The gateway signs our deposit id into the checkout token, so generate it
  // before the call; the row itself is written afterwards.
  const userDepositUniqueId = uuidv4();

  // 4. Generate SantimPay payment URL
  const paymentUrl = await generatePaymentUrl({
    id: userDepositUniqueId,
    amount: parseFloat(depositAmount),
    paymentReason: buildPaymentReason(owner, depositAmount),
    phoneNumber: phoneNumber,
  });

  // Persist the deposit with the final checkout URL in one write. The webhook
  // stores the gateway txnId in externalTransactionId later.
  await createGatewayDeposit({
    userDepositUniqueId,
    owner,
    depositAmount,
    depositSourceUniqueId,
    depositURL: paymentUrl,
    userDepositCreatedBy,
  });

  return {
    userDepositUniqueId,
    paymentUrl,
    depositAmount: parseFloat(depositAmount),
    status: "PENDING",
  };
};

/**
 * Initiates a hosted-checkout payment through YagoutPay.
 *
 * Same contract as SantimPay:
 * 1. Ensure the "yagoutpay" deposit source exists.
 * 2. Generate our deposit id and use it as the gateway `requestId` when
 *    creating the checkout session.
 * 3. Insert the PENDING deposit with the returned `checkoutUrl` in one write.
 * 4. Return `paymentUrl` for the app to open in a WebView.
 *
 * The webhook (not the redirect) settles the deposit, because a redirect is
 * only a hint that the customer came back.
 *
 * @param {Object} params - see initiateSantimPayPaymentService.
 * @returns {Promise<Object>} - { userDepositUniqueId, sessionId, paymentUrl,
 *   depositAmount, status, expiresAt }.
 */
const initiateYagoutPayPaymentService = async ({
  userUniqueId,
  ownerType,
  driverUniqueId,
  depositAmount,
  phoneNumber = "",
  description,
  userDepositCreatedBy,
}) => {
  const { createCheckoutSession } = require("../../Utils/YagoutPayService");
  const owner = resolvePaymentOwner({
    ownerType,
    userUniqueId,
    driverUniqueId,
  });

  const depositSourceUniqueId = await ensureGatewayDepositSource({
    sourceKey: "yagoutpay",
    sourceLabel: "YagoutPay Automatic Payment",
    owner,
    userDepositCreatedBy,
  });

  // The gateway uses our deposit id as its requestId, so generate it first and
  // write the deposit with the returned checkout URL in one insert.
  const userDepositUniqueId = uuidv4();

  const session = await createCheckoutSession({
    requestId: userDepositUniqueId,
    amount: parseFloat(depositAmount),
    description: description || buildPaymentReason(owner, depositAmount),
    customerPhone: phoneNumber,
  });

  await createGatewayDeposit({
    userDepositUniqueId,
    owner,
    depositAmount,
    depositSourceUniqueId,
    depositURL: session.checkoutUrl,
    userDepositCreatedBy,
  });

  return {
    userDepositUniqueId,
    sessionId: session.sessionId || null,
    paymentUrl: session.checkoutUrl,
    depositAmount: parseFloat(depositAmount),
    status: "PENDING",
    expiresAt: session.expiresAt || null,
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

/**
 * Applies a verified gateway result to a deposit.
 *
 * Shared by every gateway so the money rules live in one place:
 * - lock the deposit row (duplicate/parallel deliveries serialize here);
 * - never touch a COMPLETED deposit again;
 * - only PENDING/FAILED deposits are eligible (manual deposits are excluded);
 * - compare the gateway amount/currency against the stored amount in integer
 *   cents and never credit on mismatch;
 * - transition conditionally, then credit UserBalance with the stored amount.
 *
 * @param {Object} params
 * @param {string} params.depositUniqueId - UserDeposit.userDepositUniqueId.
 * @param {string} params.externalTransactionId - Gateway reference stored in
 *   UserDeposit.externalTransactionId once the deposit is settled.
 * @param {string} params.status - Gateway status (e.g. COMPLETED, FAILED).
 * @param {number|string} [params.amount] - Gateway-reported amount.
 * @param {string} [params.currency] - Gateway-reported currency.
 * @param {string} [params.message] - Gateway message for the audit trail.
 * @param {string} [params.paymentVia] - Gateway/method label.
 * @param {string} params.gatewayName - Human gateway name, for logs/reasons.
 */
const applyGatewayResultToDeposit = async ({
  depositUniqueId,
  externalTransactionId,
  status,
  amount,
  currency,
  message,
  paymentVia,
  gatewayName,
}) => {
  // Use the request transaction so the status update and the balance credit
  // commit or roll back together.
  const executor = transactionStorage.getStore() || pool;

  // Lock the row for the whole decision. Concurrent/duplicate deliveries
  // serialize here, and the second one sees the committed terminal status.
  const [rows] = await executor.query(
    `SELECT * FROM UserDeposit
     WHERE userDepositUniqueId = ? AND userDepositDeletedAt IS NULL
     FOR UPDATE`,
    [depositUniqueId],
  );
  const deposit = rows[0] || null;
  if (!deposit) {
    throw new AppError(
      `Deposit not found for userDepositUniqueId: ${depositUniqueId}`,
      AppError.NOT_FOUND,
    );
  }

  const currentStatus = String(deposit.depositStatus || "").toUpperCase();
  const normalizedStatus = String(status).toUpperCase();

  // Idempotent acknowledgement: never credit or extend a completed deposit.
  if (currentStatus === "COMPLETED") {
    if (
      deposit.externalTransactionId &&
      deposit.externalTransactionId !== externalTransactionId
    ) {
      logger.warn(
        `${gatewayName} webhook reference mismatch on completed deposit`,
        {
          userDepositUniqueId: depositUniqueId,
          storedTransactionId: deposit.externalTransactionId,
          incomingTransactionId: externalTransactionId,
        },
      );
    }
    return {
      userDepositUniqueId: depositUniqueId,
      txnId: externalTransactionId,
      sessionId: externalTransactionId,
      status: "COMPLETED",
      updated: false,
      message: "Webhook already processed",
    };
  }

  // Only gateway-initiated deposits are eligible. Manual deposits use
  // requested/approved/rejected and must never be completed by a webhook.
  if (!["PENDING", "FAILED"].includes(currentStatus)) {
    return {
      userDepositUniqueId: depositUniqueId,
      txnId: externalTransactionId,
      status: deposit.depositStatus,
      updated: false,
      message: `Deposit is not eligible for ${gatewayName} webhook updates`,
    };
  }

  let newStatus;
  switch (normalizedStatus) {
    case "COMPLETED":
      newStatus = "COMPLETED";
      break;
    case "FAILED":
    case "DECLINED":
    case "CANCELLED":
    case "CANCELED":
    case "EXPIRED":
    case "REVERSED":
      newStatus = "FAILED";
      break;
    case "PENDING":
      newStatus = "PENDING";
      break;
    default:
      return {
        userDepositUniqueId: depositUniqueId,
        txnId: externalTransactionId,
        status: deposit.depositStatus,
        updated: false,
        message: `Unrecognized ${gatewayName} status`,
      };
  }

  // A failure event for an already-failed deposit is a terminal no-op.
  if (currentStatus === "FAILED" && newStatus !== "COMPLETED") {
    return {
      userDepositUniqueId: depositUniqueId,
      txnId: externalTransactionId,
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

  const webhookCurrency = currency;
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
        externalTransactionId,
        currentDate(),
        failureReason,
        depositUniqueId,
        deposit.depositStatus,
      ],
    );
    logger.warn(`${gatewayName} webhook amount/currency mismatch`, {
      userDepositUniqueId: depositUniqueId,
      txnId: externalTransactionId,
      amountMatched: amountMatches,
      currencyMatched: currencyMatches,
    });
    return {
      userDepositUniqueId: depositUniqueId,
      txnId: externalTransactionId,
      status: "FAILED",
      updated: mismatchResult.affectedRows === 1,
      reason: "AMOUNT_MISMATCH",
      userUniqueId: deposit.userUniqueId,
      ownerType: deposit.ownerType,
    };
  }

  const reasonData = {
    reason: message || `Payment via ${paymentVia || gatewayName}`,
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
      externalTransactionId,
      currentDate(),
      reasonMessage,
      depositUniqueId,
      deposit.depositStatus,
    ],
  );

  if (updateResult.affectedRows === 0) {
    return {
      userDepositUniqueId: depositUniqueId,
      txnId: externalTransactionId,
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
      transactionUniqueId: depositUniqueId,
      userBalanceCreatedBy: balanceCreatedBy,
    });
  }

  return {
    userDepositUniqueId: depositUniqueId,
    txnId: externalTransactionId,
    status: newStatus,
    updated: true,
    userUniqueId: deposit.userUniqueId,
    ownerType: deposit.ownerType,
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

  const { txnId, thirdPartyId, Status, amount, totalAmount, paymentVia, message } =
    webhookData;
  if (!txnId || !thirdPartyId || !Status) {
    throw new AppError(
      "Missing required webhook fields: txnId, thirdPartyId, or status",
      AppError.BAD_REQUEST,
    );
  }

  // SantimPay reports `amount` net of its commission and `totalAmount` gross.
  // Our deposit row stores the gross amount the payer was charged, so a
  // completed callback must be checked against `totalAmount`; comparing the net
  // `amount` would mark every real payment FAILED with AMOUNT_MISMATCH. Fall
  // back to `amount` for gateways/tests that only send one field.
  const grossAmount =
    totalAmount !== undefined && totalAmount !== null && totalAmount !== ""
      ? totalAmount
      : amount;

  return applyGatewayResultToDeposit({
    depositUniqueId: thirdPartyId,
    externalTransactionId: txnId,
    status: Status,
    amount: grossAmount,
    currency: webhookData.currency ?? webhookData.Currency,
    message,
    paymentVia,
    gatewayName: "SantimPay",
  });
};

// YagoutPay event types → the shared deposit status machine.
const YAGOUTPAY_EVENT_STATUS = {
  "payment.succeeded": "COMPLETED",
  "checkout.completed": "COMPLETED",
  "payment.failed": "FAILED",
  "checkout.cancelled": "FAILED",
  "payment.pending": "PENDING",
};

const YAGOUTPAY_SESSION_STATUS = {
  completed: "COMPLETED",
  pending: "PENDING",
  open: "PENDING",
  failed: "FAILED",
  expired: "FAILED",
  cancelled: "FAILED",
};

/**
 * Handles a YagoutPay webhook delivery.
 *
 * Security rules:
 * - the HMAC is verified over the exact raw body before anything is parsed;
 * - the signed body is the only source of `requestId`, so a forged deposit id
 *   cannot be injected through a re-serialized object;
 * - when the event claims a completed payment, the session status is read back
 *   from the API (the docs' "webhooks wake you, status confirms you" rule). A
 *   contradictory status blocks the credit; a transport failure does not, the
 *   signed event is still authoritative.
 *
 * @param {Object} params
 * @param {string|Buffer} params.rawBody - exact request body bytes.
 * @param {string} params.signatureHeader - X-YagoutPay-Signature.
 */
const handleYagoutPayWebhookService = async ({ rawBody, signatureHeader }) => {
  const {
    getYagoutPayConfig,
    verifyWebhookSignature,
    getCheckoutSessionByRequestId,
  } = require("../../Utils/YagoutPayService");

  const config = getYagoutPayConfig();
  const verification = verifyWebhookSignature(
    rawBody,
    signatureHeader,
    config.webhookSecret,
  );
  if (!verification.valid) {
    logger.warn("YagoutPay webhook rejected", { reason: verification.reason });
    throw new AppError("Invalid webhook signature", AppError.UNAUTHORIZED);
  }

  let event;
  try {
    event = JSON.parse(
      Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : String(rawBody),
    );
  } catch {
    throw new AppError("Invalid webhook payload", AppError.BAD_REQUEST);
  }

  const eventType = String(event?.type || "").toLowerCase();
  const data = event?.data || {};
  const requestId = data.requestId;

  let status = YAGOUTPAY_EVENT_STATUS[eventType];
  if (!status && data.status) {
    status = YAGOUTPAY_SESSION_STATUS[String(data.status).toLowerCase()];
  }

  // Refunds, disputes and B2C events are not deposit settlements.
  if (!status || !requestId) {
    return {
      userDepositUniqueId: requestId || null,
      eventType,
      status: null,
      updated: false,
      message: "Event does not settle a deposit",
    };
  }

  if (status === "COMPLETED") {
    try {
      const session = await getCheckoutSessionByRequestId(requestId);
      const confirmed =
        YAGOUTPAY_SESSION_STATUS[String(session?.status || "").toLowerCase()];
      if (confirmed && confirmed !== "COMPLETED") {
        logger.warn("YagoutPay status check contradicts the webhook", {
          userDepositUniqueId: requestId,
          eventType,
          sessionStatus: session?.status,
        });
        return {
          userDepositUniqueId: requestId,
          eventType,
          status: confirmed,
          updated: false,
          message: "Gateway status does not confirm the payment yet",
        };
      }
    } catch (error) {
      // Never block a correctly signed success on a status-API hiccup.
      logger.warn("YagoutPay status confirmation failed; using signed event", {
        userDepositUniqueId: requestId,
        error: error?.message,
      });
    }
  }

  const result = await applyGatewayResultToDeposit({
    depositUniqueId: requestId,
    externalTransactionId: data.sessionId || event.id || null,
    status,
    amount: data.amount,
    currency: data.currency,
    message: data.message || data.description,
    paymentVia: data.paymentMethod,
    gatewayName: "YagoutPay",
  });

  return { ...result, eventType };
};

module.exports = {
  initiateSantimPayPaymentService,
  initiateYagoutPayPaymentService,
  getSignedTokenService,
  handleSantimPayWebhookService,
  handleYagoutPayWebhookService,
  // Exported for the status reconciler: a polled terminal result must go
  // through the same lock/amount/balance rules as the webhook.
  applyGatewayResultToDeposit,
};

const { createUserDeposit } = require("./create.service");
