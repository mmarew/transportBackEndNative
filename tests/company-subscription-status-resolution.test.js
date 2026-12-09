"use strict";

const mockQuery = jest.fn();

jest.mock("../Middleware/Database.config", () => ({
  pool: { query: mockQuery },
}));
jest.mock("../Utils/TransactionContext", () => ({
  transactionStorage: { getStore: () => null },
}));

const {
  resolveCompanyAccessStatus,
} = require("../Services/CompanySubscription.service");

describe("company access document status resolution", () => {
  beforeEach(() => {
    mockQuery.mockReset();
  });

  test.each([
    [
      "documents_rejected",
      {
        attachedDocumentId: 12,
        attachedDocumentAcceptance: "REJECTED",
        isExpirationDateRequired: 1,
        isExpired: 0,
      },
    ],
    [
      "documents_expired",
      {
        attachedDocumentId: 12,
        attachedDocumentAcceptance: "ACCEPTED",
        isExpirationDateRequired: 1,
        isExpired: 1,
      },
    ],
    [
      "documents_pending",
      {
        attachedDocumentId: 12,
        attachedDocumentAcceptance: "PENDING",
        isExpirationDateRequired: 1,
        isExpired: 0,
      },
    ],
    [
      "documents_missing",
      {
        attachedDocumentId: null,
        attachedDocumentAcceptance: null,
        isExpirationDateRequired: 1,
        isExpired: 0,
      },
    ],
  ])("resolves mandatory document state to %s", async (expectedStatus, document) => {
    mockQuery
      .mockResolvedValueOnce([[{ approvalStatus: "approved" }], []])
      .mockResolvedValueOnce([[], []])
      .mockResolvedValueOnce([[
        {
          documentTypeId: 1,
          documentTypeName: "Business License",
          ...document,
        },
      ], []]);

    const result = await resolveCompanyAccessStatus("company-uuid");

    expect(result.status).toBe(expectedStatus);
    expect(result.canOperate).toBe(false);
    expect(mockQuery).toHaveBeenCalledTimes(3);
  });

  test("classifies a suspended company as banned before checking documents", async () => {
    mockQuery.mockResolvedValueOnce([[{ approvalStatus: "suspended" }], []]);

    const result = await resolveCompanyAccessStatus("company-uuid");

    expect(result).toMatchObject({
      status: "banned",
      canOperate: false,
      reason: "Company suspended by admin",
    });
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  test("assigns pending approval after mandatory documents are accepted", async () => {
    mockQuery
      .mockResolvedValueOnce([[{ approvalStatus: "pending" }], []])
      .mockResolvedValueOnce([[], []])
      .mockResolvedValueOnce([[
        {
          documentTypeId: 1,
          documentTypeName: "Business License",
          attachedDocumentId: 12,
          attachedDocumentAcceptance: "ACCEPTED",
          isExpirationDateRequired: 1,
          isExpired: 0,
        },
      ], []]);

    const result = await resolveCompanyAccessStatus("company-uuid");

    expect(result.status).toBe("pending_approval");
    expect(mockQuery).toHaveBeenCalledTimes(3);
  });

  test("reports the wallet balance alongside an active subscription", async () => {
    mockQuery
      .mockResolvedValueOnce([[{ approvalStatus: "approved" }], []])
      .mockResolvedValueOnce([[], []])
      .mockResolvedValueOnce([[], []])
      .mockResolvedValueOnce([[{ netBalance: "45020.00" }], []])
      .mockResolvedValueOnce([[
        {
          userSubscriptionUniqueId: "sub-1",
          isFree: 1,
          audience: "COMPANY",
          price: "0.00",
          startDate: "2026-12-07",
          endDate: "2027-01-06",
        },
      ], []]);

    const result = await resolveCompanyAccessStatus("company-uuid");

    expect(result).toMatchObject({
      status: "active",
      balance: 45020,
      subscription: { type: "free" },
    });
  });
});
