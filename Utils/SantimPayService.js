const axios = require("axios");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const logger = require("./logger");
const Config = require("./Config");
const { DOMAIN, HTTP_STATUS } = require("./Constants");
const { TIME } = require("../Utils/Constants");

// SantimPay signs notifyUrl callbacks with its own key (see Santimpay/ SDK).
// Default is the production public key from Santimpay/src/utils/constants.js.
// Override with SANTIMPAY_WEBHOOK_PUBLIC_KEY when SantimPay rotates keys or for tests.
const DEFAULT_SANTIMPAY_PUBLIC_KEY = `
-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEolRRlv+Mb6VLwSe1fPIL0O570Al2
jvTIJQdQVjj4z354gSJ3oBUI5JQXDW3pPSfqhCXyuqu3xsqJVapup3RpuA==
-----END PUBLIC KEY-----
`.trim();

const PRODUCTION_BASE_URL = "https://services.santimpay.com/api/v1/gateway";

// SantimPay's gateway sits behind Cloudflare bot protection. Requests that
// announce themselves with the default `axios/<version>` User-Agent are
// answered with a 403 HTML challenge instead of JSON, which made every status
// check fail and left cancelled payments stuck on PENDING. A descriptive UA
// plus an explicit JSON Accept keeps callers on the API path.
const SANTIMPAY_REQUEST_CONFIG = {
  headers: {
    Accept: "application/json",
    "Content-Type": "application/json",
    "User-Agent":
      "dynamics-transport-backend/1.0 (+https://app.dynamicsroute.tech)",
  },
  timeout: 20000,
};

/**
 * Formats a phone number for SantimPay requirements (+2519...).
 * @param {string} phoneNumber - The raw phone number string.
 * @returns {string|null} - The formatted phone number or null if invalid/empty.
 */
const formatPhoneNumberForSantim = (phoneNumber) => {
  if (!phoneNumber) {
    return null;
  }

  // Remove all non-digit characters
  let clean = phoneNumber.replace(/\D/g, "");

  // Handle various formats:
  // 0912345678 -> +251912345678
  // 251912345678 -> +251912345678
  // 912345678 -> +251912345678

  if (clean.startsWith("0")) {
    clean = clean.substring(1);
  }

  if (clean.startsWith("251")) {
    clean = clean.substring(DOMAIN.PHONE_COUNTRY_CODE_LENGTH);
  }

  // Ensure it's now a 9-digit number starting with 9 or 7 (Ethiopian mobile standards)
  if (clean.length === DOMAIN.PHONE_NUMBER_LENGTH) {
    return `+251${clean}`;
  }

  // If we can't reliably format it, return original cleaned string as a fallback but logged
  logger.warn("Could not reliably format phone number for SantimPay", {
    original: phoneNumber,
    cleaned: clean,
  });
  return `+${clean}`;
};

/**
 * Sign payload with ES256 algorithm
 */
function signES256(payload, privateKey) {
  // SantimPay requires the payload to be a stringified JSON object before signing
  const stringifiedPayload =
    typeof payload === "string" ? payload : JSON.stringify(payload);
  return jwt.sign(stringifiedPayload, privateKey, { algorithm: "ES256" });
}

