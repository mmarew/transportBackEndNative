"use strict";

const mockConnection = { query: jest.fn() };
const mockGetUnassignedFreePlans = jest.fn();
const mockExecuteInTransaction = jest.fn();

jest.mock("../Middleware/Database.config", () => ({ pool: {} }));
jest.mock("../Utils/DatabaseTransaction", () => ({
  executeInTransaction: mockExecuteInTransaction,
}));
jest.mock("../Utils/TransactionContext", () => ({
  transactionStorage: { getStore: jest.fn(() => null) },
}));
jest.mock("../Services/UserSubscription/read.service", () => ({
  getUnassignedFreePlans: mockGetUnassignedFreePlans,
}));

const {
  grantCompanyTrialAtApproval,
} = require("../Services/CompanySubscription.service");

describe("grantCompanyTrialAtApproval", () => {
  beforeEach(() => {
    mockConnection.query.mockReset();
    mockExecuteInTransaction.mockImplementation((callback) =>
      callback(mockConnection),
    );
    mockGetUnassignedFreePlans.mockReset();
  });

  test("finds an unassigned company free plan and inserts the trial", async () => {
    mockConnection.query
      .mockResolvedValueOnce([[{ approvalStatus: "approved" }], []])
      .mockResolvedValueOnce([[], []])
      .mockResolvedValueOnce([{ affectedRows: 1 }, []]);
    mockGetUnassignedFreePlans.mockResolvedValue({
      data: [
        {
          subscriptionPlanPricingUniqueId: "company-free-pricing",
          durationInDays: 30,
        },
      ],
    });

    const result = await grantCompanyTrialAtApproval(
      "company-uuid",
      "admin-uuid",
    );

    expect(mockGetUnassignedFreePlans).toHaveBeenCalledWith(
      {
        ownerType: "COMPANY",
        userUniqueId: "company-uuid",
        limit: 1,
      },
      mockConnection,
    );
    expect(mockConnection.query).toHaveBeenLastCalledWith(
      expect.stringContaining("INSERT INTO UserSubscription"),
      expect.arrayContaining([
        "company-uuid",
        "COMPANY",
        "company-free-pricing",
        "admin-uuid",
      ]),
    );
    expect(result.granted).toBe(true);
    expect(result.subscriptionUniqueId).toBeTruthy();
  });

  test("does not grant a plan to a company that is not approved", async () => {
    mockConnection.query.mockResolvedValueOnce([
      [{ approvalStatus: "pending" }],
      [],
    ]);

    await expect(
      grantCompanyTrialAtApproval("company-uuid", "admin-uuid"),
    ).resolves.toMatchObject({
      granted: false,
      reason: "companyNotApproved",
    });
    expect(mockGetUnassignedFreePlans).not.toHaveBeenCalled();
  });

  test("skips the trial when free gifts are disabled", async () => {
    const previous = process.env.FREE_GIFTS_ENABLED;
    process.env.FREE_GIFTS_ENABLED = "false";
    try {
      await expect(
        grantCompanyTrialAtApproval("company-uuid", "admin-uuid"),
      ).resolves.toMatchObject({
        granted: false,
        reason: "freeGiftsDisabled",
      });
      expect(mockExecuteInTransaction).not.toHaveBeenCalled();
      expect(mockGetUnassignedFreePlans).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.FREE_GIFTS_ENABLED;
      else process.env.FREE_GIFTS_ENABLED = previous;
    }
  });

  test.each(["1", "true", "on", ""])(
    "keeps free gifts enabled for FREE_GIFTS_ENABLED=%p",
    async (value) => {
      const previous = process.env.FREE_GIFTS_ENABLED;
      process.env.FREE_GIFTS_ENABLED = value;
      try {
        mockConnection.query
          .mockResolvedValueOnce([[{ approvalStatus: "approved" }], []])
          .mockResolvedValueOnce([[], []])
          .mockResolvedValueOnce([{ affectedRows: 1 }, []]);
        mockGetUnassignedFreePlans.mockResolvedValue({
          data: [
            {
              subscriptionPlanPricingUniqueId: "company-free-pricing",
              durationInDays: 30,
            },
          ],
        });

        await expect(
          grantCompanyTrialAtApproval("company-uuid", "admin-uuid"),
        ).resolves.toMatchObject({ granted: true });
      } finally {
        if (previous === undefined) delete process.env.FREE_GIFTS_ENABLED;
        else process.env.FREE_GIFTS_ENABLED = previous;
      }
    },
  );
});
