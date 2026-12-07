"use strict";

const axios = require("axios");
const crypto = require("crypto");
const logger = require("./logger");
const Config = require("./Config");
const AppError = require("./AppError");
const { DOMAIN, HTTP_STATUS } = require("./Constants");

// Live gateway. Sandbox is the same host under /api/sandbox/v1 and is selected
// purely by YAGOUTPAY_BASE_URL, exactly like the Postman environment does.
const LIVE_BASE_URL = "https://portal.yagoutpay.com/api/v1";
const DEFAULT_TIMEOUT_MS = 15000;
// Refresh a little before the server-side expiry so an in-flight call never
// starts with a token that expires mid-request.
const TOKEN_SAFETY_MS = 60 * 1000;
// Reject webhook deliveries whose timestamp is further than this from now.
const WEBHOOK_MAX_AGE_SECONDS = 5 * 60;

// Access tokens are short-lived (1 hour) and rate-limited per client, so they
// are cached in-process instead of being minted per checkout.
let tokenCache = { baseUrl: null, accessToken: null, expiresAtMs: 0 };

function getYagoutPayConfig() {
  const clientId = Config.YAGOUTPAY.CLIENT_ID;
  const clientSecret = Config.YAGOUTPAY.CLIENT_SECRET;
  const baseUrl = (
    Config.YAGOUTPAY.BASE_URL || LIVE_BASE_URL
  ).replace(/\/+$/, "");

  if (!clientId || !clientSecret) {
    throw new AppError(
      "YagoutPay is not configured. Set YAGOUTPAY_CLIENT_ID and YAGOUTPAY_CLIENT_SECRET.",
      HTTP_STATUS.BAD_GATEWAY,
    );
  }

  return {
    clientId,
    clientSecret,
    baseUrl,
    successUrl: Config.YAGOUTPAY.SUCCESS_REDIRECT_URL,
    failUrl: Config.YAGOUTPAY.FAIL_REDIRECT_URL,
    cancelUrl: Config.YAGOUTPAY.CANCEL_REDIRECT_URL,
    checkoutPageId: Config.YAGOUTPAY.CHECKOUT_PAGE_ID,
    webhookSecret: Config.YAGOUTPAY.WEBHOOK_SECRET,
    timeout: Config.YAGOUTPAY.TIMEOUT_MS || DEFAULT_TIMEOUT_MS,
  };
}

/**
 * Formats a phone number the way YagoutPay expects (251912345678).
 * Accepts 0912345678, 251912345678 and 912345678.
 */
function formatPhoneNumberForYagoutPay(phoneNumber) {
  if (!phoneNumber) {
    return null;
  }

  let clean = String(phoneNumber).replace(/\D/g, "");
  if (clean.startsWith("0")) {
    clean = clean.substring(1);
  }
  if (clean.startsWith("251")) {
    clean = clean.substring(DOMAIN.PHONE_COUNTRY_CODE_LENGTH);
  }
  if (clean.length === DOMAIN.PHONE_NUMBER_LENGTH) {
    return `251${clean}`;
  }

  logger.warn("Could not reliably format phone number for YagoutPay", {
    original: phoneNumber,
    cleaned: clean,
  });
  return clean || null;
}

function toAppError(error, action) {
  const status = error?.response?.status;
  const payload = error?.response?.data;
  const reason =
    payload?.message || payload?.error || error?.message || "unknown error";

  logger.error(`YagoutPay ${action} failed`, {
    status,
    reason,
    code: error?.code,
  });

  if (status === 401 || status === 403) {
    // Our credentials, not the payer's, are at fault.
    return new AppError(
      "YagoutPay is temporarily unavailable. Please try again later.",
      HTTP_STATUS.BAD_GATEWAY,
    );
  }
  if (typeof status === "number" && status >= 400 && status < 500) {
    const trimmed =
      typeof reason === "string" &&
      reason.length <= DOMAIN.MAX_UPSTREAM_REASON_LENGTH
        ? reason.trim()
        : null;
    return new AppError(
      trimmed
        ? `YagoutPay rejected the request: ${trimmed}`
        : "YagoutPay rejected the request",
      AppError.BAD_REQUEST,
    );
  }
  return error instanceof AppError
    ? error
    : new AppError(
        "YagoutPay is temporarily unavailable. Please try again later.",
        HTTP_STATUS.BAD_GATEWAY,
      );
}