function normalizePem(value) {
  if (!value || typeof value !== "string") {
    return "";
  }
  return value.replace(/[`"']/g, "").replace(/\\n/g, "\n").trim();
}

/**
 * Build the SantimPay client config.
 *
 * Signing (outbound requests) uses our merchant private key. Verifying
 * (inbound notifyUrl callbacks) uses SantimPay's public key — per the
 * Santimpay SDK: callbacks are ES256 JWTs signed by SantimPay. We also keep a
 * derived key from our private key as a backward-compatible fallback for
 * environments that still send self-signed webhooks.
 */
function getSantimPayClient() {
  const merchantId = Config.SANTIMPAY.MERCHANT_ID;
  const privateKey = Config.SANTIMPAY.PRIVATE_KEY;
  // Match the official SDK default (production) when no explicit base URL is set.
  const baseUrl = Config.SANTIMPAY.BASE_URL || PRODUCTION_BASE_URL;

  if (!merchantId || !privateKey) {
    throw new Error(
      "SANTIMPAY_MERCHANT_ID and SANTIMPAY_PRIVATE_KEY are required",
    );
  }

  const formattedPrivateKey = normalizePem(privateKey);

  // Backward-compatible fallback: older self-signed callbacks verify with the
  // public key derived from our own private key.
  let derivedPublicKey;
  try {
    derivedPublicKey = crypto.createPublicKey(formattedPrivateKey).export({
      type: "spki",
      format: "pem",
    });
  } catch (err) {
    logger.error("Failed to derive public key from SantimPay private key", {
      error: err.message,
    });
  }

  const webhookPublicKey =
    normalizePem(Config.SANTIMPAY.WEBHOOK_PUBLIC_KEY) ||
    DEFAULT_SANTIMPAY_PUBLIC_KEY;

  return {
    merchantId,
    privateKey: formattedPrivateKey,
    publicKey: webhookPublicKey,
    fallbackPublicKey: derivedPublicKey,
    baseUrl,
  };
}

/**
 * Generate signed token for initiate payment
 */
function generateSignedTokenForInitiatePayment(amount, reason, client) {
  const payload = {
    amount: parseFloat(amount),
    paymentReason: reason,
    merchantId: client.merchantId,
    generated: Math.floor(Date.now() / TIME.MILLISECONDS_PER_SECOND),
  };
  return signES256(payload, client.privateKey);
}

/**
 * Generate signed token for get transaction
 */
function generateSignedTokenForGetTransaction(id, client) {
  const time = Math.floor(Date.now() / TIME.MILLISECONDS_PER_SECOND);
  const payload = {
    id,
    merId: client.merchantId,
    generated: time,
  };
  return signES256(payload, client.privateKey);
}

// this is generate the payment url
async function generatePaymentUrl({
  id,
  amount,
  paymentReason,
  phoneNumber = "",
}) {
  try {
    const client = getSantimPayClient();
    const successRedirectUrl = Config.SANTIMPAY.SUCCESS_REDIRECT_URL;
    const failureRedirectUrl = Config.SANTIMPAY.FAILURE_REDIRECT_URL;
    const cancelRedirectUrl = Config.SANTIMPAY.CANCEL_REDIRECT_URL;
    const notifyUrl = Config.SANTIMPAY.WEBHOOK_URL;

    if (
      !successRedirectUrl ||
      !failureRedirectUrl ||
      !notifyUrl ||
      !cancelRedirectUrl
    ) {
      throw new Error(
        "SANTIMPAY_SUCCESS_REDIRECT_URL,SANTIMPAY_FAILURE_REDIRECT_URL,SANTIMPAY_CANCEL_REDIRECT_URL, and SANTIMPAY_WEBHOOK_URL are required",
      );
    }
    logger.debug("@client above token ", client);
    let token = null;
    try {
      token = generateSignedTokenForInitiatePayment(
        amount,
        paymentReason,
        client,
      );
    } catch (error) {
      logger.error("@Error generating token", {
        message: error.message,
        response: error?.response?.data,
        code: error.code,
      });
    }
    logger.debug("Generated Token:", token, "@client", client);
    const payload = {
      id,
      amount: parseFloat(amount),
      reason: paymentReason,
      merchantId: client.merchantId,
      signedToken: token,
      successRedirectUrl,
      failureRedirectUrl,
      notifyUrl,
      cancelRedirectUrl,
    };

    if (phoneNumber) {
      const formattedPhone = formatPhoneNumberForSantim(phoneNumber);
      if (formattedPhone) {
        payload.phoneNumber = formattedPhone;
      }
    }

    try {
      const response = await axios.post(
        `${client.baseUrl}/initiate-payment`,
        payload,
        SANTIMPAY_REQUEST_CONFIG,
      );

      if (response.status === HTTP_STATUS.OK && response.data.url) {
        return response.data.url;
      } else {
        throw new Error("Failed to initiate payment: Invalid response");
      }
    } catch (error) {
      logger.debug("@payload", payload);
      logger.error("@Error generating payment url /initiate-payment", {
        message: error.message,
        response: error?.response?.data,
        code: error.code,
      });
      const upstreamStatus = error?.response?.status;
      const upstream = error?.response?.data;
      if (
        typeof upstreamStatus === "number" &&
        upstreamStatus >= HTTP_STATUS.BAD_REQUEST &&
        upstreamStatus < HTTP_STATUS.INTERNAL_SERVER_ERROR
      ) {
        // Surface a client-facing reason when the gateway rejected the
        // request itself. Credential/config failures are not the driver's
        // fault, so report those as a safe temporary-unavailable error.
        const rawReason = [
          upstream?.Reason,
          upstream?.reason,
          upstream?.message,
        ].find((value) => typeof value === "string" && value.trim());
        const reason =
          rawReason && rawReason.length <= DOMAIN.MAX_UPSTREAM_REASON_LENGTH
            ? rawReason.trim()
            : null;
        const AppError = require("./AppError");
        if (
          reason &&
          /invalid\s*key|unauthori[sz]ed|forbidden|authentication|merchant/i.test(
            reason,
          )
        ) {
          throw new AppError(
            "SantimPay is temporarily unavailable. Please try again later.",
            HTTP_STATUS.BAD_GATEWAY,
          );
        }
        throw new AppError(
          reason
            ? `SantimPay rejected the payment request: ${reason}`
            : "SantimPay rejected the payment request",
          AppError.BAD_REQUEST,
        );
      }
      throw error;
    }
  } catch (error) {
    logger.error("@Error generating payment url", {
      message: error.message,
      response: error?.response?.data,
      code: error.code,
    });
    if (error?.response && error?.response?.data) {
      throw error?.response?.data;
    }
    throw error;
  }
}

async function checkTransactionStatus(id) {
  try {
    const client = getSantimPayClient();
    const token = generateSignedTokenForGetTransaction(id, client);

    const response = await axios.post(
      `${client.baseUrl}/fetch-transaction-status`,
      {
        id,
        merchantId: client.merchantId,
        signedToken: token,
        // Match the vendor SDK: ask for the full transaction payload so
        // totalAmount/currency/message are present for the reconciler.
        fullParams: true,
      },
      SANTIMPAY_REQUEST_CONFIG,
    );

    if (response.status === HTTP_STATUS.OK) {
      // A 200 carrying an HTML challenge would otherwise be treated as a
      // transaction object and produce a confusing "empty transaction" result.
      assertJsonResponse(response.data, response.status);
      return response.data;
    } else {
      throw new Error("Failed to check transaction status");
    }
  } catch (error) {
    const body = error?.response?.data;
    if (typeof body === "string") {
      // Never surface a raw HTML challenge page (Cloudflare/WAF) as the error;
      // it is unreadable in logs and hides the real cause.
      throw new Error(
        `SantimPay gateway returned a non-JSON response (HTTP ${error?.response?.status ?? "unknown"})`,
      );
    }
    if (body) {
      throw body;
    }
    throw error;
  }
}

function assertJsonResponse(data, status) {
  if (typeof data === "string" && data.trimStart().startsWith("<")) {
    throw new Error(
      `SantimPay gateway returned a non-JSON response (HTTP ${status})`,
    );
  }
}

function parseBody(body) {
  if (typeof body === "string") {
    try {
      return JSON.parse(body);
    } catch {
      return null;
    }
  }
  return body && typeof body === "object" ? body : null;
}

function payloadMatchesBody(payload, body) {
  const parsedBody = parseBody(body);
  if (!parsedBody) {
    return false;
  }
  // The signed payload must agree with every body field we receive (anti-tamper).
  // We also accept the known Status/status casing used by SantimPay callbacks.
  return Object.keys(parsedBody).every((key) => {
    if (JSON.stringify(parsedBody[key]) === JSON.stringify(payload[key])) {
      return true;
    }
    if (
      key === "Status" &&
      JSON.stringify(parsedBody[key]) === JSON.stringify(payload.status)
    ) {
      return true;
    }
    if (
      key === "status" &&
      JSON.stringify(parsedBody[key]) === JSON.stringify(payload.Status)
    ) {
      return true;
    }
    return false;
  });
}

function verifyWithKey(token, publicKey) {
  const decoded = jwt.verify(token, publicKey, { algorithms: ["ES256"] });
  return typeof decoded === "string" ? JSON.parse(decoded) : decoded;
}

/**
 * Verifies the SantimPay webhook signed-token.
 *
 * Aligns with Santimpay SDK (Santimpay/src/index.js): the callback is an ES256
 * JWT signed by SantimPay (its public key), and the signed payload must match the
 * body and belong to this merchant. A derived-key fallback keeps existing
 * self-signed/test environments working.
 *
 * @param {string} token - The Signed-Token from header.
 * @param {Object} body - The webhook POST body.
 * @returns {boolean} - True if valid, false otherwise.
 */
function verifyWebhookToken(token, body) {
  try {
    const client = getSantimPayClient();
    const candidates = [client.publicKey, client.fallbackPublicKey].filter(
      (key, index, arr) => key && arr.indexOf(key) === index,
    );
    if (candidates.length === 0) {
      logger.error("Public key not available for webhook verification");
      return false;
    }

    let payload = null;
    for (const key of candidates) {
      try {
        payload = verifyWithKey(token, key);
        break;
      } catch {
        // try next candidate key
      }
    }
    if (!payload) {
      throw new Error("signature verification failed");
    }

    if (!payloadMatchesBody(payload, body)) {
      logger.warn("Webhook token payload does not match body", { body });
      return false;
    }

    const merchantId = payload.merId || payload.merchantId;
    if (merchantId && merchantId !== client.merchantId) {
      logger.warn("SantimPay webhook merchant mismatch", { merchantId });
      return false;
    }

    return true;
  } catch (error) {
    logger.error("Webhook token verification failed", { error: error.message });
    return false;
  }
}

module.exports = {
  generatePaymentUrl,
  checkTransactionStatus,
  verifyWebhookToken,
  getSantimPayClient, // Exported for testing
  generateSignedTokenForInitiatePayment, // Exported for use in other services
  signES256, // Exported for testing
};
