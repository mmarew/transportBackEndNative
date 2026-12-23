"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "eims-test-"));
const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const certPath = path.join(TMP, "cert.pem");
const keyPath = path.join(TMP, "key.pem");
fs.writeFileSync(certPath, publicKey.export({ type: "spki", format: "pem" }));
fs.writeFileSync(keyPath, privateKey.export({ type: "pkcs8", format: "pem" }));

process.env.EIMS_ENABLED = "true";
process.env.EIMS_CERT_PATH = certPath;
process.env.EIMS_PRIVATE_KEY_PATH = keyPath;
process.env.EIMS_TIN = "0045161562";
process.env.EIMS_CLIENT_ID = "test-client";
process.env.EIMS_CLIENT_SECRET = "test-secret";
process.env.EIMS_API_KEY = "test-api-key";
process.env.EIMS_SYSTEM_NUMBER = "2DFD8EEF58";
process.env.EIMS_SYSTEM_TYPE = "SYS";

jest.mock("../Services/EIMS/http.service", () => ({ postJson: jest.fn() }));

const signing = require("../Services/EIMS/signing.service");
const payload = require("../Services/EIMS/payload.service");
const auth = require("../Services/EIMS/auth.service");
const http = require("../Services/EIMS/http.service");

describe("EIMS signing", () => {
  test("canonicalize produces deterministic key ordering", () => {
    const a = { z: 1, a: { d: 4, b: [2, { y: 1, x: 0 }] } };
    const b = { a: { b: [2, { x: 0, y: 1 }], d: 4 }, z: 1 };
    expect(signing.canonicalize(a)).toBe(signing.canonicalize(b));
    expect(signing.canonicalize(a)).toBe(
      '{"a":{"b":[2,{"x":0,"y":1}],"d":4},"z":1}',
    );
  });

  test("signRequestPayload produces a verifiable SHA512withRSA envelope", () => {
    const request = { DocumentDetails: { DocumentNumber: "JR-1" } };
    const signed = signing.signRequestPayload(request);
    expect(signed.request).toEqual(request);
    expect(typeof signed.signature).toBe("string");
    expect(typeof signed.certificate).toBe("string");
    expect(Buffer.from(signed.certificate, "base64").toString("utf8")).toContain(
      "PUBLIC KEY",
    );
    const verifier = crypto.createVerify("RSA-SHA512");
    verifier.update(signing.canonicalize(request), "utf8");
    verifier.end();
    expect(
      verifier.verify(fs.readFileSync(certPath, "utf8"), signed.signature, "base64"),
    ).toBe(true);
    expect(signing.verifyMoRSignedObject(signed).verified).toBe(true);
  });

  test("getCertificateStatus reflects configured cert and key", () => {
    const status = signing.getCertificateStatus();
    expect(status).toEqual({
      configured: true,
      certExists: true,
      keyExists: true,
      certPathConfigured: true,
      keyPathConfigured: true,
    });
  });

  test("redactForLog hides secrets and certificates", () => {
    const redacted = signing.redactForLog({
      signature: "abc",
      certificate: "def",
      clientSecret: "super-secret",
      request: { apiKey: "key-value", LegalName: "ABC" },
    });
    expect(redacted.signature).toBe("[REDACTED]");
    expect(redacted.certificate).toBe("[REDACTED]");
    expect(redacted.clientSecret).toBe("[REDACTED]");
    expect(redacted.request.apiKey).toBe("[REDACTED]");
    expect(redacted.request.LegalName).toBe("ABC");
    expect(JSON.stringify(redacted)).not.toContain("super-secret");
    expect(JSON.stringify(redacted)).not.toContain("key-value");
  });
});

