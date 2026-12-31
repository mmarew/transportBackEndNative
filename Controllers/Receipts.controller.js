"use strict";

const ServerResponder = require("../Utils/ServerResponder");
const { executeInTransaction } = require("../Utils/DatabaseTransaction");
const logger = require("../Utils/logger");
const receiptService = require("../Services/Receipts");

exports.generateReceipt = async (req, res, next) => {
  try {
    const result = await executeInTransaction(async () => {
      return await receiptService.generateReceipt(req.body, req.user);
    });

    // Submit outside the DB transaction so HTTP latency/failures never hold
    // row locks or roll back a committed receipt.
    let finalResult = result;
    if (result?.data?.jobReciteUniqueId) {
      try {
        const {
          submitReceiptToEims,
        } = require("../Services/Receipts/eimsSubmission.service");
        const submitted = await submitReceiptToEims(result.data.jobReciteUniqueId, {
          actorUserUniqueId: req.user?.userUniqueId,
          user: req.user,
        });
        if (submitted?.data?.jobReciteUniqueId) {
          finalResult = { ...result, fiscal: submitted.message, data: submitted.data };
        } else if (submitted?.message) {
          // EIMS disabled / skipped: keep the receipt payload intact.
          finalResult = { ...result, fiscal: submitted.message };
        }
      } catch (error) {
        logger.warn("Receipt saved but EIMS submission failed", {
          jobReciteUniqueId: result.data.jobReciteUniqueId,
          error: error.message,
          code: error.code,
        });
        finalResult = {
          ...result,
          fiscal: "Receipt saved but EIMS submission failed",
          fiscalError: error.message,
        };
      }
    }
    ServerResponder(res, finalResult);

    // Post-commit, fire-and-forget invoice email to the customer on the receipt
    // snapshot. Idempotent replays ("Receipt already exists") never re-send.
    if (result?.message === "Receipt generated" && finalResult?.data?.jobReciteUniqueId) {
      const {
        sendReceiptInvoiceEmail,
      } = require("../Utils/CustomerEmailNotifications");
      sendReceiptInvoiceEmail(finalResult.data).catch((error) => {
        logger.warn("Receipt invoice email dispatch failed", {
          jobReciteUniqueId: finalResult.data.jobReciteUniqueId,
          error: error.message,
        });
      });
    }
  } catch (error) {
    next(error);
  }
};

