"use strict";

const assignmentReadService = require("../Services/CompanyAssignment/assignmentRead.service");

describe("getAssignmentCounts", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("deduplicates multiple completed rows sharing the same shipperRequestUniqueId", async () => {
    jest.spyOn(assignmentReadService, "getAssignments").mockResolvedValueOnce({
      data: [
        {
          assignmentUniqueId: "asg-1",
          tabCategory: "completed",
          shipperRequest: { shipperRequestUniqueId: "sr-1", shipperRequestId: 1 },
        },
        {
          assignmentUniqueId: "asg-2",
          tabCategory: "completed",
          shipperRequest: { shipperRequestUniqueId: "sr-1", shipperRequestId: 1 },
        },
        {
          assignmentUniqueId: "asg-3",
          tabCategory: "completed",
          shipperRequest: { shipperRequestUniqueId: "sr-2", shipperRequestId: 2 },
        },
        {
          assignmentUniqueId: "asg-4",
          tabCategory: "completed",
          shipperRequest: { shipperRequestUniqueId: "sr-2", shipperRequestId: 2 },
        },
        {
          assignmentUniqueId: "asg-5",
          tabCategory: "completed",
          shipperRequest: { shipperRequestUniqueId: "sr-3", shipperRequestId: 3 },
        },
        {
          assignmentUniqueId: "asg-6",
          tabCategory: "completed",
          shipperRequest: { shipperRequestUniqueId: "sr-3", shipperRequestId: 3 },
        },
        {
          assignmentUniqueId: "asg-7",
          tabCategory: "completed",
          shipperRequest: { shipperRequestUniqueId: "sr-4", shipperRequestId: 4 },
        },
      ],
      pagination: { totalItems: 7 },
    });

    const counts = await assignmentReadService.getAssignmentCounts({
      companyBidRequestUniqueId: "907bd90a-06b6-4bf9-a64e-4d42ff55b464",
    });

    expect(counts).toEqual({
      unassigned: 0,
      assigned: 0,
      completed: 4,
      rejected: 0,
      rejectedUnseen: 0,
    });
  });

  it("prefers higher priority category for a slot and keeps distinct rejected rows", async () => {
    jest.spyOn(assignmentReadService, "getAssignments").mockResolvedValueOnce({
      data: [
        {
          assignmentUniqueId: "asg-old",
          tabCategory: "unassigned",
          shipperRequest: { shipperRequestUniqueId: "sr-1", shipperRequestId: 1 },
        },
        {
          assignmentUniqueId: "asg-done",
          tabCategory: "completed",
          shipperRequest: { shipperRequestUniqueId: "sr-1", shipperRequestId: 1 },
        },
        {
          assignmentUniqueId: "asg-rej-1",
          tabCategory: "rejected",
          isDriverExitSeenByCompany: "not seen by company yet",
          shipperRequest: { shipperRequestUniqueId: "sr-1", shipperRequestId: 1 },
        },
        {
          assignmentUniqueId: "asg-rej-2",
          tabCategory: "rejected",
          isDriverExitSeenByCompany: "seen by company",
          shipperRequest: { shipperRequestUniqueId: "sr-1", shipperRequestId: 1 },
        },
      ],
      pagination: { totalItems: 4 },
    });

    const counts = await assignmentReadService.getAssignmentCounts({
      companyBidRequestUniqueId: "bid-1",
    });

    expect(counts).toEqual({
      unassigned: 0,
      assigned: 0,
      completed: 1,
      rejected: 2,
      rejectedUnseen: 1,
    });
  });
});
