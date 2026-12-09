"use strict";

// Reconciliation coverage for SantimPay hosted-checkout deposits.
//
// The notifyUrl webhook is not guaranteed to arrive (tunnel down, rejected
// signature). The status API poll must still settle a cancelled/expired
// payment, and it must go through the same lock/amount/balance rules as the
// webhook — including never marking a real payment FAILED just because the
// status payload omitted the amount.

jest.mock("../Middleware/Database.config", () => ({
  pool: { query: jest.fn() },
}));
jest.mock("../Utils/DatabaseTransaction", () => ({
  executeInTransaction: jest.fn(async (callback) => callback()),
}));
jest.mock("../Utils/logger", () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));
jest.mock("../Utils/SantimPayService", () => ({
  checkTransactionStatus: jest.fn(),
}));
jest.mock("../Services/UserDeposit/payment.service", () => ({
  applyGatewayResultToDeposit: jest.fn(),
}));
jest.mock("../Utils/DepositSocket", () => ({
  notifyDepositStatusChangedSafely: jest.fn(),
}));

const { pool } = require("../Middleware/Database.config");
const {
  executeInTransaction,
} = require("../Utils/DatabaseTransaction");
const {
  checkTransactionStatus,
} = require("../Utils/SantimPayService");
const {
  applyGatewayResultToDeposit,
} = require("../Services/UserDeposit/payment.service");
const {
  notifyDepositStatusChangedSafely,
} = require("../Utils/DepositSocket");
const {
  reconcileSantimPayDeposit,
  reconcileSantimPayDeposits,
  reconcilePendingSantimPayDeposits,
} = require("../Services/UserDeposit/reconcile.service");

const DEPOSIT_ID = "21386977-35b9-4665-ae8f-1c72dd9b008a";
const TXN_ID = "00bc93a3-5900-43db-8916-8f05688531ac";

beforeEach(() => {
  pool.query.mockReset();
  checkTransactionStatus.mockReset();
  applyGatewayResultToDeposit.mockReset();
  notifyDepositStatusChangedSafely.mockReset();
  // `resetMocks` also clears implementations created in the module factory.
  executeInTransaction.mockImplementation(async (callback) => callback());
  applyGatewayResultToDeposit.mockResolvedValue({
    status: "FAILED",
    updated: true,
    message: "Deposit updated",
  });
});

describe("reconcileSantimPayDeposit", () => {
  it("settles a refused payment as FAILED using the same money path as the webhook", async () => {
    checkTransactionStatus.mockResolvedValue({
      txnId: TXN_ID,
      Status: "FAILED",
      totalAmount: "5",
      currency: "ETB",
      message: "The transaction is canceled or third party times out.",
      paymentVia: "Telebirr",
    });

    const result = await reconcileSantimPayDeposit({
      userDepositUniqueId: DEPOSIT_ID,
      ownerType: "COMPANY",
      userUniqueId: "company-1",
    });

    // The gateway is looked up by our deposit id, not externalTransactionId.
    expect(checkTransactionStatus).toHaveBeenCalledWith(DEPOSIT_ID);
    expect(applyGatewayResultToDeposit).toHaveBeenCalledWith(
      expect.objectContaining({
        depositUniqueId: DEPOSIT_ID,
        externalTransactionId: TXN_ID,
        status: "FAILED",
        amount: "5",
        currency: "ETB",
        message: "The transaction is canceled or third party times out.",
        paymentVia: "Telebirr",
        gatewayName: "SantimPay",
      }),
    );
    expect(result).toMatchObject({
      userDepositUniqueId: DEPOSIT_ID,
      gatewayStatus: "FAILED",
      updated: true,
    });
    // The wallet is told to refetch after the committed transition.
    expect(notifyDepositStatusChangedSafely).toHaveBeenCalledWith({
      ownerType: "COMPANY",
      ownerUniqueId: "company-1",
      userDepositUniqueId: DEPOSIT_ID,
      status: "FAILED",
    });
  });

  it("accepts the vendor SDK's { data: transaction } envelope", async () => {
    checkTransactionStatus.mockResolvedValue({
      data: {
        txnId: TXN_ID,
        Status: "COMPLETED",
        totalAmount: "5.00",
        currency: "ETB",
      },
    });

    await reconcileSantimPayDeposit({ userDepositUniqueId: DEPOSIT_ID });

    expect(applyGatewayResultToDeposit).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "COMPLETED",
        amount: "5.00",
        externalTransactionId: TXN_ID,
      }),
    );
  });

  it("does not rewrite a row that is still PENDING", async () => {
    checkTransactionStatus.mockResolvedValue({
      txnId: TXN_ID,
      Status: "PENDING",
    });

    const result = await reconcileSantimPayDeposit({
      userDepositUniqueId: DEPOSIT_ID,
    });

    expect(applyGatewayResultToDeposit).not.toHaveBeenCalled();
    expect(notifyDepositStatusChangedSafely).not.toHaveBeenCalled();
    expect(result).toMatchObject({ gatewayStatus: "PENDING", updated: false });
  });

  it("never credits or fails when COMPLETED arrives without an amount", async () => {
    checkTransactionStatus.mockResolvedValue({
      txnId: TXN_ID,
      Status: "COMPLETED",
    });

    const result = await reconcileSantimPayDeposit({
      userDepositUniqueId: DEPOSIT_ID,
    });

    // applyGatewayResultToDeposit treats a missing amount as AMOUNT_MISMATCH,
    // which would wrongly mark a real payment FAILED.
    expect(applyGatewayResultToDeposit).not.toHaveBeenCalled();
    expect(result).toMatchObject({ gatewayStatus: "COMPLETED", updated: false });
  });

  it("leaves the deposit untouched when the status API errors", async () => {
    checkTransactionStatus.mockRejectedValue(new Error("network down"));

    const result = await reconcileSantimPayDeposit({
      userDepositUniqueId: DEPOSIT_ID,
    });

    expect(applyGatewayResultToDeposit).not.toHaveBeenCalled();
    expect(result).toMatchObject({ updated: false, gatewayStatus: null });
  });
});

