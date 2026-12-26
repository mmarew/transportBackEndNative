"use strict";

const { v4: uuidv4 } = require("uuid");
const { pool } = require("../../Middleware/Database.config");
const { transactionStorage } = require("../../Utils/TransactionContext");
const { currentDate } = require("../../Utils/CurrentDate");
const AppError = require("../../Utils/AppError");
const logger = require("../../Utils/logger");
const config = require("../../Config/eims.config");
const { getPlatformTaxProfile } = require("./taxProfile.service");
const {
  postSigned,
  buildRegisterInvoicePayload,
  buildSalesReceiptPayload,
  getCertificateStatus,
  redactForLog,
  getAuthState,
  eimsPath,
} = require("../EIMS");

const db = () => transactionStorage.getStore() || pool;

const assertNotInDbTransaction = (action) => {
  if (transactionStorage.getStore()) {
    throw new AppError(
      {
        message: `${action} must not run inside a DB transaction`,
        code: "EIMS_HTTP_IN_TRANSACTION",
      },
      AppError.INTERNAL_SERVER_ERROR,
    );
  }
};

const parseMaybeJson = (v) => {
  if (v === null || v === undefined) return v;
  if (typeof v !== "string") return v;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
};

const toResponse = (row) => {
  if (!row) return row;
  return {
    ...row,
    customerSnapshot: parseMaybeJson(row.customerSnapshot),
    serviceSnapshot: parseMaybeJson(row.serviceSnapshot),
    issuerSnapshot: parseMaybeJson(row.issuerSnapshot),
    fiscalRequestPayload: parseMaybeJson(row.fiscalRequestPayload),
    fiscalResponsePayload: parseMaybeJson(row.fiscalResponsePayload),
    eimsCancelResponse: parseMaybeJson(row.eimsCancelResponse),
  };
};

const getById = async (jobReciteUniqueId) => {
  const [rows] = await db().query(
    `SELECT * FROM JobRecite WHERE jobReciteUniqueId = ? LIMIT 1`,
    [jobReciteUniqueId],
  );
  return rows?.[0] || null;
};

const setFiscalState = async (jobReciteUniqueId, patch) => {
  const keys = Object.keys(patch);
  if (!keys.length) return;
  const sets = keys.map((k) => `\`${k}\` = ?`).join(", ");
  const vals = keys.map((k) => patch[k]);
  await db().query(
    `UPDATE JobRecite SET ${sets}, updatedAt = ? WHERE jobReciteUniqueId = ?`,
    [...vals, currentDate(), jobReciteUniqueId],
  );
};

const recordEvent = async ({
  jobReciteUniqueId,
  eventType,
  eventStatus,
  requestPayload = null,
  responsePayload = null,
  errorCode = null,
  errorMessage = null,
  actorUserUniqueId = null,
}) => {
  try {
    await db().query(`INSERT INTO JobReciteEvent SET ?`, [
      {
        jobReciteEventUniqueId: uuidv4(),
        jobReciteUniqueId,
        eventType,
        eventStatus: eventStatus ? String(eventStatus).slice(0, 30) : null,
        fiscalProvider: "MOR_EIMS",
        requestPayload:
          requestPayload === null ? null : JSON.stringify(redactForLog(requestPayload)),
        responsePayload:
          responsePayload === null
            ? null
            : JSON.stringify(redactForLog(responsePayload)),
        errorCode: errorCode ? String(errorCode).slice(0, 100) : null,
        errorMessage: errorMessage ? String(errorMessage).slice(0, 1000) : null,
        actorUserUniqueId: actorUserUniqueId || null,
        createdAt: currentDate(),
      },
    ]);
  } catch (error) {
    // Audit must never make the receipt workflow fail, but must be visible.
    logger.error("Failed to record JobReciteEvent", {
      jobReciteUniqueId,
      eventType,
      error: error.message,
    });
  }
};

const assertCompanyAccess = async (row, user) => {
  if (!user) return;
  const { assertCompanyAccessForUser } = require("./receipt.service");
  await assertCompanyAccessForUser(user, row.companyUniqueId);
};

const isAlreadyIssued = (row) =>
  row?.receiptStatus === "issued" ||
  (row?.fiscalStatus === "SUCCESS" && !!(row?.eimsIrn || row?.fiscalReceiptId));

