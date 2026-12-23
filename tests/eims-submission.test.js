"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "eims-submit-test-"));
const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
fs.writeFileSync(
  path.join(TMP, "cert.pem"),
  publicKey.export({ type: "spki", format: "pem" }),
);
fs.writeFileSync(
  path.join(TMP, "key.pem"),
  privateKey.export({ type: "pkcs8", format: "pem" }),
);

process.env.EIMS_ENABLED = "true";
process.env.EIMS_CERT_PATH = path.join(TMP, "cert.pem");
process.env.EIMS_PRIVATE_KEY_PATH = path.join(TMP, "key.pem");
process.env.EIMS_TIN = "0045161562";
process.env.EIMS_CLIENT_ID = "test-client";
process.env.EIMS_CLIENT_SECRET = "test-secret";
process.env.EIMS_API_KEY = "test-api-key";
process.env.EIMS_SYSTEM_NUMBER = "2DFD8EEF58";

const mockState = {
  receipt: null,
  previousIrn: null,
  events: [],
};

jest.mock("../Middleware/Database.config", () => ({
  pool: { query: jest.fn() },
}));

jest.mock("../Services/Receipts/taxProfile.service", () => ({
  getPlatformTaxProfile: jest.fn(),
}));

jest.mock("../Services/EIMS/client.service", () => ({
  postSigned: jest.fn(),
  buildSignedBody: jest.fn(),
}));

const { pool } = require("../Middleware/Database.config");
const { getPlatformTaxProfile } = require("../Services/Receipts/taxProfile.service");
const { postSigned } = require("../Services/EIMS/client.service");
const {
  submitReceiptToEims,
  cancelReceiptInEims,
  getReceiptFiscalEvents,
} = require("../Services/Receipts/eimsSubmission.service");

const installMocks = () => {
  pool.query.mockImplementation(async (sql, params = []) => {
    if (sql.includes("FROM JobRecite WHERE jobReciteUniqueId")) {
      return [mockState.receipt ? [mockState.receipt] : []];
    }
    if (sql.includes("SELECT eimsIrn FROM JobRecite")) {
      return [mockState.previousIrn ? [{ eimsIrn: mockState.previousIrn }] : []];
    }
    if (sql.includes("UPDATE JobRecite SET")) {
      const keys = [...sql.matchAll(/`(\w+)` = \?/g)].map((m) => m[1]);
      keys.forEach((key, idx) => {
        if (key !== "updatedAt") mockState.receipt[key] = params[idx];
      });
      return [{ affectedRows: 1 }];
    }
    if (sql.includes("INSERT INTO JobReciteEvent SET ?")) {
      mockState.events.push(params[0]);
      return [{ affectedRows: 1 }];
    }
    if (sql.includes("SELECT * FROM JobReciteEvent")) {
      return [mockState.events];
    }
    return [[]];
  });

  getPlatformTaxProfile.mockImplementation(async () => ({
    vatRate: 15,
    vatMode: "exclusive",
    defaultCurrency: "ETB",
    issuerName: "Dynamics",
    issuerTin: "0045161562",
    issuerVatRegistrationNumber: "123456789",
  }));
};

const makeReceipt = (overrides = {}) => ({
  jobReciteUniqueId: "receipt-uuid",
  jobReciteId: 1,
  companyUniqueId: "company-uuid",
  companyJobId: 7,
  receiptNumber: "JR-REG-7",
  receiptStatus: "pending_fiscal",
  vatRate: 15,
  netAmount: 1000,
  vatAmount: 150,
  totalAmount: 1150,
  currency: "ETB",
  fiscalStatus: "not_configured",
  fiscalRetryCount: 0,
  jobCompletedAt: "2026-12-23 10:00:00",
  createdAt: "2026-12-23 10:01:00",
  customerSnapshot: JSON.stringify({ companyName: "ABC Trading", tin: "0999930000" }),
  serviceSnapshot: JSON.stringify({ originPlace: "Addis", destinationPlace: "Dire Dawa" }),
  issuerSnapshot: JSON.stringify({ issuerName: "Dynamics", issuerTin: "0045161562" }),
  ...overrides,
});

beforeEach(() => {
  installMocks();
  mockState.receipt = makeReceipt();
  mockState.previousIrn = null;
  mockState.events = [];
});

