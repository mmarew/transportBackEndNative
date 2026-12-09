"use strict";

// Regression coverage for SantimPay's gross/net amount split. The callback
// reports `amount` net of SantimPay commission and `totalAmount` gross; the
// stored deposit amount is gross. Verification must compare `totalAmount`.

jest.mock("../Middleware/Database.config", () => ({
  pool: { query: jest.fn() },
}));
jest.mock("../Services/UserBalance.service/UserBalance.post.service", () => ({
  prepareAndCreateNewBalance: jest.fn(),
}));
jest.mock("../Utils/TransactionContext", () => ({
  transactionStorage: { getStore: jest.fn(() => null) },
}));
jest.mock("../Utils/CurrentDate", () => ({
  currentDate: () => "2026-01-01T00:00:00.000Z",
}));
jest.mock("../Utils/SantimPayService", () => ({
  verifyWebhookToken: jest.fn(),
}));
jest.mock("../Services/UserDeposit/create.service", () => ({
  createUserDeposit: jest.fn(),
}));
jest.mock("../Utils/logger", () => ({
  warn: jest.fn(),
  error: jest.fn(),
  info: jest.fn(),
  debug: jest.fn(),
}));

const { pool } = require("../Middleware/Database.config");
const {
  prepareAndCreateNewBalance,
} = require("../Services/UserBalance.service/UserBalance.post.service");
const {
  verifyWebhookToken,
} = require("../Utils/SantimPayService");
const {
  handleSantimPayWebhookService,
} = require("../Services/UserDeposit/payment.service");

const depositRow = {
  userDepositUniqueId: "deposit-1",
  ownerType: "DRIVER",
  userUniqueId: "driver-1",
  userDepositCreatedBy: "driver-1",
  depositAmount: "5.00",
  depositStatus: "PENDING",
  externalTransactionId: null,
};

const mockDatabase = () => {
  pool.query.mockImplementation(async (sql) => {
    if (sql.includes("SELECT * FROM UserDeposit")) {
      return [[{ ...depositRow }], []];
    }
    if (sql.includes("UPDATE UserDeposit")) {
      return [{ affectedRows: 1 }, []];
    }
    return [[], []];
  });
};

const webhook = (overrides = {}) => ({
  txnId: "TXN-1",
  thirdPartyId: depositRow.userDepositUniqueId,
  Status: "COMPLETED",
  amount: 4.94,
  commissionAmount: 0.06,
  totalAmount: 5,
  paymentVia: "telebirr",
  message: "paid",
  ...overrides,
});

describe("SantimPay gross amount verification", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    verifyWebhookToken.mockReturnValue(true);
    mockDatabase();
  });

  it("completes and credits the gross amount when amount is net + totalAmount is gross", async () => {
    const result = await handleSantimPayWebhookService({
      webhookData: webhook(),
      signedToken: "signed",
    });

    expect(result.status).toBe("COMPLETED");
    expect(result.updated).toBe(true);
    expect(prepareAndCreateNewBalance).toHaveBeenCalledWith(
      expect.objectContaining({
        addOrDeduct: "add",
        amount: 5,
        ownerType: "DRIVER",
        userUniqueId: "driver-1",
        transactionType: "Deposit",
        transactionUniqueId: depositRow.userDepositUniqueId,
      }),
    );
  });

  it("still accepts a callback that only sends the gross amount", async () => {
    const result = await handleSantimPayWebhookService({
      webhookData: webhook({ amount: 5, totalAmount: undefined }),
      signedToken: "signed",
    });

    expect(result.status).toBe("COMPLETED");
    expect(prepareAndCreateNewBalance).toHaveBeenCalledTimes(1);
  });

  it("fails closed and does not credit when the gross amount is wrong", async () => {
    const result = await handleSantimPayWebhookService({
      webhookData: webhook({ totalAmount: 4.94 }),
      signedToken: "signed",
    });

    expect(result.status).toBe("FAILED");
    expect(result.reason).toBe("AMOUNT_MISMATCH");
    expect(prepareAndCreateNewBalance).not.toHaveBeenCalled();
  });
});
