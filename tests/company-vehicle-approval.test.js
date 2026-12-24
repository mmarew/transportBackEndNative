"use strict";

const mockQuery = jest.fn();
const mockAssertCompanyManageAccess = jest.fn();
const mockAssertVehicleDriversHaveNoOtherActiveCompanyAssociation = jest.fn();
const mockInsertHistoryRecord = jest.fn();

jest.mock("../Services/CompanyHelper.service", () => ({
  db: () => ({ query: (...args) => mockQuery(...args) }),
  paginate: jest.fn(),
  paginatedQuery: jest.fn(),
  assertCompanyManageAccess: (...args) => mockAssertCompanyManageAccess(...args),
}));
jest.mock("../Services/History/History.service", () => ({
  insertHistoryRecord: (...args) => mockInsertHistoryRecord(...args),
}));
jest.mock("../Services/DriverCompanyAssociation.service", () => ({
  assertVehicleDriversHaveNoOtherActiveCompanyAssociation: (...args) =>
    mockAssertVehicleDriversHaveNoOtherActiveCompanyAssociation(...args),
}));
jest.mock("../Services/VehicleOwnership.service", () => ({
  OWNER_ROLE_IDS: { DRIVER: 2, OWNER: 4, COMPANY: 8 },
  getActiveOwnership: jest.fn(),
  endActiveOwnership: jest.fn(),
  createVehicleOwnership: jest.fn(),
}));
jest.mock("../CRUD/Read/ReadData", () => ({
  getData: jest.fn(),
}));

const {
  updateCompanyVehicleApproval,
  updateCompanyVehicle,
} = require("../Services/CompanyVehicle.service");

describe("CompanyVehicle approval workflow", () => {
  const managerUser = { userUniqueId: "manager-1", roleId: 2 };

  beforeEach(() => {
    jest.clearAllMocks();
    mockAssertCompanyManageAccess.mockResolvedValue("company-1");
    mockAssertVehicleDriversHaveNoOtherActiveCompanyAssociation.mockResolvedValue();
    mockInsertHistoryRecord.mockResolvedValue();
  });

  test("approves a pending company vehicle and activates fleetAvailabilityStatus", async () => {
    mockQuery
      // SELECT current row
      .mockResolvedValueOnce([
        [
          {
            companyVehicleUniqueId: "cv-1",
            vehicleUniqueId: "veh-1",
            companyUniqueId: "company-1",
            approvalStatus: "pending",
          },
        ],
      ])
      // SELECT duplicate approved fleet
      .mockResolvedValueOnce([[]])
      // UPDATE CompanyVehicle
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      // SELECT updated row
      .mockResolvedValueOnce([
        [
          {
            companyVehicleUniqueId: "cv-1",
            companyUniqueId: "company-1",
            vehicleUniqueId: "veh-1",
            fleetAvailabilityStatus: "active",
            approvalStatus: "approved",
          },
        ],
      ]);

    const result = await updateCompanyVehicleApproval(
      "cv-1",
      { approvalStatus: "approved" },
      managerUser,
    );

    expect(mockAssertCompanyManageAccess).toHaveBeenCalledWith(
      managerUser,
      "company-1",
    );
    expect(result.data.approvalStatus).toBe("approved");
    expect(result.data.fleetAvailabilityStatus).toBe("active");
  });

  test("rejects a pending company vehicle with reason and keeps fleet inactive", async () => {
    mockQuery
      .mockResolvedValueOnce([
        [
          {
            companyVehicleUniqueId: "cv-1",
            vehicleUniqueId: "veh-1",
            companyUniqueId: "company-1",
            approvalStatus: "pending",
          },
        ],
      ])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([
        [
          {
            companyVehicleUniqueId: "cv-1",
            companyUniqueId: "company-1",
            vehicleUniqueId: "veh-1",
            fleetAvailabilityStatus: "inactive",
            approvalStatus: "rejected",
            approvalReason: "Wrong truck",
          },
        ],
      ]);

    const result = await updateCompanyVehicleApproval(
      "cv-1",
      { approvalStatus: "rejected", approvalReason: "Wrong truck" },
      managerUser,
    );

    expect(result.data.approvalStatus).toBe("rejected");
    expect(result.data.fleetAvailabilityStatus).toBe("inactive");
    expect(result.data.approvalReason).toBe("Wrong truck");
  });

  test("blocks activating fleetAvailabilityStatus before company approval", async () => {
    mockQuery
      // assertCompanyVehicleAccess
      .mockResolvedValueOnce([[{ companyUniqueId: "company-1" }]])
      // SELECT current row
      .mockResolvedValueOnce([
        [
          {
            vehicleUniqueId: "veh-1",
            companyUniqueId: "company-1",
            approvalStatus: "pending",
          },
        ],
      ]);

    await expect(
      updateCompanyVehicle(
        "cv-1",
        { fleetAvailabilityStatus: "active" },
        managerUser,
      ),
    ).rejects.toMatchObject({
      message: "Cannot activate a vehicle before company approval",
      statusCode: 409,
    });
  });
});
