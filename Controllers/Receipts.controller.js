"use strict";

const ServerResponder = require("../Utils/ServerResponder");
const { executeInTransaction } = require("../Utils/DatabaseTransaction");
const receiptService = require("../Services/Receipts");

exports.generateReceipt = async (req, res, next) => {
  try {
    const result = await executeInTransaction(async () => {
      return await receiptService.generateReceipt(req.body, req.user);
    });
    ServerResponder(res, result);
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

exports.voidReceipt = async (req, res, next) => {
  try {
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
<h3>To (Company)</h3><p>${escapeHtml(c.companyName)}<br/>TIN: ${escapeHtml(c.tin)}<br/>${escapeHtml(c.companyAddress)}<br/>${escapeHtml(c.companyPhone)}</p>
<table><thead><tr><th>Description</th><th>Qty</th><th>Unit</th><th>Amount</th></tr></thead>
<tbody><tr><td>${escapeHtml(description)}</td><td>${escapeHtml(s.quantity || 1)}</td><td>${escapeHtml(s.unit || "trip")}</td><td>${escapeHtml(r.totalAmount)}</td></tr></tbody></table>
<p><strong>Net:</strong> ${escapeHtml(r.netAmount)} &nbsp; <strong>VAT (${escapeHtml(r.vatRate)}% ${escapeHtml(r.vatMode)}):</strong> ${escapeHtml(r.vatAmount)} &nbsp; <strong>Total:</strong> ${escapeHtml(r.totalAmount)} ${escapeHtml(r.currency || "ETB")}</p>
<p class="muted">Fiscal Ref: ${escapeHtml(r.fiscalReceiptNumber || r.fiscalReceiptId)} ${r.fiscalQrData ? "QR: " + escapeHtml(r.fiscalQrData) : ""}</p>
</body></html>`;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(html);
  } catch (error) {
    next(error);
  }
};
