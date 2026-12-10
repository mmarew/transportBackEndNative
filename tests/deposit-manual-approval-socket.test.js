"use strict";

// Manual deposit approval/rejection must reach the owner's live wallet.
//
// The gateway webhook and the reconciler already emit `deposit_status`, but an
// admin approving a bank-transfer deposit uses PUT
// /api/finance/userDeposit/:userDepositUniqueId. That path only changed the DB,
// so the driver/company wallet stayed stale until a manual refresh.

jest.mock("../Services/UserDeposit", () => ({
  createUserDeposit: jest.fn(),
  getUserDeposit: jest.fn(),
  updateUserDepositByUniqueId: jest.fn(),
  deleteUserDepositByUniqueId: jest.fn(),
  initiateSantimPayPaymentService: jest.fn(),
  initiateYagoutPayPaymentService: jest.fn(),
  handleSantimPayWebhookService: jest.fn(),
  handleYagoutPayWebhookService: jest.fn(),
  getSignedTokenService: jest.fn(),
  reconcileSantimPayDeposits: jest.fn(),
}));
jest.mock("../Utils/ServerResponder", () => jest.fn());
jest.mock("../Utils/DatabaseTransaction", () => ({
  executeInTransaction: jest.fn(async (callback) => callback()),
}));
jest.mock("../Utils/DepositSocket", () => ({
  notifyDepositStatusChangedSafely: jest.fn(),
}));

const depositService = require("../Services/UserDeposit");
const ServerResponder = require("../Utils/ServerResponder");
const { executeInTransaction } = require("../Utils/DatabaseTransaction");
const { notifyDepositStatusChangedSafely } = require("../Utils/DepositSocket");
const controller = require("../Controllers/UserDeposit.controller");

const DEPOSIT_ID = "21386977-35b9-4665-ae8f-1c72dd9b008a";
const admin = { userUniqueId: "admin-1", roleId: 1 };

const request = (body) => ({
  user: admin,
  params: { userDepositUniqueId: DEPOSIT_ID },
  body,
});

describe("PUT /api/finance/userDeposit/:id live wallet update", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // resetMocks:true clears the factory implementation, so re-arm the
    // transaction wrapper before each test.
    executeInTransaction.mockImplementation(async (callback) => callback());
  });

  it("pushes the approved status to the driver after a manual approval", async () => {
    depositService.updateUserDepositByUniqueId.mockResolvedValue({
      message: "Deposit updated successfully",
      data: {
        userDepositUniqueId: DEPOSIT_ID,
        ownerType: "DRIVER",
        userUniqueId: "driver-1",
        depositStatus: "approved",
      },
    });

    const next = jest.fn();
    await controller.updateUserDepositByUniqueId(
      request({
        depositStatus: "approved",
        acceptRejectReason: "Deposit looks good",
      }),
      {},
      next,
    );

    expect(next).not.toHaveBeenCalled();
    expect(notifyDepositStatusChangedSafely).toHaveBeenCalledWith({
      ownerType: "DRIVER",
      ownerUniqueId: "driver-1",
      userDepositUniqueId: DEPOSIT_ID,
      status: "approved",
    });
    expect(ServerResponder).toHaveBeenCalled();
  });

  it("pushes a rejected status to every member of the owning company", async () => {
    depositService.updateUserDepositByUniqueId.mockResolvedValue({
      message: "Deposit updated successfully",
      data: [
        {
          userDepositUniqueId: DEPOSIT_ID,
          ownerType: "COMPANY",
          userUniqueId: "company-1",
          depositStatus: "rejected",
        },
      ],
    });

    await controller.updateUserDepositByUniqueId(
      request({
        depositStatus: "rejected",
        acceptRejectReason: "Receipt does not match",
      }),
      {},
      jest.fn(),
    );

    expect(notifyDepositStatusChangedSafely).toHaveBeenCalledWith({
      ownerType: "COMPANY",
      ownerUniqueId: "company-1",
      userDepositUniqueId: DEPOSIT_ID,
      status: "rejected",
    });
  });

  it("does not notify when the update did not include a status", async () => {
    depositService.updateUserDepositByUniqueId.mockResolvedValue({
      message: "Deposit updated successfully",
      data: {
        userDepositUniqueId: DEPOSIT_ID,
        ownerType: "DRIVER",
        userUniqueId: "driver-1",
        depositStatus: "approved",
      },
    });

    await controller.updateUserDepositByUniqueId(
      request({ acceptRejectReason: "typo fix only" }),
      {},
      jest.fn(),
    );

    expect(notifyDepositStatusChangedSafely).not.toHaveBeenCalled();
  });
});