/**
 * Exchanges the merchant keys for a Bearer token, reusing the cached one until
 * shortly before it expires.
 */
async function getAccessToken({ forceRefresh = false } = {}) {
  const config = getYagoutPayConfig();
  const now = Date.now();

  if (
    !forceRefresh &&
    tokenCache.accessToken &&
    tokenCache.baseUrl === config.baseUrl &&
    tokenCache.expiresAtMs - TOKEN_SAFETY_MS > now
  ) {
    return tokenCache.accessToken;
  }

  try {
    const response = await axios.post(
      `${config.baseUrl}/auth/token`,
      {
        client_id: config.clientId,
        client_secret: config.clientSecret,
      },
      { timeout: config.timeout },
    );

    const accessToken = response?.data?.access_token;
    if (!accessToken) {
      throw new AppError(
        "YagoutPay did not return an access token",
        HTTP_STATUS.BAD_GATEWAY,
      );
    }

    const expiresInSeconds = Number(response?.data?.expires_in) || 3600;
    tokenCache = {
      baseUrl: config.baseUrl,
      accessToken,
      expiresAtMs: now + expiresInSeconds * 1000,
    };
    return accessToken;
  } catch (error) {
    tokenCache = { baseUrl: null, accessToken: null, expiresAtMs: 0 };
    throw toAppError(error, "authentication");
  }
}

function assertRedirectUrls(config) {
  const missing = [
    ["YAGOUTPAY_SUCCESS_REDIRECT_URL", config.successUrl],
    ["YAGOUTPAY_FAIL_REDIRECT_URL", config.failUrl],
    ["YAGOUTPAY_CANCEL_REDIRECT_URL", config.cancelUrl],
  ]
    .filter(([, value]) => !value)
    .map(([name]) => name);

  if (missing.length > 0) {
    throw new AppError(
      `Missing YagoutPay configuration: ${missing.join(", ")}`,
      HTTP_STATUS.BAD_GATEWAY,
    );
  }
}

/**
 * Creates a hosted-checkout session.
 *
 * `requestId` is our own reference (we use the UserDeposit unique id), so a
 * retry with the same id returns the same open session instead of creating a
 * second payable checkout.
 *
 * @returns {Promise<Object>} session data: sessionId, requestId, status,
 *   checkoutUrl, amount, currency, phoneRequired, expiresAt.
 */
async function createCheckoutSession({
  requestId,
  amount,
  description,
  customerPhone,
  successUrl,
  failUrl,
  cancelUrl,
  checkoutPageId,
} = {}) {
  const config = getYagoutPayConfig();
  assertRedirectUrls(config);

  if (!requestId) {
    throw new AppError("requestId is required", AppError.BAD_REQUEST);
  }
  const parsedAmount = Number(amount);
  if (!Number.isFinite(parsedAmount) || parsedAmount < DOMAIN.MIN_YAGOUTPAY_DEPOSIT) {
    throw new AppError(
      `The minimum YagoutPay amount is ${DOMAIN.MIN_YAGOUTPAY_DEPOSIT} ETB`,
      AppError.BAD_REQUEST,
    );
  }

  const payload = {
    requestId,
    amount: parsedAmount,
    successUrl: successUrl || config.successUrl,
    failUrl: failUrl || config.failUrl,
    cancelUrl: cancelUrl || config.cancelUrl,
  };
  if (description) {
    payload.description = String(description).slice(0, 500);
  }
  const phone = formatPhoneNumberForYagoutPay(customerPhone);
  if (phone) {
    payload.customerPhone = phone;
  }
  const pageId = checkoutPageId || config.checkoutPageId;
  if (pageId) {
    payload.checkoutPageId = pageId;
  }

  const accessToken = await getAccessToken();

  try {
    const response = await axios.post(
      `${config.baseUrl}/checkout/sessions`,
      payload,
      {
        timeout: config.timeout,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
      },
    );

    const data = response?.data?.data;
    if (!data?.checkoutUrl) {
      throw new AppError(
        "Failed to initiate payment: YagoutPay did not return a checkout URL",
        HTTP_STATUS.BAD_GATEWAY,
      );
    }
    return data;
  } catch (error) {
    throw toAppError(error, "checkout session creation");
  }
}