exports.listReceipts = async (req, res, next) => {
  try {
    const result = await receiptService.listReceipts(req.query, req.user);
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.listPendingJourneyReceipts = async (req, res, next) => {
  try {
    const result = await receiptService.listPendingJourneyReceipts(
      req.query,
      req.user,
    );
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.getReceipt = async (req, res, next) => {
  try {
    const result = await receiptService.getReceipt(
      req.params.jobReciteUniqueId,
      req.user,
    );
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.submitReceiptToEims = async (req, res, next) => {
  try {
    const {
      submitReceiptToEims,
    } = require("../Services/Receipts/eimsSubmission.service");
    const result = await submitReceiptToEims(req.params.jobReciteUniqueId, {
      actorUserUniqueId: req.user?.userUniqueId,
      user: req.user,
    });
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.getReceiptFiscalEvents = async (req, res, next) => {
  try {
    const {
      getReceiptFiscalEvents,
    } = require("../Services/Receipts/eimsSubmission.service");
    const result = await getReceiptFiscalEvents(
      req.params.jobReciteUniqueId,
      req.user,
    );
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.verifyReceiptInEims = async (req, res, next) => {
  try {
    const {
      verifyReceiptInEims,
    } = require("../Services/Receipts/eimsSubmission.service");
    const result = await verifyReceiptInEims(req.body.irn, {
      actorUserUniqueId: req.user?.userUniqueId,
    });
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.voidReceipt = async (req, res, next) => {
  try {
    // Authorize before any external cancellation so non-admins cannot cancel
    // an EIMS invoice that they are not allowed to void locally.
    receiptService.assertSystemAdmin(req.user);
    // Cancel the EIMS fiscal document first; on failure, do not mark the local
    // receipt voided so an operator can retry cancellation.
    const {
      cancelReceiptInEims,
    } = require("../Services/Receipts/eimsSubmission.service");
    await cancelReceiptInEims(req.params.jobReciteUniqueId, {
      reason: req.body.reason,
      actorUserUniqueId: req.user?.userUniqueId,
      user: req.user,
    });
    const result = await executeInTransaction(async () => {
      return await receiptService.voidReceipt(
        req.params.jobReciteUniqueId,
        req.body.reason,
        req.user,
      );
    });
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.listTaxRates = async (req, res, next) => {
  try {
    const result = await receiptService.listTaxRates();
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.getDriverVehiclePlate = async (req, res, next) => {
  try {
    const result = await receiptService.getDriverVehiclePlate(req.query, req.user);
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.searchCompanyDriverVehicles = async (req, res, next) => {
  try {
    const result = await receiptService.searchCompanyDriverVehicles(
      req.query,
      req.user,
    );
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.getTaxProfile = async (req, res, next) => {
  try {
    const result = await receiptService.getTaxProfileForAdmin(req.user);
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

exports.updateTaxProfile = async (req, res, next) => {
  try {
    const result = await receiptService.updateTaxProfileForAdmin(req.body, req.user);
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

const escapeHtml = (value) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

exports.downloadReceipt = async (req, res, next) => {
  try {
    const result = await receiptService.getReceipt(
      req.params.jobReciteUniqueId,
      req.user,
    );
    const r = result.data || {};
    const c = r.customerSnapshot || {};
    const s = r.serviceSnapshot || {};
    const issuer = r.issuerSnapshot || {};
    const description =
      s.serviceDescription ||
      [s.originPlace, s.destinationPlace].filter(Boolean).join(" to ") ||
      "Transport service";
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Receipt ${escapeHtml(r.receiptNumber)}</title>
<style>body{font-family:Arial,sans-serif;margin:24px;color:#222}table{width:100%;border-collapse:collapse}td,th{border:1px solid #333;padding:8px}.muted{color:#555}</style></head>
<body><h2>VAT Cash Sales Invoice</h2>
<p><strong>Receipt No:</strong> ${escapeHtml(r.receiptNumber)} &nbsp; <strong>Status:</strong> ${escapeHtml(r.receiptStatus)}</p>
<p><strong>Date:</strong> ${escapeHtml(r.issuedAt || r.createdAt)}</p>
<h3>From</h3><p>${escapeHtml(issuer.issuerName || "Platform")}<br/>TIN: ${escapeHtml(issuer.issuerTin)}<br/>VAT: ${escapeHtml(issuer.issuerVatRegistrationNumber)}<br/>${escapeHtml(issuer.issuerAddress)} ${escapeHtml(issuer.issuerPhone)}</p>
<h3>To (Customer)</h3><p>${escapeHtml(c.customerName || c.companyName)}<br/>TIN: ${escapeHtml(c.tin)}<br/>${escapeHtml(c.companyAddress)}<br/>${escapeHtml(c.companyPhone)}</p>
<table><thead><tr><th>Description</th><th>Qty</th><th>Unit</th><th>Amount</th></tr></thead>
<tbody><tr><td>${escapeHtml(description)}</td><td>${escapeHtml(s.quantity || 1)}</td><td>${escapeHtml(s.unit || "trip")}</td><td>${escapeHtml(r.totalAmount)}</td></tr></tbody></table>
<p><strong>Net:</strong> ${escapeHtml(r.netAmount)} &nbsp; <strong>VAT (${escapeHtml(r.vatRate)}% ${escapeHtml(r.vatMode)}):</strong> ${escapeHtml(r.vatAmount)} &nbsp; <strong>Total:</strong> ${escapeHtml(r.totalAmount)} ${escapeHtml(r.currency || "ETB")}</p>
<p class="muted">Fiscal Provider: ${escapeHtml(r.fiscalProvider || "Not submitted")} &nbsp;
Fiscal Status: ${escapeHtml(r.fiscalStatus || "not_submitted")} &nbsp;
IRN/RRN: ${escapeHtml(r.fiscalReceiptId || "")} &nbsp; Fiscal No: ${escapeHtml(r.fiscalReceiptNumber || "")}</p>
${r.fiscalQrData ? `<p><img alt="Fiscal QR" src="data:image/png;base64,${escapeHtml(r.fiscalQrData)}" style="max-width:220px" /></p>` : ""}
${r.fiscalLastErrorMessage ? `<p class="muted">Fiscal Error: ${escapeHtml(r.fiscalLastErrorCode || "")} ${escapeHtml(r.fiscalLastErrorMessage)}</p>` : ""}
</body></html>`;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(html);
  } catch (error) {
    next(error);
  }
};