const assertCanSubmit = (row) => {
  if (!row) throw new AppError("Receipt not found", AppError.NOT_FOUND);
  if (row.receiptStatus === "voided") {
    throw new AppError("Voided receipt cannot be submitted", AppError.BAD_REQUEST);
  }
  if (!["awaiting_company", "pending_fiscal", "fiscal_failed", "draft"].includes(row.receiptStatus)) {
    if (!isAlreadyIssued(row)) {
      throw new AppError(
        `Receipt status ${row.receiptStatus} cannot be submitted`,
        AppError.BAD_REQUEST,
      );
    }
  }
};

const extractFiscalSuccess = (data) => {
  // EIMS success response: {statusCode, message, body: {irn, ackDate, signedQR, status, documentNumber, signedInvoice, invoiceSignature}}
  const body = data?.body || data?.data || data || {};
  const irn = body.irn || body.IRN || body.Irn || null;
  const rrn = body.rrn || body.RRN || null;
  const signedQr = body.signedQR || body.signedQr || body.qr || null;
  const signedInvoice = body.signedInvoice || body.signed_invoice || null;
  const invoiceSignature =
    body.invoiceSignature || body.invoice_signature || null;
  const ackDate = body.ackDate || body.ack_date || null;
  const status =
    body.status || data?.message || (irn || rrn ? "SUCCESS" : null);
  return {
    irn,
    rrn,
    signedQr,
    signedInvoice,
    invoiceSignature,
    ackDate,
    status,
    receiptNumber: body.documentNumber || body.receiptNumber || null,
  };
};

const extractError = (data, statusCode) => {
  const body = data?.body || data?.details || data || {};
  const msg =
    body?.errorMessage ||
    body?.message ||
    data?.message ||
    (Array.isArray(body) ? JSON.stringify(body).slice(0, 500) : null) ||
    `EIMS request failed (${statusCode})`;
  const code =
    body?.code || body?.errorCode || data?.code || data?.statusCode || statusCode;
  return {
    code: code ? String(code).slice(0, 100) : null,
    message: String(msg).slice(0, 1000),
  };
};

const getPreviousIrn = async () => {
  // EIMS requires the previous IRN issued by the same system for chaining.
  const [rows] = await db().query(
    `SELECT eimsIrn FROM JobRecite
      WHERE eimsIrn IS NOT NULL
      ORDER BY jobReciteId DESC
      LIMIT 1`,
  );
  return rows?.[0]?.eimsIrn || null;
};