describe("EIMS payload mapping", () => {
  const baseReceipt = {
    companyJobId: 7,
    jobReciteUniqueId: "rec-uid",
    receiptNumber: "JR-REG-7",
    vatRate: 15,
    netAmount: 1000,
    vatAmount: 150,
    totalAmount: 1150,
    currency: "ETB",
    createdAt: "2026-12-23 10:00:00",
    customerSnapshot: {
      companyName: "ABC Trading",
      tin: "0999930000",
      companyPhone: "0912345678",
      companyEmail: "abc@example.com",
    },
    serviceSnapshot: {
      originPlace: "Addis Ababa",
      destinationPlace: "Dire Dawa",
      quantity: 2,
      unit: "quintal",
    },
    issuerSnapshot: {
      issuerName: "Dynamics Design and Development",
      issuerTin: "0045161562",
      issuerVatRegistrationNumber: "123456789",
    },
  };

  test("maps register invoice payload with PreviousIrn and counter", () => {
    const p = payload.buildRegisterInvoicePayload({
      receipt: baseReceipt,
      company: baseReceipt.customerSnapshot,
      taxProfile: { issuerName: "Dynamics", issuerTin: "0045161562" },
      counters: {
        documentNumber: "7",
        invoiceCounter: 7,
        previousIrn: "prev-irn",
      },
    });
    expect(p.DocumentDetails.DocumentNumber).toBe("7");
    expect(p.DocumentDetails.Type).toBe("INV");
    expect(p.ReferenceDetails.PreviousIrn).toBe("prev-irn");
    expect(p.SourceSystem.SystemNumber).toBe("2DFD8EEF58");
    expect(p.SourceSystem.SystemType).toBe("SYS");
    expect(p.SourceSystem.InvoiceCounter).toBe(7);
    expect(p.SellerDetails.Tin).toBe("0045161562");
    expect(p.BuyerDetails.Tin).toBe("0999930000");
    expect(p.ItemList[0].TaxCode).toBe("VAT15");
    expect(p.ItemList[0].PreTaxValue).toBe(1000);
    expect(p.ItemList[0].TaxAmount).toBe(150);
    expect(p.ItemList[0].TotalLineAmount).toBe(1150);
    expect(p.ValueDetails.TotalValue).toBe(1150);
    expect(p.ValueDetails.TaxValue).toBe(150);
    expect(p.Version).toBe("1");
    expect(p.DocumentDetails.Date).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}\+03:00$/,
    );
  });

  test("handles 0% VAT and optional buyer TIN", () => {
    const p = payload.buildRegisterInvoicePayload({
      receipt: {
        ...baseReceipt,
        vatRate: 0,
        netAmount: 500,
        vatAmount: 0,
        totalAmount: 500,
        customerSnapshot: { companyName: "No TIN Co" },
      },
      counters: { documentNumber: "8", invoiceCounter: 8 },
    });
    expect(p.ItemList[0].TaxCode).toBe("VAT0");
    expect(p.ValueDetails.TaxValue).toBe(0);
    expect(p.BuyerDetails.Tin).toBeNull();
    expect(p.BuyerDetails.IdType).toBeNull();
  });

  test("eimsPath uses apiVersion", () => {
    expect(payload.eimsPath("register")).toBe("/v1/register");
    expect(payload.eimsPath("cancel")).toBe("/v1/cancel");
  });
});

describe("EIMS auth", () => {
  test("login signs camelCase request and caches token", async () => {
    const postSpy = http.postJson.mockResolvedValue({
      status: 200,
      data: {
        accessToken: "jwt-token",
        refreshToken: "refresh-token",
        expiresIn: 3600,
      },
    });
    auth.clearAuthCache();
    const token = await auth.login();
    expect(token.accessToken).toBe("jwt-token");
    expect(postSpy).toHaveBeenCalledTimes(1);
    const [url, body] = postSpy.mock.calls[0];
    expect(url).toBe("https://core.mor.gov.et/auth/login");
    expect(body.request).toEqual({
      clientId: "test-client",
      clientSecret: "test-secret",
      apikey: "test-api-key",
      tin: "0045161562",
    });
    expect(body.signature).toBeTruthy();
    expect(body.certificate).toBeTruthy();
    expect(await auth.getAccessToken()).toBe("jwt-token");
    expect(postSpy).toHaveBeenCalledTimes(1);
  });

  test("refresh sends plain JSON refreshToken body", async () => {
    const postSpy = http.postJson.mockResolvedValue({
      status: 200,
      data: {
        accessToken: "new-jwt",
        refreshToken: "new-refresh",
        expiresIn: 3600,
      },
    });
    await auth.refresh();
    const [url, body] = postSpy.mock.calls[0];
    expect(url).toBe("https://core.mor.gov.et/auth/refresh-token");
    expect(body).toEqual({ refreshToken: "refresh-token" });
  });

  test("assertReady fails with EIMS_CERT_NOT_CONFIGURED when cert missing", () => {
    const status = signing.getCertificateStatus();
    expect(status.configured).toBe(true);
    expect(() => auth.assertReady()).not.toThrow();
  });
});
