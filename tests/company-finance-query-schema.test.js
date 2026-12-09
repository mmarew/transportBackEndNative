"use strict";

// The company wallet reads (deposits, balance, subscription list) share one
// query schema. These tests lock the contract between the wallet API client and
// the schema, including the date values: the client sends `YYYY-MM-DD`, and
// converting them to UTC Date objects would silently truncate the end day.

const schema = require("../Validations/CompanyFinance.schema");

const validate = (query) =>
  schema.companyListQuery.validate(query, {
    abortEarly: false,
    allowUnknown: true,
    stripUnknown: true,
  });

describe("companyListQuery — wallet filters survive stripping", () => {
  it("keeps every deposit filter the wallet client sends", () => {
    const { error, value } = validate({
      page: "2",
      limit: "10",
      depositStatus: "PENDING,COMPLETED",
      search: "acme",
      depositSourceLabel: "SantimPay Automatic Payment",
      depositSourceUniqueId: "8f14e45f-ea3a-4a57-9c2e-2b5d5b5f5c11",
      accountUniqueId: "1c9f0f4e-2a3e-4d4b-8f5e-8f4a1b2c3d4e",
      minAmount: "5",
      maxAmount: "500",
      depositURL: "https://pay.example.com",
      depositURLMatch: "exact",
      depositURLCaseSensitive: true,
      fromDate: "2026-01-01",
      toDate: "2026-01-31",
      startDate: "2026-01-01",
      endDate: "2026-01-31",
      createdStart: "2026-01-01",
      createdEnd: "2026-01-31",
      sortBy: "depositAmount",
      sortOrder: "asc",
    });

    expect(error).toBeUndefined();
    expect(value).toMatchObject({
      page: 2,
      limit: 10,
      depositStatus: "PENDING,COMPLETED",
      search: "acme",
      depositSourceLabel: "SantimPay Automatic Payment",
      depositSourceUniqueId: "8f14e45f-ea3a-4a57-9c2e-2b5d5b5f5c11",
      accountUniqueId: "1c9f0f4e-2a3e-4d4b-8f5e-8f4a1b2c3d4e",
      minAmount: 5,
      maxAmount: 500,
      depositURL: "https://pay.example.com",
      depositURLMatch: "exact",
      depositURLCaseSensitive: true,
      fromDate: "2026-01-01",
      toDate: "2026-01-31",
      sortBy: "depositAmount",
      sortOrder: "asc",
    });
  });

  it("keeps the balance offset so 'load more' can advance", () => {
    const { error, value } = validate({
      fromDate: "2026-01-01",
      toDate: "2026-01-31",
      offset: "30",
    });

    expect(error).toBeUndefined();
    expect(value.offset).toBe(30);
  });

  it("keeps the subscription list filters", () => {
    const { error, value } = validate({
      isActive: "true",
      startDateBefore: "2026-02-01",
      startDateAfter: "2026-01-01",
      endDateBefore: "2026-03-01",
      endDateAfter: "2026-01-15",
      createdAtStart: "2026-01-01",
      createdAtEnd: "2026-01-31",
      sortOrder: "DESC",
    });

    expect(error).toBeUndefined();
    expect(value).toMatchObject({
      isActive: true,
      startDateBefore: "2026-02-01",
      startDateAfter: "2026-01-01",
      endDateBefore: "2026-03-01",
      endDateAfter: "2026-01-15",
      createdAtStart: "2026-01-01",
      createdAtEnd: "2026-01-31",
      sortOrder: "DESC",
    });
  });

  it("rejects unknown query keys instead of forwarding them", () => {
    const { error } = validate({
      page: "1",
      password: "super-secret",
      ownerType: "DRIVER",
    });

    expect(error).toBeDefined();
    expect(error.details.map((detail) => detail.path[0])).toEqual(
      expect.arrayContaining(["password", "ownerType"]),
    );
  });

  it("rejects an unsupported depositURLMatch", () => {
    const { error } = validate({ depositURLMatch: "regex" });
    expect(error).toBeDefined();
    expect(error.details.some((detail) => detail.path[0] === "depositURLMatch")).toBe(
      true,
    );
  });

  it("rejects impossible calendar dates instead of silently rolling them over", () => {
    for (const query of [
      { fromDate: "not-a-date" },
      { toDate: "2026-13-01" },
      { startDate: "2026-02-30" },
    ]) {
      const { error } = validate(query);
      expect(error).toBeDefined();
      expect(error.details.some((detail) => detail.path[0] in query)).toBe(true);
    }
  });

  it("accepts an empty reconcile body and rejects mass-assigned owner fields", () => {
    const validId = "8f14e45f-ea3a-4a57-9c2e-2b5d5b5f5c11";

    expect(schema.reconcileCompanyDeposits.validate({}).error).toBeUndefined();
    expect(
      schema.reconcileCompanyDeposits.validate({
        userDepositUniqueId: validId,
      }).error,
    ).toBeUndefined();
    expect(
      schema.reconcileCompanyDeposits.validate({ userDepositUniqueId: "nope" })
        .error,
    ).toBeDefined();
    expect(
      schema.reconcileCompanyDeposits.validate({ ownerType: "COMPANY" }).error,
    ).toBeDefined();
  });
});