describe("owner-scoped reconciliation", () => {
  it("only selects PENDING SantimPay deposits owned by the company in scope", async () => {
    pool.query.mockResolvedValue([[{ userDepositUniqueId: DEPOSIT_ID }]]);
    checkTransactionStatus.mockResolvedValue({
      txnId: TXN_ID,
      Status: "FAILED",
    });

    const result = await reconcileSantimPayDeposits({
      userUniqueId: "fc44c6e5-6a05-4c4b-8f67-199bf203c2e4",
      ownerType: "COMPANY",
    });

    expect(result).toMatchObject({ checked: 1, updated: 1 });
    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain("dd.depositStatus = 'PENDING'");
    expect(sql).toContain("ds.sourceKey = ?");
    expect(sql).toContain("dd.userUniqueId = ?");
    expect(sql).toContain("dd.ownerType = ?");
    expect(params.slice(2)).toEqual([
      "fc44c6e5-6a05-4c4b-8f67-199bf203c2e4",
      "COMPANY",
      10,
    ]);
  });

  it("continues the batch when one status check fails", async () => {
    pool.query.mockResolvedValue([
      [{ userDepositUniqueId: "dep-1" }, { userDepositUniqueId: "dep-2" }],
    ]);
    checkTransactionStatus
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce({ txnId: TXN_ID, Status: "FAILED" });

    const result = await reconcileSantimPayDeposits({
      userUniqueId: "fc44c6e5-6a05-4c4b-8f67-199bf203c2e4",
      ownerType: "COMPANY",
    });

    expect(result).toMatchObject({ checked: 2, updated: 1 });
    expect(applyGatewayResultToDeposit).toHaveBeenCalledTimes(1);
  });

  it("can narrow the refresh to one deposit id", async () => {
    pool.query.mockResolvedValue([[{ userDepositUniqueId: DEPOSIT_ID }]]);
    checkTransactionStatus.mockResolvedValue({
      txnId: TXN_ID,
      Status: "FAILED",
    });

    await reconcileSantimPayDeposits({
      userUniqueId: "fc44c6e5-6a05-4c4b-8f67-199bf203c2e4",
      ownerType: "COMPANY",
      userDepositUniqueId: DEPOSIT_ID,
    });

    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain("dd.userDepositUniqueId = ?");
    expect(params).toContain(DEPOSIT_ID);
  });
});

describe("background sweep", () => {
  it("reconciles across owners and reports the counts", async () => {
    pool.query.mockResolvedValue([
      [{ userDepositUniqueId: "dep-1" }, { userDepositUniqueId: "dep-2" }],
    ]);
    checkTransactionStatus.mockResolvedValue({
      txnId: TXN_ID,
      Status: "FAILED",
    });

    const result = await reconcilePendingSantimPayDeposits();

    expect(result).toMatchObject({ checked: 2, updated: 2 });
    const [sql] = pool.query.mock.calls[0];
    expect(sql).not.toContain("dd.userUniqueId = ?");
    expect(sql).toContain("ds.sourceKey = ?");
  });
});
