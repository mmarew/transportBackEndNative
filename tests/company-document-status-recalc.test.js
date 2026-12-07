"use strict";

const mockInsertData = jest.fn();
const mockGetData = jest.fn();
const mockCompanyStatusSync = jest.fn();
const mockConnection = { query: jest.fn() };

jest.mock("../CRUD/Create/CreateData", () => ({
  insertData: mockInsertData,
}));
jest.mock("../CRUD/Read/ReadData", () => ({
  getData: mockGetData,
}));
jest.mock("../Middleware/Database.config", () => ({
  pool: { query: jest.fn() },
}));
jest.mock("../Utils/TransactionContext", () => ({
  transactionStorage: { getStore: () => mockConnection },
}));
jest.mock("../Services/CompanyStatus.service", () => ({
  syncCompanyStatus: mockCompanyStatusSync,
}));
jest.mock("../Services/Account", () => ({
  accountStatus: jest.fn(),
}));
jest.mock("../Services/VehicleStatus.service", () => ({
  recalculateVehicleStatus: jest.fn(),
}));
jest.mock("../Services/AttachedDocuments/update.service", () => ({
  resolveRecalcTargets: jest.fn(),
  enqueueRecalc: jest.fn(),
}));

const {
  createAttachedDocument,
} = require("../Services/AttachedDocuments/create.service");

describe("company document status refresh", () => {
  beforeEach(() => {
    mockInsertData.mockReset().mockResolvedValue({ affectedRows: 1 });
    mockGetData.mockReset().mockResolvedValue([]);
    mockCompanyStatusSync.mockReset().mockResolvedValue({ changed: true });
    mockConnection.query.mockReset().mockResolvedValue([[], []]);
  });

  test("recalculates the company status after a required document upload", async () => {
    await createAttachedDocument({
      ownerType: "company",
      ownerUniqueId: "company-uuid",
      documentTypeId: 8,
      uploadedByUserId: "admin-uuid",
      attachedDocumentName: "/uploads/license.pdf",
    });

    expect(mockCompanyStatusSync).toHaveBeenCalledWith(
      "company-uuid",
      "admin-uuid",
    );
  });
});
