"use strict";

const AppError = require("../../Utils/AppError");
const logger = require("../../Utils/logger");
const config = require("../../Config/eims.config");
const { postJson } = require("./http.service");
const { getAccessToken, assertReady } = require("./auth.service");
const { signRequestPayload, redactForLog } = require("./signing.service");

const buildSignedBody = (requestPayload) => {
  const signed = signRequestPayload(requestPayload);
  return {
    request: signed.request,
    signature: signed.signature,
    certificate: signed.certificate,
  };
};

const postSigned = async (pathOrUrl, requestPayload, { auth = true } = {}) => {
  if (!config.enabled) {
    throw new AppError("EIMS integration is disabled", 503);
  }
  assertReady();
  if (!config.allowSubmit) {
    return {
      skipped: true,
      status: 0,
      data: { message: "EIMS_ALLOW_SUBMIT=false; request not sent" },
      requestPayload: redactForLog(requestPayload),
    };
  }

  const url = pathOrUrl.startsWith("http")
    ? pathOrUrl
    : `${config.baseURL}${pathOrUrl.startsWith("/") ? "" : "/"}${pathOrUrl}`;

  const headers = {};
  if (auth) {
    headers.Authorization = `Bearer ${await getAccessToken()}`;
  }

  let body;
  if (config.requestMode === "signed_encrypted") {
    // The encryption algorithm/key usage is not fully specified in provided docs.
    // Fail clearly rather than sending wrong encrypted payloads.
    const err = new AppError(
      "EIMS_REQUEST_MODE=signed_encrypted is not implemented because the encryption algorithm is not specified in MORDoc. Use signed mode after confirming contract.",
      501,
    );
    err.code = "EIMS_ENCRYPTION_NOT_IMPLEMENTED";
    throw err;
  } else {
    body = buildSignedBody(requestPayload);
  }

  logger.info("EIMS request", { url, auth, mode: config.requestMode });
  let res = await postJson(url, body, headers);

  // Retry once on auth failure.
  if (auth && (res.status === 401 || res.status === 403)) {
    headers.Authorization = `Bearer ${await getAccessToken({ forceRefresh: true })}`;
    res = await postJson(url, body, headers);
  }

  return {
    skipped: false,
    status: res.status,
    data: res.data,
    headers: res.headers,
    requestPayload: redactForLog(requestPayload),
    signedBody: redactForLog(body),
    url,
  };
};

module.exports = { postSigned, buildSignedBody };