async function submitReceiptToEims(jobReciteUniqueId, { actorUserUniqueId, user } = {}) {
  assertNotInDbTransaction("EIMS submission");
  if (!config.enabled) {
    return {
      message: "EIMS integration is disabled",
      data: { submitted: false, reason: "EIMS_DISABLED" },
    };
  }

  const row = await getById(jobReciteUniqueId);
  assertCanSubmit(row);
  await assertCompanyAccess(row, user);

  if (isAlreadyIssued(row)) {
    return { message: "Receipt already fiscally issued", data: toResponse(row) };
  }

  const cert = getCertificateStatus();
  if (!cert.configured) {
    const reason =
      "EIMS certificate/private key not configured. Place INSA-issued cert/key and set EIMS_CERT_PATH/EIMS_PRIVATE_KEY_PATH.";
    await setFiscalState(jobReciteUniqueId, {
      receiptStatus: "pending_fiscal",
      fiscalStatus: "missing_certificate",
      fiscalProvider: "MOR_EIMS",
      fiscalEnvironment: config.env,
      fiscalLastErrorCode: "EIMS_CERT_NOT_CONFIGURED",
      fiscalLastErrorMessage: reason,
      fiscalSubmittedAt: currentDate(),
      eimsLastAttemptAt: currentDate(),
      fiscalRetryCount: Number(row.fiscalRetryCount || 0) + 1,
      updatedBy: actorUserUniqueId || null,
    });
    await recordEvent({
      jobReciteUniqueId,
      eventType: "EIMS_SUBMIT_BLOCKED",
      eventStatus: "missing_certificate",
      errorCode: "EIMS_CERT_NOT_CONFIGURED",
      errorMessage: reason,
      actorUserUniqueId,
    });
    const updated = await getById(jobReciteUniqueId);
    return {
      message: "EIMS certificate not configured; receipt left pending",
      data: toResponse(updated),
    };
  }

  const taxProfile = await getPlatformTaxProfile();
  const previousIrn = await getPreviousIrn();
  // Use the number typed from the company's manual receipt book.
  const documentNumber = String(
    row.receiptNumber || row.companyJobId || row.jobReciteId,
  );
  const invoiceCounter = Number(row.companyJobId || 0) || 1;
  const payload = buildRegisterInvoicePayload({
    receipt: toResponse(row),
    company: row.customerSnapshot,
    taxProfile,
    counters: {
      documentNumber,
      invoiceCounter,
      previousIrn,
    },
  });

  await setFiscalState(jobReciteUniqueId, {
    fiscalProvider: "MOR_EIMS",
    fiscalEnvironment: config.env,
    fiscalRequestPayload: JSON.stringify(payload),
    fiscalSubmittedAt: currentDate(),
    fiscalStatus: "submitting",
    eimsDocumentType: "INV",
    eimsDocumentNumber: documentNumber,
    eimsInvoiceCounter: String(invoiceCounter),
    eimsPreviousIrn: previousIrn,
    eimsLastAttemptAt: currentDate(),
    fiscalLastErrorCode: null,
    fiscalLastErrorMessage: null,
    updatedBy: actorUserUniqueId || null,
  });

  const path = eimsPath("register");
  let result;
  try {
    result = await postSigned(path, payload, { auth: true });
  } catch (error) {
    const errMsg = String(error.message || error).slice(0, 1000);
    await setFiscalState(jobReciteUniqueId, {
      receiptStatus: "fiscal_failed",
      fiscalStatus: "request_error",
      fiscalLastErrorCode: error.code || "REQUEST_ERROR",
      fiscalLastErrorMessage: errMsg,
      fiscalRetryCount: Number(row.fiscalRetryCount || 0) + 1,
      updatedBy: actorUserUniqueId || null,
    });
    await recordEvent({
      jobReciteUniqueId,
      eventType: "EIMS_SUBMIT_ERROR",
      eventStatus: "request_error",
      requestPayload: payload,
      errorCode: error.code || "REQUEST_ERROR",
      errorMessage: errMsg,
      actorUserUniqueId,
    });
    throw error;
  }

  if (result.skipped) {
    await setFiscalState(jobReciteUniqueId, {
      receiptStatus: "pending_fiscal",
      fiscalStatus: "skipped",
      fiscalLastErrorMessage: result.data?.message || "Submission skipped",
      fiscalRetryCount: Number(row.fiscalRetryCount || 0) + 1,
      updatedBy: actorUserUniqueId || null,
    });
    await recordEvent({
      jobReciteUniqueId,
      eventType: "EIMS_SUBMIT_SKIPPED",
      eventStatus: "skipped",
      actorUserUniqueId,
    });
    const updated = await getById(jobReciteUniqueId);
    return { message: "EIMS submission skipped", data: toResponse(updated) };
  }

  const success = extractFiscalSuccess(result.data);
  const httpOk = result.status >= 200 && result.status < 300;
  const hasFiscalId = !!(success.irn || success.rrn);

  if (httpOk && hasFiscalId) {
    await setFiscalState(jobReciteUniqueId, {
      receiptStatus: "issued",
      fiscalProvider: "MOR_EIMS",
      fiscalEnvironment: config.env,
      fiscalResponsePayload: JSON.stringify(result.data),
      fiscalReceiptId: success.irn || success.rrn,
      fiscalReceiptNumber: success.receiptNumber || row.receiptNumber,
      fiscalVerificationCode: success.signedInvoice || null,
      fiscalQrData: success.signedQr || null,
      fiscalStatus: String(success.status || "SUCCESS"),
      fiscalAcknowledgedAt: currentDate(),
      fiscalLastErrorCode: null,
      fiscalLastErrorMessage: null,
      eimsIrn: success.irn || null,
      eimsRrn: success.rrn || null,
      eimsSignedQr: success.signedQr || null,
      eimsSignedInvoice: success.signedInvoice || null,
      eimsInvoiceSignature: success.invoiceSignature || null,
      eimsAckDate: success.ackDate || null,
      issuedAt: row.issuedAt || currentDate(),
      issuedByUserUniqueId: row.issuedByUserUniqueId || actorUserUniqueId || null,
      updatedBy: actorUserUniqueId || null,
    });
    await recordEvent({
      jobReciteUniqueId,
      eventType: "EIMS_ISSUED",
      eventStatus: success.status || "SUCCESS",
      requestPayload: payload,
      responsePayload: result.data,
      actorUserUniqueId,
    });
    const updated = await getById(jobReciteUniqueId);
    logger.info("EIMS receipt issued", {
      jobReciteUniqueId,
      irn: success.irn,
      rrn: success.rrn,
    });
    return { message: "Receipt submitted to EIMS", data: toResponse(updated) };
  }

  const err = extractError(result.data, result.status);
  await setFiscalState(jobReciteUniqueId, {
    receiptStatus: "fiscal_failed",
    fiscalProvider: "MOR_EIMS",
    fiscalEnvironment: config.env,
    fiscalResponsePayload: JSON.stringify(result.data),
    fiscalStatus: "failed",
    fiscalLastErrorCode: err.code,
    fiscalLastErrorMessage: err.message,
    fiscalRetryCount: Number(row.fiscalRetryCount || 0) + 1,
    updatedBy: actorUserUniqueId || null,
  });
  await recordEvent({
    jobReciteUniqueId,
    eventType: "EIMS_SUBMIT_FAILED",
    eventStatus: "failed",
    requestPayload: payload,
    responsePayload: result.data,
    errorCode: err.code,
    errorMessage: err.message,
    actorUserUniqueId,
  });
  const updated = await getById(jobReciteUniqueId);
  return { message: "EIMS submission failed", data: toResponse(updated) };
}

