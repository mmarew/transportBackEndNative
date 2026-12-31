"use strict";

jest.mock("dotenv", () => ({ config: jest.fn() }));
jest.mock("nodemailer", () => ({
  createTransport: jest.fn(),
}));
jest.mock("axios", () => ({
  post: jest.fn(),
}));

const ORIGINAL_ENV = { ...process.env };
const EMAIL_ENV_KEYS = [
  "NODE_ENV",
  "USE_TEST_OTP",
  "TEST_OTP",
  "SMTP_HOST",
  "SMTP_PORT",
  "SMTP_USER",
  "SMTP_PASS",
  "SMTP_FROM",
  "SMTP_FALLBACK_HOST",
  "SMTP_FALLBACK_PORT",
  "SMTP_FALLBACK_USER",
  "SMTP_FALLBACK_PASS",
  "EMAIL_API_PROVIDER",
  "EMAIL_API_KEY",
  "RESEND_API_KEY",
  "EMAIL_API_BASE_URL",
  "APP_API_URL",
  "BRAND_NAME",
];

function setEnv(values) {
  for (const key of EMAIL_ENV_KEYS) {
    delete process.env[key];
  }
  Object.assign(process.env, values);
}

// jest.resetModules() re-instantiates the mocked modules, so return the fresh
// mocks alongside the freshly loaded sender.
function loadSender() {
  jest.resetModules();
  return {
    ...require("../Utils/emailSender"),
    nodemailer: require("nodemailer"),
    axios: require("axios"),
  };
}

