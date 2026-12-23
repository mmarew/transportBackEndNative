"use strict";

const AppError = require("../../Utils/AppError");
const logger = require("../../Utils/logger");
const config = require("../../Config/eims.config");
const { signRequestPayload, getCertificateStatus, redactForLog } = require("./signing.service");
const { postJson } = require("./http.service");

let tokenCache = {
  accessToken: null,
  refreshToken: null,
  encryptionKey: null,
  expiresAtMs: 0,
};

const hasCredentials = () =>
  !!(config.tin && config.clientId && config.clientSecret && config.apiKey);

const assertReady = () => {
  if (!config.enabled) {
    throw new AppError("EIMS integration is disabled (EIMS_ENABLED=false)", 503);
  }
  if (!hasCredentials()) {
    throw new AppError(
      "EIMS credentials are not configured (TIN/clientId/clientSecret/apiKey)",
      500,
    );
  }
  const cert = getCertificateStatus();
  if (!cert.configured) {
    const err = new AppError(
      "EIMS certificate/private key is not configured. Set EIMS_CERT_PATH and EIMS_PRIVATE_KEY_PATH after INSA issues the certificate.",
      503,
    );
    err.code = "EIMS_CERT_NOT_CONFIGURED";
    err.details = cert;
    throw err;
  }
};

const buildAuthRequest = () => {
  // Postman: {clientId, clientSecret, apikey, tin}; draft: lowercase camel variants.
  if (config.authFieldCase === "lower") {
    return {
      clientid: config.clientId,
      clientsecret: config.clientSecret,
      apikey: config.apiKey,
      tin: config.tin,
    };
  }
  return {
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    apikey: config.apiKey,
    tin: config.tin,
  };
};

const parseAuthData = (responseBody) => {
  const data = responseBody?.data || responseBody?.body || responseBody || {};
  const accessToken =
    data.accessToken || data.access_token || data.token || data.jwt || null;
  const refreshToken = data.refreshToken || data.refresh_token || null;
  const encryptionKey = data.encryptionKey || data.encryption_key || null;
  const expiresIn = Number(data.expiresIn || data.expires_in || 3600);
  if (!accessToken) {
    const err = new AppError("EIMS authentication did not return access token", 502);
    err.details = redactForLog(responseBody);
    throw err;
  }
  return {
    accessToken,
    refreshToken,
    encryptionKey,
    expiresAtMs: Date.now() + Math.max(30, expiresIn - 30) * 1000,
    raw: responseBody,
  };
};

const login = async () => {
  assertReady();
  const requestPayload = buildAuthRequest();
  const signed = signRequestPayload(requestPayload);
  const url = `${config.baseURL}${config.authPath}`;
  const body = {
    request: signed.request,
    signature: signed.signature,
    certificate: signed.certificate,
  };
  logger.info("EIMS auth login request", {
    url,
    tin: config.tin,
    systemNumber: config.systemNumber,
  });
  const res = await postJson(url, body);
  if (res.status >= 400) {
    const err = new AppError(`EIMS login failed (${res.status})`, 502);
    err.details = redactForLog(res.data);
    throw err;
  }
  tokenCache = parseAuthData(res.data);
  return tokenCache;
};

const refresh = async () => {
  assertReady();
  if (!tokenCache.refreshToken) return login();
  const url = `${config.baseURL}${config.refreshPath}`;
  // Postman: refresh-token accepts a plain JSON body (no signing envelope).
  const res = await postJson(url, { refreshToken: tokenCache.refreshToken });
  if (res.status >= 400) {
    logger.warn("EIMS refresh token failed; falling back to login", {
      status: res.status,
      body: redactForLog(res.data),
    });
    return login();
  }
  tokenCache = { ...tokenCache, ...parseAuthData(res.data) };
  return tokenCache;
};

const getAccessToken = async ({ forceRefresh = false } = {}) => {
  if (!config.enabled) {
    throw new AppError("EIMS integration is disabled", 503);
  }
  if (forceRefresh) return (await refresh()).accessToken;
  if (tokenCache.accessToken && tokenCache.expiresAtMs > Date.now()) {
    return tokenCache.accessToken;
  }
  if (tokenCache.refreshToken) return (await refresh()).accessToken;
  return (await login()).accessToken;
};

const getAuthState = () => ({
  hasToken: !!tokenCache.accessToken,
  expiresAtMs: tokenCache.expiresAtMs || null,
  hasRefreshToken: !!tokenCache.refreshToken,
});

const clearAuthCache = () => {
  tokenCache = { accessToken: null, refreshToken: null, encryptionKey: null, expiresAtMs: 0 };
};

module.exports = {
  assertReady,
  login,
  refresh,
  getAccessToken,
  getAuthState,
  getEncryptionKey: () => tokenCache.encryptionKey,
  clearAuthCache,
  hasCredentials,
};