/**
 * Reads the authoritative session status for our own request id.
 * Statuses: open | pending | completed | failed | expired | cancelled.
 */
async function getCheckoutSessionByRequestId(requestId) {
  const config = getYagoutPayConfig();
  if (!requestId) {
    throw new AppError("requestId is required", AppError.BAD_REQUEST);
  }

  const accessToken = await getAccessToken();
  try {
    const response = await axios.get(
      `${config.baseUrl}/checkout/sessions/by-request/${encodeURIComponent(requestId)}`,
      {
        timeout: config.timeout,
        headers: { Authorization: `Bearer ${accessToken}` },
      },
    );
    return response?.data?.data || null;
  } catch (error) {
    throw toAppError(error, "status lookup");
  }
}

function parseSignatureHeader(signatureHeader) {
  const match = /^t=(\d+),v1=([a-f0-9]+)$/i.exec(String(signatureHeader || "").trim());
  if (!match) {
    return null;
  }
  return { timestamp: match[1], signature: match[2].toLowerCase() };
}

/**
 * Verifies a webhook delivery.
 *
 * YagoutPay signs `{t}.{rawBody}` with HMAC-SHA256 using the endpoint's
 * `whsec_…` secret and sends it in `X-YagoutPay-Signature: t=…,v1=…`.
 * The body must be the exact bytes received — a re-serialized object would
 * change whitespace/key order and never verify.
 *
 * @param {string|Buffer} rawBody exact request body
 * @param {string} signatureHeader X-YagoutPay-Signature header
 * @param {string} secret whsec_… signing secret
 * @param {number} [maxAgeSeconds] replay window
 * @returns {{ valid: boolean, reason?: string }}
 */
function verifyWebhookSignature(
  rawBody,
  signatureHeader,
  secret,
  maxAgeSeconds = WEBHOOK_MAX_AGE_SECONDS,
) {
  if (!secret) {
    logger.error("YagoutPay webhook secret is not configured");
    return { valid: false, reason: "WEBHOOK_SECRET_MISSING" };
  }

  const parsed = parseSignatureHeader(signatureHeader);
  if (!parsed) {
    return { valid: false, reason: "MALFORMED_SIGNATURE" };
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSeconds - Number(parsed.timestamp)) > maxAgeSeconds) {
    return { valid: false, reason: "STALE_TIMESTAMP" };
  }

  const bodyBuffer = Buffer.isBuffer(rawBody)
    ? rawBody
    : Buffer.from(String(rawBody ?? ""), "utf8");
  const expected = crypto
    .createHmac("sha256", secret)
    .update(Buffer.concat([Buffer.from(`${parsed.timestamp}.`, "utf8"), bodyBuffer]))
    .digest("hex");

  const expectedBuffer = Buffer.from(expected, "utf8");
  const receivedBuffer = Buffer.from(parsed.signature, "utf8");
  if (expectedBuffer.length !== receivedBuffer.length) {
    return { valid: false, reason: "SIGNATURE_MISMATCH" };
  }
  if (!crypto.timingSafeEqual(expectedBuffer, receivedBuffer)) {
    return { valid: false, reason: "SIGNATURE_MISMATCH" };
  }

  return { valid: true };
}

module.exports = {
  LIVE_BASE_URL,
  getYagoutPayConfig,
  getAccessToken,
  createCheckoutSession,
  getCheckoutSessionByRequestId,
  formatPhoneNumberForYagoutPay,
  verifyWebhookSignature,
  parseSignatureHeader,
};
