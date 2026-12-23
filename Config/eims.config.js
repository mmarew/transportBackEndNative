"use strict";

const path = require("path");

const toBool = (value, fallback = false) => {
  if (value === undefined || value === null || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
};

const clean = (value) => {
  if (value === undefined || value === null) return undefined;
  const trimmed = String(value).trim();
  return trimmed === "" ? undefined : trimmed;
};

const EIMS_ENV = (clean(process.env.EIMS_ENV) || "sandbox").toLowerCase();
const DEFAULT_BASE_URL =
  EIMS_ENV === "production"
    ? "https://eirmscore.mor.gov.et"
    : "https://core.mor.gov.et";

const baseURL = (clean(process.env.EIMS_BASE_URL) || DEFAULT_BASE_URL).replace(
  /\/+$/,
  "",
);

module.exports = {
  enabled: toBool(process.env.EIMS_ENABLED, false),
  env: EIMS_ENV,
  baseURL,
  // Docs conflict (/auth/login vs /authenticate). Make configurable.
  authPath: clean(process.env.EIMS_AUTH_PATH) || "/auth/login",
  refreshPath: clean(process.env.EIMS_REFRESH_PATH) || "/auth/refresh-token",
  authFieldCase: (clean(process.env.EIMS_AUTH_FIELD_CASE) || "camel").toLowerCase(),
  registerPath: clean(process.env.EIMS_REGISTER_PATH), // defaulted by version
  salesReceiptPath: clean(process.env.EIMS_SALES_RECEIPT_PATH),
  withholdReceiptPath: clean(process.env.EIMS_WITHHOLD_RECEIPT_PATH),
  verifyPath: clean(process.env.EIMS_VERIFY_PATH),
  cancelPath: clean(process.env.EIMS_CANCEL_PATH),
  apiVersion: clean(process.env.EIMS_API_VERSION) || "1",
  // MORDoc: ISO 8601 GMT+3 (yyyy-mm-dd hh:mm:ss.fff+/-hh:mm);
  // Postman sample: dd-mm-yyyyTHH:mm:ss.
  dateFormat: (clean(process.env.EIMS_DATE_FORMAT) || "iso").toLowerCase(),
  timeoutMs: Number(process.env.EIMS_TIMEOUT_MS) || 20000,
  tin: clean(process.env.EIMS_TIN),
  clientId: clean(process.env.EIMS_CLIENT_ID),
  clientSecret: clean(process.env.EIMS_CLIENT_SECRET),
  apiKey: clean(process.env.EIMS_API_KEY),
  systemNumber: clean(process.env.EIMS_SYSTEM_NUMBER),
  systemType: clean(process.env.EIMS_SYSTEM_TYPE) || "SYS",
  // signed | signed_encrypted (encryption algorithm is not specified in MORDoc)
  requestMode:
    (clean(process.env.EIMS_REQUEST_MODE) || "signed").toLowerCase(),
  certPath: clean(process.env.EIMS_CERT_PATH)
    ? path.resolve(process.env.EIMS_CERT_PATH)
    : undefined,
  privateKeyPath: clean(process.env.EIMS_PRIVATE_KEY_PATH)
    ? path.resolve(process.env.EIMS_PRIVATE_KEY_PATH)
    : undefined,
  privateKeyPassphrase: process.env.EIMS_PRIVATE_KEY_PASSPHRASE || undefined,
  // Callback URL for bulk/async flows; optional for single requests.
  callbackUrl: clean(process.env.EIMS_CALLBACK_URL),
  // Safety: only real submit when explicitly enabled.
  allowSubmit: toBool(process.env.EIMS_ALLOW_SUBMIT, true),
};
