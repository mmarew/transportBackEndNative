"use strict";

// Regression coverage for the SantimPay gateway HTTP client.
//
// SantimPay is fronted by Cloudflare, which answers requests that carry the
// default `axios/<version>` User-Agent with a 403 HTML challenge. That made
// every status lookup fail, so cancelled payments stayed PENDING forever even
// though reconciliation was running. These assertions keep the outbound
// request looking like an API client.

jest.mock("axios", () => ({ post: jest.fn() }));
jest.mock("jsonwebtoken", () => ({ sign: jest.fn(() => "signed-token") }));
jest.mock("../Utils/logger", () => ({
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
}));
jest.mock("../Utils/Config", () => ({
  REDIS: { URL: "redis://localhost:6379" },
  SANTIMPAY: {
    MERCHANT_ID: "merchant-1",
    PRIVATE_KEY: "not-a-real-key",
    BASE_URL: "https://services.santimpay.com/api/v1/gateway",
    WEBHOOK_PUBLIC_KEY: "",
  },
}));

const axios = require("axios");
const { checkTransactionStatus } = require("../Utils/SantimPayService");

const DEPOSIT_ID = "3e24641b-7f41-4606-b51a-5d7972fc959f";

describe("SantimPay status request", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    axios.post.mockResolvedValue({ status: 200, data: { Status: "FAILED" } });
  });

  it("does not use the axios default User-Agent that Cloudflare blocks", async () => {
    await checkTransactionStatus(DEPOSIT_ID);

    const [url, body, config] = axios.post.mock.calls[0];
    expect(url).toBe(
      "https://services.santimpay.com/api/v1/gateway/fetch-transaction-status",
    );
    expect(body).toEqual(
      expect.objectContaining({ id: DEPOSIT_ID, fullParams: true }),
    );
    expect(config?.headers?.["User-Agent"]).toBeTruthy();
    expect(config.headers["User-Agent"]).not.toMatch(/^axios\//i);
    expect(config.headers.Accept).toBe("application/json");
    expect(config.headers["Content-Type"]).toBe("application/json");
    expect(config.timeout).toBeGreaterThan(0);
  });

  it("returns the transaction payload on success", async () => {
    await expect(checkTransactionStatus(DEPOSIT_ID)).resolves.toEqual({
      Status: "FAILED",
    });
  });

  it("reports a concise error when the gateway answers with an HTML page", async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: "<!DOCTYPE html><html><body>challenge</body></html>",
    });

    await expect(checkTransactionStatus(DEPOSIT_ID)).rejects.toThrow(
      /non-JSON response \(HTTP 200\)/,
    );
  });

  it("does not leak a Cloudflare challenge body from a blocked request", async () => {
    axios.post.mockRejectedValue({
      response: {
        status: 403,
        data: "<!DOCTYPE html><html><body>Attention Required</body></html>",
      },
    });

    await expect(checkTransactionStatus(DEPOSIT_ID)).rejects.toThrow(
      /non-JSON response \(HTTP 403\)/,
    );
  });
});
