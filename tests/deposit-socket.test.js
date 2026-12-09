"use strict";

// Deposit live-update fan-out.
//
// After a webhook (or the reconciler) changes a deposit row, the wallet must be
// told to refetch instead of waiting for a manual refresh. This helper resolves
// the owner's live sockets and emits `deposit_status`; it must never throw into
// the payment path.

jest.mock("../Utils/WsServerResponder", () => ({
  emitMessage: jest.fn(),
}));
jest.mock("../Utils/WsConnectionStore", () => ({
  getSocket: jest.fn(),
}));
jest.mock("../Services/CompanyHelper.service", () => ({
  db: jest.fn(),
}));
jest.mock("../Utils/logger", () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));

const { emitMessage } = require("../Utils/WsServerResponder");
const { getSocket } = require("../Utils/WsConnectionStore");
const { db } = require("../Services/CompanyHelper.service");
const {
  DEPOSIT_STATUS_EVENT,
  notifyDepositStatusChanged,
  notifyDepositStatusChangedSafely,
} = require("../Utils/DepositSocket");

const DEPOSIT_ID = "21386977-35b9-4665-ae8f-1c72dd9b008a";

const decode = (call) => JSON.parse(call[0].messageDetails);

describe("notifyDepositStatusChanged", () => {
  let query;

  beforeEach(() => {
    jest.clearAllMocks();
    query = jest.fn();
    db.mockReturnValue({ query });
    emitMessage.mockReturnValue({ status: "success" });
  });

  it("fans out to every active member of the company", async () => {
    query.mockResolvedValue([
      [
        { phoneNumber: "0912345678" },
        { phoneNumber: "251912345679" },
        { phoneNumber: "not-a-phone" },
      ],
    ]);
    getSocket.mockImplementation(async (userType, phone) =>
      phone === "0912345678" ? "socket-a" : "socket-b",
    );

    const result = await notifyDepositStatusChanged({
      ownerType: "company",
      ownerUniqueId: "company-1",
      userDepositUniqueId: DEPOSIT_ID,
      status: "failed",
    });

    expect(result.sent).toBe(2);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("CompanyMembership"),
      ["company-1"],
    );
    expect(getSocket).toHaveBeenCalledWith("company", "0912345678");
    expect(getSocket).toHaveBeenCalledWith("company", "251912345679");

    expect(emitMessage).toHaveBeenCalledTimes(2);
    const [first] = emitMessage.mock.calls;
    expect(first[0].eventName).toBe(DEPOSIT_STATUS_EVENT);
    expect(decode(first)).toEqual({
      type: "deposit_status",
      data: {
        ownerType: "COMPANY",
        ownerUniqueId: "company-1",
        userDepositUniqueId: DEPOSIT_ID,
        status: "FAILED",
      },
    });
  });

  it("sends a driver deposit update to that driver's own socket", async () => {
    query.mockResolvedValue([[{ phoneNumber: "+251912345678" }]]);
    getSocket.mockResolvedValue("driver-socket");

    const result = await notifyDepositStatusChanged({
      ownerType: "DRIVER",
      ownerUniqueId: "driver-1",
      userDepositUniqueId: DEPOSIT_ID,
      status: "COMPLETED",
    });

    expect(result.sent).toBe(1);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("FROM Users"),
      ["driver-1"],
    );
    expect(getSocket).toHaveBeenCalledWith("driver", "251912345678");
    expect(decode(emitMessage.mock.calls[0]).data.ownerType).toBe("DRIVER");
  });

  it("does nothing when the owner is unknown", async () => {
    const result = await notifyDepositStatusChanged({
      ownerType: "ADMIN",
      ownerUniqueId: "user-1",
      userDepositUniqueId: DEPOSIT_ID,
      status: "COMPLETED",
    });

    expect(result).toEqual({ sent: 0 });
    expect(query).not.toHaveBeenCalled();
    expect(emitMessage).not.toHaveBeenCalled();
  });

  it("swallows database/secret-store failures in the safe wrapper", async () => {
    query.mockRejectedValue(new Error("db down"));

    await expect(
      notifyDepositStatusChangedSafely({
        ownerType: "COMPANY",
        ownerUniqueId: "company-1",
        userDepositUniqueId: DEPOSIT_ID,
        status: "FAILED",
      }),
    ).resolves.toEqual({ sent: 0 });
  });
});
