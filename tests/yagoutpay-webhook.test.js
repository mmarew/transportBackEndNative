"use strict";

// YagoutPay signs "{t}.{rawBody}" with HMAC-SHA256 and sends
// `X-YagoutPay-Signature: t=…,v1=…`. These tests cover the verification helper
// that guards the deposit-crediting webhook.
const crypto = require("crypto");
const {
  verifyWebhookSignature,
  parseSignatureHeader,
  formatPhoneNumberForYagoutPay,
} = require("../Utils/YagoutPayService");

const SECRET = "whsec_test_secret";

const sign = (rawBody, timestamp, secret = SECRET) => {
  const v1 = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`, "utf8")
    .digest("hex");
  return `t=${timestamp},v1=${v1}`;
};

const nowSeconds = () => Math.floor(Date.now() / 1000);

describe("YagoutPay webhook signature verification", () => {
  const rawBody = JSON.stringify({
    id: "evt_1",
    type: "checkout.completed",
    data: { sessionId: "cs_1", requestId: "deposit-1", amount: 250, currency: "ETB" },
  });

  test("accepts a delivery signed with the endpoint secret", () => {
    const header = sign(rawBody, nowSeconds());
    expect(verifyWebhookSignature(rawBody, header, SECRET)).toEqual({ valid: true });
  });

  test("accepts a Buffer body, since the route keeps the raw bytes", () => {
    const header = sign(rawBody, nowSeconds());
    expect(verifyWebhookSignature(Buffer.from(rawBody), header, SECRET).valid).toBe(
      true,
    );
  });

  test("rejects a body changed after signing", () => {
    const header = sign(rawBody, nowSeconds());
    const tampered = rawBody.replace('"amount":250', '"amount":1');
    expect(verifyWebhookSignature(tampered, header, SECRET)).toEqual({
      valid: false,
      reason: "SIGNATURE_MISMATCH",
    });
  });

  test("rejects a delivery signed with a different secret", () => {
    const header = sign(rawBody, nowSeconds(), "whsec_attacker");
    expect(verifyWebhookSignature(rawBody, header, SECRET).valid).toBe(false);
  });

  test("rejects a stale timestamp (replay window)", () => {
    const staleTs = nowSeconds() - 3600;
    const header = sign(rawBody, staleTs);
    expect(verifyWebhookSignature(rawBody, header, SECRET)).toEqual({
      valid: false,
      reason: "STALE_TIMESTAMP",
    });
  });

  test("rejects malformed, missing or secret-less deliveries", () => {
    expect(verifyWebhookSignature(rawBody, "nonsense", SECRET)).toEqual({
      valid: false,
      reason: "MALFORMED_SIGNATURE",
    });
    expect(verifyWebhookSignature(rawBody, undefined, SECRET).valid).toBe(false);
    expect(verifyWebhookSignature(rawBody, sign(rawBody, nowSeconds()), "").valid).toBe(
      false,
    );
  });

  test("parses the signature header", () => {
    expect(parseSignatureHeader("t=1710000000,v1=ABCDEF")).toEqual({
      timestamp: "1710000000",
      signature: "abcdef",
    });
    expect(parseSignatureHeader("t=x,v1=y")).toBeNull();
  });
});

describe("YagoutPay phone formatting", () => {
  test("normalizes Ethiopian mobile formats to 251…", () => {
    expect(formatPhoneNumberForYagoutPay("0912345678")).toBe("251912345678");
    expect(formatPhoneNumberForYagoutPay("251912345678")).toBe("251912345678");
    expect(formatPhoneNumberForYagoutPay("+251 912 345 678")).toBe("251912345678");
    expect(formatPhoneNumberForYagoutPay("912345678")).toBe("251912345678");
  });

  test("returns null when no phone is supplied", () => {
    expect(formatPhoneNumberForYagoutPay("")).toBeNull();
    expect(formatPhoneNumberForYagoutPay(undefined)).toBeNull();
  });
});