async function cancelReceiptInEims(jobReciteUniqueId, { reason, actorUserUniqueId, user } = {}) {
  assertNotInDbTransaction("EIMS cancellation");
  if (!config.enabled) return { cancelled: false, reason: "EIMS_DISABLED" };
  const row = await getById(jobReciteUniqueId);
  if (!row) throw new AppError("Receipt not found", AppError.NOT_FOUND);
  await assertCompanyAccess(row, user);

  const irn = row.eimsIrn || row.fiscalReceiptId;
  if (!irn) return { cancelled: false, reason: "NO_FISCAL_DOCUMENT" };

  const payload = {
    Irn: irn,
    ReasonCode: "1",
    Remark: String(reason || "").slice(0, 500),
  };

  const result = await postSigned(eimsPath("cancel"), payload, { auth: true });
  const httpOk = result.status >= 200 && result.status < 300;
  const success = extractFiscalSuccess(result.data);

  if (!httpOk && !success.irn && !success.rrn) {
    const err = extractError(result.data, result.status);
    await recordEvent({
      jobReciteUniqueId,
      eventType: "EIMS_CANCEL_FAILED",
      eventStatus: "failed",
      requestPayload: payload,
      responsePayload: result.data,
      errorCode: err.code,
      errorMessage: err.message,
      actorUserUniqueId,
    });
    const apiErr = new AppError(
      `EIMS cancellation failed: ${err.message}`,
      AppError.BAD_REQUEST,
    );
    apiErr.code = "EIMS_CANCEL_FAILED";
    throw apiErr;
  }

  await setFiscalState(jobReciteUniqueId, {
    eimsCancelledAt: currentDate(),
    eimsCancelResponse: JSON.stringify(result.data),
    fiscalResponsePayload: JSON.stringify(result.data),
    updatedBy: actorUserUniqueId || null,
  });
  await recordEvent({
    jobReciteUniqueId,
    eventType: "EIMS_CANCELLED",
    eventStatus: "SUCCESS",
    requestPayload: payload,
    responsePayload: result.data,
    actorUserUniqueId,
  });
  return { cancelled: true, data: toResponse(await getById(jobReciteUniqueId)) };
}

