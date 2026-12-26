"use strict";

jest.mock("../Services/CompanyHelper.service", () => ({
  db: jest.fn(),
  paginate: jest.fn(),
  paginatedQuery: jest.fn(),
}));

const { db } = require("../Services/CompanyHelper.service");
const { getBidCounts } = require("../Services/CompanyBid/bidRead.service");

const companyUniqueId = "59542af2-0b2b-4ae5-bd1a-79f122142745";

describe("company bid tab counts", () => {
  const query = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    db.mockReturnValue({ query });
  });

  it("returns the three tab counts from two count queries", async () => {
    query
      .mockResolvedValueOnce([[{ total: 12 }]])
      .mockResolvedValueOnce([[{ submitted: 7, cancelledUnseen: 3 }]]);

    const result = await getBidCounts(companyUniqueId);

    expect(result.message).toBe("Bid counts fetched successfully");
    expect(result.data).toEqual({
      available: 12,
      submitted: 7,
      cancelledUnseen: 3,
    });
    expect(query).toHaveBeenCalledTimes(2);
    expect(String(query.mock.calls[1][0])).toContain(
      "cancelled_by_company",
    );
    expect(String(query.mock.calls[1][0])).toContain(
      "INNER JOIN ShipperRequestBatch b",
    );
    expect(String(query.mock.calls[1][0])).toContain("b.batchDeletedAt IS NULL");
    expect(String(query.mock.calls[1][0])).toContain(
      "b.requestMode = 'company_target'",
    );
  });

  it("returns zeros when the company has no rows", async () => {
    query
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[{ submitted: null, cancelledUnseen: null }]]);

    const result = await getBidCounts(companyUniqueId);

    expect(result.data).toEqual({
      available: 0,
      submitted: 0,
      cancelledUnseen: 0,
    });
  });

  it("rejects when the company id is missing", async () => {
    await expect(getBidCounts()).rejects.toThrow("companyUniqueId is required");
    expect(query).not.toHaveBeenCalled();
  });
});
