"use strict";

const mockQuery = jest.fn();
const mockPaginate = jest.fn();
const mockPaginatedQuery = jest.fn();

jest.mock("../Services/CompanyHelper.service", () => ({
  db: jest.fn(),
  paginate: (...args) => mockPaginate(...args),
  paginatedQuery: (...args) => mockPaginatedQuery(...args),
}));

const { db } = require("../Services/CompanyHelper.service");
const {
  getAssignments,
} = require("../Services/CompanyAssignment/assignmentRead.service");
const { usersRoles } = require("../Utils/ListOfSeedData");

describe("getAssignments shipper access", () => {
  const bidId = "bid-1";
  const companyId = "company-1";
  const shipperId = "shipper-1";

  beforeEach(() => {
    jest.clearAllMocks();
    db.mockReturnValue({ query: mockQuery });
    mockPaginate.mockReturnValue({ page: 1, limit: 10, offset: 0 });
    mockPaginatedQuery.mockResolvedValue({
      data: [],
      pagination: { totalItems: 0 },
    });
  });

  it("lets the batch-owning shipper read assignments without driver scoping", async () => {
    mockQuery
      .mockResolvedValueOnce([
        [{ companyUniqueId: companyId, shipperUserUniqueId: shipperId }],
      ]);

    await getAssignments({
      companyBidRequestUniqueId: bidId,
      user: { userUniqueId: shipperId, roleId: usersRoles.shipperRoleId },
    });

    expect(mockPaginatedQuery.mock.calls[0][2]).toEqual([bidId]);
    expect(mockPaginatedQuery.mock.calls[0][0]).not.toContain(
      "cba.driverUserUniqueId = ?",
    );
  });

  it("keeps non-owning shippers scoped to their own assignment rows", async () => {
    mockQuery
      .mockResolvedValueOnce([
        [{ companyUniqueId: companyId, shipperUserUniqueId: "other-shipper" }],
      ])
      .mockResolvedValueOnce([[]]);

    await getAssignments({
      companyBidRequestUniqueId: bidId,
      user: { userUniqueId: shipperId, roleId: usersRoles.shipperRoleId },
    });

    expect(mockPaginatedQuery.mock.calls[0][2]).toEqual([bidId, shipperId]);
    expect(mockPaginatedQuery.mock.calls[0][0]).toContain(
      "cba.driverUserUniqueId = ?",
    );
  });
});