async function submitSalesReceiptToEims(jobReciteUniqueId, { actorUserUniqueId, user } = {}) {
  const row = await getById(jobReciteUniqueId);
  if (!row) throw new AppError("Receipt not found", AppError.NOT_FOUND);
  await assertCompanyAccess(row, user);
  const invoiceIrn = row.eimsIrn || row.fiscalReceiptId;
  if (!invoiceIrn) {
    throw new AppError("Invoice IRN is missing; register invoice first", AppError.BAD_REQUEST);
  }
  const payload = buildSalesReceiptPayload({ receipt: toResponse(row), invoiceIrn });
  const result = await postSigned(eimsPath("salesReceipt"), payload, { auth: true });
  const success = extractFiscalSuccess(result.data);
  const httpOk = result.status >= 200 && result.status < 300;
  if (httpOk && (success.rrn || success.irn)) {
    await setFiscalState(jobReciteUniqueId, {
      receiptStatus: "issued",
      fiscalResponsePayload: JSON.stringify(result.data),
      fiscalReceiptNumber: success.rrn || success.receiptNumber || row.fiscalReceiptNumber,
      fiscalQrData: success.signedQr || row.fiscalQrData,
      eimsRrn: success.rrn || row.eimsRrn,
      eimsSignedQr: success.signedQr || row.eimsSignedQr,
      fiscalStatus: String(success.status || "SUCCESS"),
      fiscalAcknowledgedAt: currentDate(),
      fiscalLastErrorCode: null,
      fiscalLastErrorMessage: null,
      updatedBy: actorUserUniqueId || null,
    });
    await recordEvent({
      jobReciteUniqueId,
      eventType: "EIMS_SALES_RECEIPT",
      eventStatus: success.status || "SUCCESS",
      requestPayload: payload,
      responsePayload: result.data,
      actorUserUniqueId,
    });
  } else {
    const err = extractError(result.data, result.status);
    await setFiscalState(jobReciteUniqueId, {
      receiptStatus: "fiscal_failed",
      fiscalResponsePayload: JSON.stringify(result.data),
      fiscalStatus: "failed",
      fiscalLastErrorCode: err.code,
      fiscalLastErrorMessage: err.message,
      fiscalRetryCount: Number(row.fiscalRetryCount || 0) + 1,
      updatedBy: actorUserUniqueId || null,
    });
    await recordEvent({
      jobReciteUniqueId,
      eventType: "EIMS_SALES_RECEIPT_FAILED",
      eventStatus: "failed",
      requestPayload: payload,
      responsePayload: result.data,
      errorCode: err.code,
      errorMessage: err.message,
      actorUserUniqueId,
    });
  }
  return {
    message: "EIMS sales receipt submission completed",
    data: toResponse(await getById(jobReciteUniqueId)),
  };
}

async function verifyReceiptInEims(irn, { actorUserUniqueId } = {}) {
  assertNotInDbTransaction("EIMS verification");
  const result = await postSigned(eimsPath("verify"), { irn }, { auth: true });
  logger.info("EIMS verification completed", {
    irn,
    status: result.status,
    actorUserUniqueId,
    data: redactForLog(result.data),
  });
  return { message: "EIMS verification completed", data: result.data };
}

async function getReceiptFiscalEvents(jobReciteUniqueId, user) {
  const row = await getById(jobReciteUniqueId);
  if (!row) throw new AppError("Receipt not found", AppError.NOT_FOUND);
  await assertCompanyAccess(row, user);
  const [rows] = await db().query(
    `SELECT * FROM JobReciteEvent
      WHERE jobReciteUniqueId = ?
      ORDER BY jobReciteEventId DESC
      LIMIT 100`,
    [jobReciteUniqueId],
  );
  return {
    message: "success",
    data: (rows || []).map((e) => ({
      ...e,
      requestPayload: parseMaybeJson(e.requestPayload),
      responsePayload: parseMaybeJson(e.responsePayload),
    })),
  };
}

async function getEimsStatus() {
  return {
    message: "success",
    data: {
      enabled: config.enabled,
      env: config.env,
      baseURL: config.baseURL,
      authPath: config.authPath,
      authFieldCase: config.authFieldCase,
      apiVersion: config.apiVersion,
      requestMode: config.requestMode,
      dateFormat: config.dateFormat,
      paths: {
        register: eimsPath("register"),
        salesReceipt: eimsPath("salesReceipt"),
        cancel: eimsPath("cancel"),
        verify: eimsPath("verify"),
      },
      systemNumberConfigured: !!config.systemNumber,
      tinConfigured: !!config.tin,
      credentialsConfigured: !!(
        config.clientId &&
        config.clientSecret &&
        config.apiKey &&
        config.tin
      ),
      certificate: getCertificateStatus(),
      auth: getAuthState(),
      allowSubmit: config.allowSubmit,
    },
  };
}

module.exports = {
  submitReceiptToEims,
  submitSalesReceiptToEims,
  cancelReceiptInEims,
  verifyReceiptInEims,
  getReceiptFiscalEvents,
  getEimsStatus,
};