beforeEach(() => {
  setEnv({ NODE_ENV: "production" });
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("email delivery providers", () => {
  test("production refuses to report success when no provider is configured", async () => {
    const { sendEmail, nodemailer } = loadSender();
    const result = await sendEmail("customer@example.com", "Invoice", "Amount: 500");
    expect(result.status).toBe("error");
    expect(result.message).toMatch(/not configured/i);
    expect(nodemailer.createTransport).not.toHaveBeenCalled();
  });

  test("dev without provider keeps log-only behavior", async () => {
    setEnv({ NODE_ENV: "development" });
    const { sendEmail } = loadSender();
    const result = await sendEmail("customer@example.com", "Invoice", "Amount: 500");
    expect(result.status).toBe("success");
    expect(result.message).toMatch(/not configured/i);
  });

  test("TEST_OTP_ENABLED skips real dispatch even with SMTP configured", async () => {
    setEnv({
      NODE_ENV: "development",
      USE_TEST_OTP: "true",
      TEST_OTP: "101010",
      SMTP_HOST: "smtp.resend.com",
      SMTP_PORT: "465",
      SMTP_USER: "resend",
      SMTP_PASS: "re_secret",
    });
    const { sendEmail, nodemailer } = loadSender();
    const result = await sendEmail("customer@example.com", "OTP", "123456");
    expect(result.status).toBe("success");
    expect(result.message).toMatch(/test mode/i);
    expect(nodemailer.createTransport).not.toHaveBeenCalled();
  });

  test("sends over primary SMTP and supports both calling styles", async () => {
    setEnv({
      NODE_ENV: "production",
      SMTP_HOST: "smtp.resend.com",
      SMTP_PORT: "465",
      SMTP_USER: "resend",
      SMTP_PASS: "re_secret",
      SMTP_FROM: "Dynamics <no-reply@dynamicsroute.tech>",
    });
    const { sendEmail, nodemailer } = loadSender();
    nodemailer.createTransport.mockReturnValue({
      sendMail: jest.fn().mockResolvedValue({ messageId: "<abc@resend>" }),
    });

    const viaPositional = await sendEmail("a@example.com", "Subject", "Plain", "<b>HTML</b>");
    expect(viaPositional).toEqual({
      status: "success",
      message: "Email sent successfully",
      messageId: "<abc@resend>",
      provider: "smtp-primary",
    });

    const mail = nodemailer.createTransport.mock.results[0].value.sendMail.mock.calls[0][0];
    expect(mail.to).toBe("a@example.com");
    expect(mail.from).toBe("Dynamics <no-reply@dynamicsroute.tech>");
    expect(mail.html).toBe("<b>HTML</b>");
    expect(mail.attachments.some((a) => a.cid === "dynamics_logo")).toBe(true);

    const viaOptions = await sendEmail({
      to: "b@example.com",
      subject: "Invoice",
      text: "Total 500",
    });
    expect(viaOptions.status).toBe("success");
    const secondMail = nodemailer.createTransport.mock.results[0].value.sendMail.mock.calls[1][0];
    expect(secondMail.to).toBe("b@example.com");
  });

  test("falls back to secondary SMTP when primary fails", async () => {
    setEnv({
      NODE_ENV: "production",
      SMTP_HOST: "smtp.resend.com",
      SMTP_PORT: "465",
      SMTP_USER: "resend",
      SMTP_PASS: "re_secret",
      SMTP_FALLBACK_HOST: "smtp-relay.brevo.com",
      SMTP_FALLBACK_PORT: "587",
      SMTP_FALLBACK_USER: "no-reply@dynamicsroute.tech",
      SMTP_FALLBACK_PASS: "brevo_key",
    });
    const { sendEmail, nodemailer } = loadSender();
    nodemailer.createTransport
      .mockReturnValueOnce({
        sendMail: jest.fn().mockRejectedValue(new Error("535 Incorrect authentication data")),
      })
      .mockReturnValueOnce({
        sendMail: jest.fn().mockResolvedValue({ messageId: "<fallback@brevo>" }),
      });

    const result = await sendEmail("a@example.com", "Tracking", "Your goods are in transit");
    expect(result.status).toBe("success");
    expect(result.provider).toBe("smtp-fallback");
    expect(result.messageId).toBe("<fallback@brevo>");
  });

  test("returns error listing all providers when every transport fails", async () => {
    setEnv({
      NODE_ENV: "production",
      SMTP_HOST: "smtp.resend.com",
      SMTP_USER: "resend",
      SMTP_PASS: "re_secret",
      SMTP_FALLBACK_HOST: "smtp-relay.brevo.com",
      SMTP_FALLBACK_USER: "user",
      SMTP_FALLBACK_PASS: "pass",
    });
    const { sendEmail, nodemailer } = loadSender();
    nodemailer.createTransport.mockReturnValue({
      sendMail: jest.fn().mockRejectedValue(new Error("connection refused")),
    });
    const result = await sendEmail("a@example.com", "Tracking", "update");
    expect(result.status).toBe("error");
    expect(result.message).toMatch(/smtp-primary/);
    expect(result.message).toMatch(/smtp-fallback/);
  });

  test("uses Resend HTTP API when configured and reports configured providers", async () => {
    setEnv({
      NODE_ENV: "production",
      EMAIL_API_PROVIDER: "resend",
      EMAIL_API_KEY: "re_test_key",
    });
    const { sendEmail, getEmailProviders, axios } = loadSender();
    axios.post.mockResolvedValue({ data: { id: "resend-message-id" } });

    expect(getEmailProviders()).toEqual([
      { name: "resend-api", type: "resend", host: "https://api.resend.com", port: 443 },
    ]);

    const result = await sendEmail("a@example.com", "OTP", "Your code is 123456");
    expect(result.status).toBe("success");
    expect(result.provider).toBe("resend-api");
    expect(axios.post).toHaveBeenCalledWith(
      "https://api.resend.com/emails",
      expect.objectContaining({
        to: ["a@example.com"],
        subject: "OTP",
        text: "Your code is 123456",
      }),
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer re_test_key" }),
      }),
    );
  });
});

describe("transactional email templates", () => {
  test("escapes customer-supplied fields in HTML", () => {
    const templates = require("../Utils/emailTemplates");
    const { html } = templates.receiptInvoiceTemplate({
      receiptNumber: "<script>alert(1)</script>",
      customerName: 'Abebe "Test" & Co',
      grossAmount: 500000,
      totalAmount: 500000,
    });
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("Abebe &quot;Test&quot; &amp; Co");
    expect(html).toContain("ETB 500,000.00");
  });

  test("renders OTP, tracking, assignment, cancellation and delivery templates", () => {
    const t = require("../Utils/emailTemplates");
    expect(t.otpTemplate({ otp: "482913" }).text).toContain("482913");
    expect(
      t.emailVerificationTemplate({ link: "https://app.dynamicsroute.tech/verify?token=x" }).html,
    ).toContain("Verify email address");
    expect(
      t.trackingUpdateTemplate({
        status: "IN_TRANSIT",
        journeyNumber: "J-100",
        driverName: "Driver One",
      }).text,
    ).toContain("IN_TRANSIT");
    expect(t.assignmentNoticeTemplate({ status: "Driver accepted" }).subject).toMatch(/assignment/i);
    expect(t.cancellationNoticeTemplate({ reason: "No goods" }).text).toContain("No goods");
    expect(t.deliveryConfirmationTemplate({ receiptNumber: "001" }).subject).toContain("001");
  });
});
