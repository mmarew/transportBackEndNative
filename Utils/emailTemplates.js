"use strict";

/**
 * Branded transactional email templates for customers (invoice/receipt,
 * goods tracking, OTP, verification, assignment and delivery notices).
 *
 * Every template returns { subject, text, html } and is safe to pass directly
 * to Utils/emailSender.js sendEmail(). All dynamic values are HTML-escaped so
 * customer-supplied names/addresses cannot inject markup.
 */

const Config = require("./Config");

const BRAND = Config.BRAND_NAME || "Dynamics Transport";
const APP_URL = Config.APP_API_URL || "https://app.dynamicsroute.tech";

function escapeHtml(value) {
  if (value === null || value === undefined) {return "";}
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatMoney(amount, currency = "ETB") {
  const num = Number(amount);
  if (!Number.isFinite(num)) {return escapeHtml(amount ?? "");}
  return `${escapeHtml(currency)} ${num.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatDate(value) {
  if (!value) {return "";}
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {return escapeHtml(value);}
  return date.toLocaleString("en-GB", {
    timeZone: "Africa/Addis_Ababa",
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function wrapHtml({ title, heading, bodyHtml }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;padding:0;background:#f4f6f8;font-family:Arial,Helvetica,sans-serif;color:#1f2937;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:24px 0;">
    <tr><td align="center">
      <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:10px;overflow:hidden;border:1px solid #e5e7eb;">
        <tr>
          <td style="background:#0f3d5e;padding:20px 28px;color:#ffffff;">
            <img src="cid:dynamics_logo" alt="${escapeHtml(BRAND)}" height="32" style="height:32px;vertical-align:middle;margin-right:10px;" />
            <strong style="font-size:18px;vertical-align:middle;">${escapeHtml(BRAND)}</strong>
          </td>
        </tr>
        <tr>
          <td style="padding:28px;">
            <h1 style="margin:0 0 16px;font-size:22px;color:#0f3d5e;">${escapeHtml(heading)}</h1>
            ${bodyHtml}
          </td>
        </tr>
        <tr>
          <td style="background:#f9fafb;padding:16px 28px;border-top:1px solid #e5e7eb;font-size:12px;color:#6b7280;">
            <p style="margin:0 0 8px;">This is an automated message from ${escapeHtml(BRAND)}. Please do not reply directly to this email.</p>
            <p style="margin:0;">
              <a href="${escapeHtml(APP_URL)}" style="color:#0f3d5e;text-decoration:none;">${escapeHtml(APP_URL)}</a>
              &nbsp;·&nbsp;
              <a href="https://t.me/dynamicsroute" style="color:#0f3d5e;text-decoration:none;">Telegram</a>
              &nbsp;·&nbsp;
              <a href="https://wa.me/251983222221" style="color:#0f3d5e;text-decoration:none;">WhatsApp</a>
            </p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

function button(url, label) {
  const safeUrl = escapeHtml(url);
  return `<p style="margin:24px 0;">
    <a href="${safeUrl}" style="display:inline-block;background:#0f3d5e;color:#ffffff !important;padding:12px 24px;border-radius:6px;text-decoration:none;font-weight:bold;">
      ${escapeHtml(label)}
    </a>
  </p>`;
}

function row(label, value) {
  return `<tr>
    <td style="padding:8px 12px;border-bottom:1px solid #e5e7eb;color:#6b7280;width:45%;">${escapeHtml(label)}</td>
    <td style="padding:8px 12px;border-bottom:1px solid #e5e7eb;font-weight:bold;">${escapeHtml(value ?? "")}</td>
  </tr>`;
}

function detailsTable(rows) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e5e7eb;border-radius:8px;border-collapse:collapse;margin:16px 0;font-size:14px;">
    ${rows.map(([label, value]) => row(label, value)).join("")}
  </table>`;
}

function otpTemplate({ otp, purpose = "login", expiresInMinutes = 10 }) {
  const safeOtp = escapeHtml(otp);
  const safePurpose = escapeHtml(purpose);
  return {
    subject: `${BRAND}: Your verification code`,
    text: `Your ${safePurpose} verification code is ${safeOtp}. It expires in ${expiresInMinutes} minutes. Do not share this code with anyone.`,
    html: wrapHtml({
      title: "Verification code",
      heading: "Your verification code",
      bodyHtml: `
        <p>Use the code below to complete your ${safePurpose} verification:</p>
        <p style="margin:24px 0;font-size:32px;letter-spacing:8px;font-weight:bold;color:#0f3d5e;text-align:center;background:#f0f6fa;padding:18px;border-radius:8px;">${safeOtp}</p>
        <p style="color:#6b7280;">This code expires in <strong>${expiresInMinutes} minutes</strong>. Never share it with anyone, including ${BRAND} staff.</p>`,
    }),
  };
}

function emailVerificationTemplate({ link, expiresInHours = 2 }) {
  return {
    subject: `Verify your ${BRAND} email address`,
    text: `Please verify your email address by opening this link: ${link}\n\nThis link expires in ${expiresInHours} hours.`,
    html: wrapHtml({
      title: "Verify your email",
      heading: "Verify your email address",
      bodyHtml: `
        <p>Thanks for registering with ${BRAND}. Confirm your email address to secure your account:</p>
        ${button(link, "Verify email address")}
        <p style="color:#6b7280;">This link expires in <strong>${expiresInHours} hours</strong>. If you didn't create an account, you can ignore this email.</p>`,
    }),
  };
}

function receiptInvoiceTemplate({
  receiptNumber,
  customerName,
  companyName,
  journeyInfo,
  grossAmount,
  taxAmount,
  totalAmount,
  issuedAt,
  downloadUrl,
  currency = "ETB",
}) {
  const rows = [
    ["Receipt number", receiptNumber],
    ["Customer", customerName],
    ["Transport company", companyName],
    ["Journey", journeyInfo],
    ["Gross amount", formatMoney(grossAmount, currency)],
    ...(taxAmount !== undefined && taxAmount !== null
      ? [["Tax", formatMoney(taxAmount, currency)]]
      : []),
    ["Total", formatMoney(totalAmount ?? grossAmount, currency)],
    ["Issued at", formatDate(issuedAt)],
  ];

  return {
    subject: `${BRAND}: Invoice / Receipt ${receiptNumber || ""}`.trim(),
    text: [
      `Your receipt is ready.`,
      ...rows.map(([label, value]) => `${label}: ${value}`),
      downloadUrl ? `Download: ${downloadUrl}` : null,
    ]
      .filter(Boolean)
      .join("\n"),
    html: wrapHtml({
      title: "Invoice / Receipt",
      heading: "Your receipt is ready",
      bodyHtml: `
        <p>Thank you for using ${BRAND}. Below is a summary of your invoice/receipt.</p>
        ${detailsTable(rows)}
        ${downloadUrl ? button(downloadUrl, "Download receipt PDF") : ""}
        <p style="color:#6b7280;">Keep this email for your records.</p>`,
    }),
  };
}

function trackingUpdateTemplate({
  status,
  journeyNumber,
  origin,
  destination,
  driverName,
  vehiclePlate,
  eta,
  message,
  trackingUrl,
}) {
  const rows = [
    ["Status", status],
    ["Journey", journeyNumber],
    ...(origin ? [["From", origin]] : []),
    ...(destination ? [["To", destination]] : []),
    ...(driverName ? [["Driver", driverName]] : []),
    ...(vehiclePlate ? [["Vehicle plate", vehiclePlate]] : []),
    ...(eta ? [["Estimated arrival", formatDate(eta)]] : []),
  ];

  return {
    subject: `${BRAND}: Goods tracking update — ${status || "Journey update"}`,
    text: [
      `Your goods tracking status: ${status || "updated"}.`,
      ...rows.map(([label, value]) => `${label}: ${value}`),
      message,
      trackingUrl ? `Track: ${trackingUrl}` : null,
    ]
      .filter(Boolean)
      .join("\n"),
    html: wrapHtml({
      title: "Goods tracking update",
      heading: "Goods tracking update",
      bodyHtml: `
        <p>${escapeHtml(message || "Your shipment status has been updated.")}</p>
        ${detailsTable(rows)}
        ${trackingUrl ? button(trackingUrl, "Track your shipment") : ""}`,
    }),
  };
}

function assignmentNoticeTemplate({ roleName, status, journeyInfo, actionUrl }) {
  return {
    subject: `${BRAND}: Journey assignment — ${status || "update"}`,
    text: [
      `${roleName || "Your"} assignment update: ${status || "updated"}.`,
      journeyInfo ? `Journey: ${journeyInfo}` : null,
      actionUrl ? `Open: ${actionUrl}` : null,
    ]
      .filter(Boolean)
      .join("\n"),
    html: wrapHtml({
      title: "Assignment update",
      heading: "Assignment update",
      bodyHtml: `
        <p>Hello ${escapeHtml(roleName || "there")},</p>
        <p>${escapeHtml(status || "Your journey assignment has been updated.")}</p>
        ${journeyInfo ? `<p><strong>Journey:</strong> ${escapeHtml(journeyInfo)}</p>` : ""}
        ${actionUrl ? button(actionUrl, "View in app") : ""}`,
    }),
  };
}

function cancellationNoticeTemplate({ journeyInfo, reason }) {
  return {
    subject: `${BRAND}: Journey cancellation notice`,
    text: [
      "A journey was cancelled.",
      journeyInfo ? `Journey: ${journeyInfo}` : null,
      reason ? `Reason: ${reason}` : null,
    ]
      .filter(Boolean)
      .join("\n"),
    html: wrapHtml({
      title: "Journey cancelled",
      heading: "Journey cancellation notice",
      bodyHtml: `
        <p>A journey has been cancelled.</p>
        ${detailsTable([
          ["Journey", journeyInfo],
          ["Reason", reason || "Not specified"],
        ])}`,
    }),
  };
}

function deliveryConfirmationTemplate({ receiptNumber, journeyInfo, deliveredAt, trackingUrl }) {
  return {
    subject: `${BRAND}: Delivery confirmed${receiptNumber ? ` — ${receiptNumber}` : ""}`,
    text: [
      "Your goods have been delivered and confirmed.",
      receiptNumber ? `Receipt: ${receiptNumber}` : null,
      journeyInfo ? `Journey: ${journeyInfo}` : null,
      deliveredAt ? `Delivered at: ${formatDate(deliveredAt)}` : null,
      trackingUrl ? `View details: ${trackingUrl}` : null,
    ]
      .filter(Boolean)
      .join("\n"),
    html: wrapHtml({
      title: "Delivery confirmed",
      heading: "Delivery confirmed",
      bodyHtml: `
        <p>Your shipment has been delivered and signed off.</p>
        ${detailsTable([
          ["Receipt", receiptNumber],
          ["Journey", journeyInfo],
          ["Delivered at", formatDate(deliveredAt)],
        ])}
        ${trackingUrl ? button(trackingUrl, "View delivery details") : ""}`,
    }),
  };
}

module.exports = {
  escapeHtml,
  formatMoney,
  formatDate,
  otpTemplate,
  emailVerificationTemplate,
  receiptInvoiceTemplate,
  trackingUpdateTemplate,
  assignmentNoticeTemplate,
  cancellationNoticeTemplate,
  deliveryConfirmationTemplate,
};