describe("EIMS receipt submission", () => {
  test("successful registration stores IRN/QR and audit events", async () => {
    postSigned.mockResolvedValue({
      skipped: false,
      status: 200,
      data: {
        statusCode: 200,
        message: "SUCCESS",
        body: {
          irn: "irn-001",
          ackDate: "2026-12-23T10:02:00.000+03:00",
          signedQR: "qr-base64",
          status: "SUCCESS",
          documentNumber: "7",
          signedInvoice: "signed-invoice-xml",
          invoiceSignature: "invoice-sig",
        },
      },
    });

    const res = await submitReceiptToEims("receipt-uuid", {
      actorUserUniqueId: "actor-uuid",
    });

    expect(res.message).toBe("Receipt submitted to EIMS");
    expect(mockState.receipt.receiptStatus).toBe("issued");
    expect(mockState.receipt.eimsIrn).toBe("irn-001");
    expect(mockState.receipt.fiscalReceiptId).toBe("irn-001");
    expect(mockState.receipt.eimsSignedQr).toBe("qr-base64");
    expect(mockState.receipt.fiscalQrData).toBe("qr-base64");
    expect(mockState.receipt.eimsSignedInvoice).toBe("signed-invoice-xml");
    expect(mockState.receipt.eimsInvoiceSignature).toBe("invoice-sig");
    expect(mockState.receipt.eimsAckDate).toBe("2026-12-23T10:02:00.000+03:00");
    expect(postSigned.mock.calls[0][0]).toBe("/v1/register");
    expect(mockState.events.map((e) => e.eventType)).toContain("EIMS_ISSUED");
  });

  test("chains PreviousIrn from last issued EIMS document", async () => {
    mockState.previousIrn = "previous-irn-xyz";
    postSigned.mockResolvedValue({
      skipped: false,
      status: 200,
      data: { body: { irn: "irn-002", status: "SUCCESS" } },
    });

    await submitReceiptToEims("receipt-uuid");
    const payload = postSigned.mock.calls[0][1];
    expect(payload.ReferenceDetails.PreviousIrn).toBe("previous-irn-xyz");
    expect(mockState.receipt.eimsPreviousIrn).toBe("previous-irn-xyz");
  });

  test("idempotent when already issued (does not call provider again)", async () => {
    mockState.receipt = makeReceipt({
      receiptStatus: "issued",
      fiscalStatus: "SUCCESS",
      eimsIrn: "irn-existing",
      fiscalReceiptId: "irn-existing",
    });

    const res = await submitReceiptToEims("receipt-uuid");
    expect(res.message).toBe("Receipt already fiscally issued");
    expect(postSigned).not.toHaveBeenCalled();
  });

  test("failed EIMS response marks fiscal_failed and records error", async () => {
    postSigned.mockResolvedValue({
      skipped: false,
      status: 406,
      data: {
        statusCode: 406,
        message: "Rule validation failed",
        body: { code: "406", message: "BuyerDetails.Tin is required" },
      },
    });

    const res = await submitReceiptToEims("receipt-uuid");
    expect(mockState.receipt.receiptStatus).toBe("fiscal_failed");
    expect(mockState.receipt.fiscalStatus).toBe("failed");
    expect(mockState.receipt.fiscalLastErrorCode).toBe("406");
    expect(mockState.receipt.fiscalLastErrorMessage).toContain("BuyerDetails.Tin");
    expect(mockState.receipt.fiscalRetryCount).toBe(1);
    expect(res.message).toBe("EIMS submission failed");
    expect(mockState.events.map((e) => e.eventType)).toContain("EIMS_SUBMIT_FAILED");
  });

  test("voided receipt cannot be submitted", async () => {
    mockState.receipt = makeReceipt({ receiptStatus: "voided" });
    await expect(submitReceiptToEims("receipt-uuid")).rejects.toThrow(
      "Voided receipt cannot be submitted",
    );
    expect(postSigned).not.toHaveBeenCalled();
  });

  test("cancelReceiptInEims posts cancel payload and records cancel response", async () => {
    mockState.receipt = makeReceipt({
      receiptStatus: "issued",
      eimsIrn: "irn-001",
      fiscalReceiptId: "irn-001",
    });
    postSigned.mockResolvedValue({
      skipped: false,
      status: 200,
      data: { statusCode: 200, message: "SUCCESS" },
    });

    const res = await cancelReceiptInEims("receipt-uuid", { reason: "Duplicate" });
    expect(res.cancelled).toBe(true);
    expect(postSigned.mock.calls[0][0]).toBe("/v1/cancel");
    expect(postSigned.mock.calls[0][1]).toEqual({
      Irn: "irn-001",
      ReasonCode: "1",
      Remark: "Duplicate",
    });
    expect(mockState.receipt.eimsCancelledAt).toBeTruthy();
    expect(mockState.events.map((e) => e.eventType)).toContain("EIMS_CANCELLED");
  });

  test("cancel failure throws so local receipt is not voided", async () => {
    mockState.receipt = makeReceipt({ eimsIrn: "irn-001" });
    postSigned.mockResolvedValue({
      skipped: false,
      status: 400,
      data: { message: "Cancellation window expired" },
    });

    await expect(
      cancelReceiptInEims("receipt-uuid", { reason: "Late" }),
    ).rejects.toThrow("EIMS cancellation failed");
    expect(mockState.events.map((e) => e.eventType)).toContain("EIMS_CANCEL_FAILED");
  });

  test("refuses to run EIMS HTTP calls inside a DB transaction", async () => {
    const { transactionStorage } = require("../Utils/TransactionContext");
    await expect(
      transactionStorage.run({ query: jest.fn() }, () =>
        submitReceiptToEims("receipt-uuid"),
      ),
    ).rejects.toMatchObject({ code: "EIMS_HTTP_IN_TRANSACTION" });
    expect(postSigned).not.toHaveBeenCalled();
  });

  test("audit events are sanitized and readable via getReceiptFiscalEvents", async () => {
    postSigned.mockResolvedValue({
      skipped: false,
      status: 200,
      data: { body: { irn: "irn-003" } },
    });
    await submitReceiptToEims("receipt-uuid");
    const events = await getReceiptFiscalEvents("receipt-uuid");
    expect(events.data.length).toBeGreaterThan(0);
    for (const event of events.data) {
      expect(JSON.stringify(event)).not.toContain("test-secret");
      expect(JSON.stringify(event)).not.toContain("PRIVATE KEY");
    }
  });
});
