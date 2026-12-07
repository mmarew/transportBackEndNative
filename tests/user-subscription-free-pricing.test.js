"use strict";

const mockExecutor = {
  query: jest.fn(),
};

jest.mock("../Middleware/Database.config", () => ({
  pool: mockExecutor,
}));
jest.mock("../Utils/TransactionContext", () => ({
  transactionStorage: {
    getStore: () => mockExecutor,
  },
}));
jest.mock("../Services/SubscriptionPlanPricing.service", () => ({
  getPricingWithFilters: jest.fn(),
}));
jest.mock("../Services/UserBalance.service/UserBalance.post.service", () => ({
  prepareAndCreateNewBalance: jest.fn(),
}));
jest.mock("../Services/UserSubscription/read.service", () => ({
  getUserSubscriptionsWithFilters: jest.fn(),
}));
jest.mock("../Utils/DatabaseTransaction", () => ({
  executeInTransaction: jest.fn(async (callback) => callback()),
}));
jest.mock("../Services/History/History.service", () => ({
  insertHistoryRecord: jest.fn(),
}));
// create.service now resolves + asserts the payment owner before inserting.
// The in-memory executor mock has no Users/TransportCompany rows, so stub the
// owner lookup: the tests below are about free-plan eligibility, not ownership.
jest.mock("../Services/PaymentOwner.service", () => ({
  resolvePaymentOwner: ({ driverUniqueId, ownerType, userUniqueId }) =>
    ownerType
      ? { ownerType, userUniqueId }
      : { ownerType: "DRIVER", userUniqueId: driverUniqueId || userUniqueId },
  assertOwnerExists: jest.fn().mockResolvedValue(true),
}));
jest.mock("../Utils/CurrentDate", () => ({
  currentDate: () => "2026-12-05",
}));

const {
  getPricingWithFilters,
} = require("../Services/SubscriptionPlanPricing.service");
const {
  getUserSubscriptionsWithFilters,
} = require("../Services/UserSubscription/read.service");
const {
  prepareAndCreateNewBalance,
} = require("../Services/UserBalance.service/UserBalance.post.service");
const { executeInTransaction } = require("../Utils/DatabaseTransaction");
const { createUserSubscription } = require("../Services/UserSubscription/create.service");

const driverUniqueId = "driver-id";
const previouslyUsedPricingId = "one-month-free-pricing";
const oneYearPricingId = "one-year-free-pricing";
const createdSubscription = {
  userSubscriptionUniqueId: "new-subscription-id",
  driverUniqueId,
};

describe("free subscription pricing eligibility", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    executeInTransaction.mockImplementation(async (callback) => callback());
    prepareAndCreateNewBalance.mockResolvedValue({});
    getPricingWithFilters.mockResolvedValue({
      data: [
        {
          subscriptionPlanPricingUniqueId: oneYearPricingId,
          subscriptionPlanUniqueId: "one-year-free-plan",
          isFree: true,
          price: 0,
          durationInDays: 365,
        },
      ],
    });
    getUserSubscriptionsWithFilters.mockResolvedValue({
      data: [createdSubscription],
      pagination: { totalItems: 1 },
    });
    mockExecutor.query.mockImplementation(async (sql, params = []) => {
      if (sql.includes("SELECT ds.userSubscriptionUniqueId")) {
        return [
          params.includes(previouslyUsedPricingId)
            ? [{ userSubscriptionUniqueId: "previous-free-subscription" }]
            : [],
        ];
      }
      if (sql.includes("INSERT INTO UserSubscription")) {
        return [{ affectedRows: 1 }];
      }
      return [[]];
    });
  });

  test("allows a different free pricing after another free pricing was used", async () => {
    const result = await createUserSubscription({
      driverUniqueId,
      subscriptionPlanPricingUniqueId: oneYearPricingId,
    });

    expect(result.data).toEqual(createdSubscription);
  });

  test("rejects reusing a previously used free pricing", async () => {
    getPricingWithFilters.mockResolvedValue({
      data: [
        {
          subscriptionPlanPricingUniqueId: previouslyUsedPricingId,
          subscriptionPlanUniqueId: "one-month-free-plan",
          isFree: true,
          price: 0,
          durationInDays: 30,
        },
      ],
    });

    await expect(
      createUserSubscription({
        driverUniqueId,
        subscriptionPlanPricingUniqueId: previouslyUsedPricingId,
      }),
    ).rejects.toMatchObject({ message: "You have already used your free trial." });
  });
});
