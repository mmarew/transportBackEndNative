"use strict";

/**
 * Transactional email delivery for Dokploy / Hostinger VPS deployments.
 *
 * Supports, in priority order:
 *   1. Resend HTTP API  (EMAIL_API_PROVIDER=resend + EMAIL_API_KEY)
 *   2. Primary SMTP     (SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASS)
 *      - Resend SMTP: smtp.resend.com:465, user "resend", pass = re_... key
 *      - Brevo SMTP:  smtp-relay.brevo.com:587, user = Brevo login, pass = SMTP key
 *   3. Fallback SMTP    (SMTP_FALLBACK_*)
 *
 * If the primary provider fails, the next configured provider is tried before
 * returning an error. All existing callers of sendEmail(to, subject, body, html)
 * keep working unchanged; pass an options object or a 5th `options` argument to
 * supply attachments / replyTo.
 */

const fs = require("fs");
const path = require("path");
const axios = require("axios");
const nodemailer = require("nodemailer");
const logger = require("./logger");
const Config = require("./Config");

const SMTP_STARTTLS_PORT = 587;
const SMTP_IMPLICIT_TLS_PORT = 465;
const HTTPS_PORT = 443;

const BRAND_ICONS = [
  { filename: "DynamicsIcon.png", cid: "dynamics_logo" },
  { filename: "whatsapp_icon.png", cid: "whatsapp_icon" },
  { filename: "telegram_icon.png", cid: "telegram_icon" },
  { filename: "phone_icon.png", cid: "phone_icon" },
];

function brandAttachments() {
  return BRAND_ICONS.map((icon) => ({
    filename: icon.filename,
    path: path.join(__dirname, "../Assets", icon.filename),
    cid: icon.cid,
  })).filter((icon) => {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed Assets directory
    return fs.existsSync(icon.path);
  });
}

function buildProviders() {
  const { SMTP } = Config;
  const providers = [];

  if (SMTP.API_PROVIDER === "resend" && SMTP.API_KEY) {
    providers.push({ name: "resend-api", type: "resend" });
  }
  if (SMTP.HOST && SMTP.USER && SMTP.PASS) {
    providers.push({
      name: "smtp-primary",
      type: "smtp",
      config: {
        host: SMTP.HOST,
        port: Number(SMTP.PORT) || SMTP_STARTTLS_PORT,
        secure: Number(SMTP.PORT) === SMTP_IMPLICIT_TLS_PORT,
        auth: { user: SMTP.USER, pass: SMTP.PASS },
        connectionTimeout: SMTP.TIMEOUT_MS,
        greetingTimeout: SMTP.TIMEOUT_MS,
        socketTimeout: SMTP.TIMEOUT_MS,
      },
    });
  }
  if (SMTP.FALLBACK_HOST && SMTP.FALLBACK_USER && SMTP.FALLBACK_PASS) {
    providers.push({
      name: "smtp-fallback",
      type: "smtp",
      config: {
        host: SMTP.FALLBACK_HOST,
        port: Number(SMTP.FALLBACK_PORT) || SMTP_STARTTLS_PORT,
        secure: Number(SMTP.FALLBACK_PORT) === SMTP_IMPLICIT_TLS_PORT,
        auth: { user: SMTP.FALLBACK_USER, pass: SMTP.FALLBACK_PASS },
        connectionTimeout: SMTP.TIMEOUT_MS,
        greetingTimeout: SMTP.TIMEOUT_MS,
        socketTimeout: SMTP.TIMEOUT_MS,
      },
    });
  }

  return providers;
}

async function sendViaResendApi({ from, to, subject, text, html, attachments, replyTo }) {
  const { SMTP } = Config;
  const baseUrl = (SMTP.API_BASE_URL || "https://api.resend.com").replace(/\/+$/, "");
  const payload = {
    from,
    to: [to],
    subject,
    html: html || text,
    text,
  };
  if (replyTo) {payload.reply_to = replyTo;}

  // Resend inline images use cid: references; attach local assets as base64.
  const apiAttachments = [];
  for (const item of attachments || []) {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- project Assets / caller-supplied paths
    if (item.path && fs.existsSync(item.path)) {
      apiAttachments.push({
        filename: item.filename || path.basename(item.path),
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- project Assets / caller-supplied paths
        content: fs.readFileSync(item.path).toString("base64"),
        cid: item.cid,
      });
    } else if (item.content) {
      apiAttachments.push(item);
    }
  }
  if (apiAttachments.length) {payload.attachments = apiAttachments;}

  const response = await axios.post(`${baseUrl}/emails`, payload, {
    headers: {
      Authorization: `Bearer ${SMTP.API_KEY}`,
      "Content-Type": "application/json",
    },
    timeout: SMTP.TIMEOUT_MS,
  });
  return response.data && response.data.id ? response.data.id : "resend-accepted";
}

