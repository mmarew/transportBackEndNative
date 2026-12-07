"use strict";

// The gateway and the merchant use different key pairs. Callbacks are signed
// by SantimPay (gateway key) and verified against SANTIMPAY_WEBHOOK_PUBLIC_KEY,
// while our outbound requests are signed with the merchant private key.
jest.mock("../Utils/Config", () => {
  const actual = jest.requireActual("../Utils/Config");
  const crypto = require("crypto");
  const makeKeyPair = () =>
    crypto.generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
  const merchant = makeKeyPair();
  const gateway = makeKeyPair();
  return {
    ...actual,
    SANTIMPAY: {
      MERCHANT_ID: "merchant-test",
      PRIVATE_KEY: merchant.privateKey,
      WEBHOOK_PUBLIC_KEY: gateway.publicKey,
      BASE_URL: "https://testapi.santimpay.com/v1/gateway",
      SUCCESS_REDIRECT_URL: "https://example.test/success",
      FAILURE_REDIRECT_URL: "https://example.test/failure",
      CANCEL_REDIRECT_URL: "https://example.test/cancel",
      WEBHOOK_URL: "https://example.test/webhook",
      __gatewayPrivateKey: gateway.privateKey,
      __merchantPrivateKey: merchant.privateKey,
      __untrustedPrivateKey: makeKeyPair().privateKey,
    },
  };
});

const jwt = require("jsonwebtoken");
const Config = require("../Utils/Config");
const { verifyWebhookToken } = require("../Utils/SantimPayService");

const signWith = (privateKey, payload) =>
  jwt.sign(JSON.stringify(payload), privateKey, { algorithm: "ES256" });

const signWithGateway = (payload) =>
  signWith(Config.SANTIMPAY.__gatewayPrivateKey, payload);

describe("SantimPay webhook signature verification", () => {
  const body = {
    txnId: "TXN-1",
    thirdPartyId: "deposit-1",
    Status: "COMPLETED",
    amount: 25.5,
  };

  test("accepts a callback signed by SantimPay when the body matches", () => {
    const token = signWithGateway(body);
    expect(verifyWebhookToken(token, body)).toBe(true);
  });

  test("rejects a body field that was tampered with after signing", () => {
    const token = signWithGateway(body);
    expect(verifyWebhookToken(token, { ...body, amount: 1 })).toBe(false);
    expect(
      verifyWebhookToken(token, { ...body, thirdPartyId: "another-deposit" }),
    ).toBe(false);
  });

  test("rejects a body carrying a field the token never signed", () => {
    const token = signWithGateway({ txnId: body.txnId, amount: body.amount });
    expect(verifyWebhookToken(token, body)).toBe(false);
  });

  test("rejects a token signed by a key SantimPay did not use", () => {
    const token = signWith(Config.SANTIMPAY.__untrustedPrivateKey, body);
    expect(verifyWebhookToken(token, body)).toBe(false);
  });

  test("rejects a callback for a different merchant", () => {
    const payload = { ...body, merId: "another-merchant" };
    const token = signWithGateway(payload);
    expect(verifyWebhookToken(token, payload)).toBe(false);
  });

  test("accepts a legacy self-signed token using the Status/status alias", () => {
    const legacyBody = { txnId: "TXN-LEGACY", amount: 5, Status: "COMPLETED" };
    const token = signWith(Config.SANTIMPAY.__merchantPrivateKey, {
      txnId: "TXN-LEGACY",
      amount: 5,
      status: "COMPLETED",
    });
    expect(verifyWebhookToken(token, legacyBody)).toBe(true);
  });

  test("rejects a missing or malformed token", () => {
    expect(verifyWebhookToken(undefined, body)).toBe(false);
    expect(verifyWebhookToken("not-a-jwt", body)).toBe(false);
  });
});