async function sendViaSmtp(provider, { from, to, subject, text, html, attachments, replyTo }) {
  const transporter = nodemailer.createTransport(provider.config);
  const info = await transporter.sendMail({
    from,
    to,
    subject,
    text,
    html: html || text,
    ...(replyTo ? { replyTo } : {}),
    attachments,
  });
  return info.messageId;
}

/**
 * Sends a real email using the first working configured provider.
 *
 * @param {string|Object} to      - Recipient email, or a full options object.
 * @param {string} subject        - Email subject
 * @param {string} body           - Plain-text body
 * @param {string} html           - Optional HTML body
 * @param {Object} options        - Optional { attachments, replyTo }
 * @returns {Promise<Object>} { status, message, messageId?, provider? }
 */
const sendEmail = async (to, subject, body, html = null, options = {}) => {
  if (typeof to === "object" && to !== null) {
    const opts = to;
    to = opts.to;
    subject = opts.subject;
    body = opts.text || opts.body;
    html = opts.html;
    options = opts;
  }

  // DEV/TEST: when TEST_OTP_ENABLED is on the fixed test OTP is already known,
  // so do NOT deliver OTPs / verification emails to real users. Production
  // (TEST_OTP_ENABLED off) always sends real email.
  if (Config.TEST_OTP_ENABLED) {
    logger.info("[DEV] Email dispatch skipped (TEST_OTP_ENABLED)", {
      to,
      subject,
    });
    return {
      status: "success",
      message: "Email sent successfully (test mode, no email)",
    };
  }

  try {
    if (!to) {
      logger.warn("Attempted to send email without recipient address");
      return { status: "error", message: "Recipient email is required" };
    }

    const { SMTP } = Config;
    const providers = buildProviders();
    const from = SMTP.FROM || `"${Config.BRAND_NAME}" <${SMTP.USER || "no-reply@dynamicsroute.tech"}>`;

    if (!providers.length) {
      // Never silently claim success in production — that hides broken OTP
      // and invoice delivery. Local development can still log-only.
      if (process.env.NODE_ENV === "production") {
        logger.error("Email delivery is not configured in production", {
          to,
          subject,
        });
        return {
          status: "error",
          message: "Email delivery is not configured",
        };
      }
      logger.warn("📧 [EMAIL LOGGED (NOT CONFIGURED)]", { to, subject });
      return {
        status: "success",
        message: "Email sending is not configured. Logged to console instead.",
      };
    }

    const attachments = [...brandAttachments(), ...(options.attachments || [])];
    const mail = {
      from,
      to,
      subject,
      text: body,
      html: html || body,
      attachments,
      replyTo: options.replyTo,
    };

    const errors = [];
    for (const provider of providers) {
      try {
        const messageId =
          provider.type === "resend"
            ? await sendViaResendApi(mail)
            : await sendViaSmtp(provider, mail);

        logger.info("📧 [EMAIL SENT]", {
          provider: provider.name,
          messageId,
          to,
          subject,
        });
        return {
          status: "success",
          message: "Email sent successfully",
          messageId,
          provider: provider.name,
        };
      } catch (error) {
        errors.push(`${provider.name}: ${error.message}`);
        logger.warn("📧 [EMAIL PROVIDER FAILED]", {
          provider: provider.name,
          to,
          subject,
          error: error.message,
        });
      }
    }

    const message = `Email delivery failed (${errors.join(" | ")})`;
    logger.error("Error in sendEmail", { error: message });
    return { status: "error", message };
  } catch (error) {
    logger.error("Error in sendEmail", { error: error.message });
    return { status: "error", message: error.message };
  }
};

/**
 * Lists configured delivery providers (without secrets) for diagnostics.
 */
function getEmailProviders() {
  return buildProviders().map(({ name, type, config }) => ({
    name,
    type,
    host: config ? config.host : (Config.SMTP.API_BASE_URL || "https://api.resend.com"),
    port: config ? config.port : HTTPS_PORT,
  }));
}

/**
 * Verifies the primary configured SMTP transport without sending a message.
 */
async function verifyEmailTransport() {
  const providers = buildProviders();
  if (!providers.length) {
    return { status: "error", message: "No email provider configured" };
  }
  const smtp = providers.find((p) => p.type === "smtp");
  if (!smtp) {
    return { status: "success", provider: "resend-api", message: "Resend API key configured" };
  }
  try {
    await nodemailer.createTransport(smtp.config).verify();
    return { status: "success", provider: smtp.name, message: "SMTP connection verified" };
  } catch (error) {
    return { status: "error", provider: smtp.name, message: error.message };
  }
}

module.exports = { sendEmail, getEmailProviders, verifyEmailTransport };
