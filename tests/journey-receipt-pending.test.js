"use strict";

jest.mock("../Middleware/Database.config", () => ({
  pool: { query: jest.fn() },
  config: {},
}));

const fs = require("fs");
const path = require("path");
const { pool } = require("../Middleware/Database.config");
const schemaIndex = require("../Database/schema/index");
const journeyDdl = require("../Database/schema/06_driver_orders");
const validation = require("../Validations/Receipts.schema");
const { RECEIPTS_ENDPOINTS } = require("../Routes/EndPoints/receipts.endpoints");
const receiptService = require("../Services/Receipts/receipt.service");

const readSource = (relativePath) =>
  fs.readFileSync(path.join(__dirname, "..", relativePath), "utf8");

describe("journey pending receipt flag", () => {
  test("Journey schema has journeyReceiptIssued and the pending index", () => {
    expect(journeyDdl).toContain(
      "journeyReceiptIssued TINYINT(1) NOT NULL DEFAULT 0",
    );
    expect(journeyDdl).toContain(
      "INDEX idx_journey_receipt_pending (journeyReceiptIssued, journeyCompletedAt)",
    );
    expect(schemaIndex).toContain(journeyDdl);
  });

  test("migration adds the column, backfills from JobRecite, and runs on db:migrate", () => {
    const source = readSource("Services/Database/tableManage.service.js");
    expect(source).toContain("ensureJourneyReceiptIssuedColumn(adminConnection)");
    expect(source).toContain(
      "ADD COLUMN journeyReceiptIssued TINYINT(1) NOT NULL DEFAULT 0",
    );
    expect(source).toContain(
      "ADD INDEX idx_journey_receipt_pending (journeyReceiptIssued, journeyCompletedAt)",
    );
    expect(source).toContain("SET j.journeyReceiptIssued = 1");
  });

  test("journey completion creates no receipt row and no receipt sweep runs", () => {
    const completeSource = readSource(
      "Services/DriverRequest/journeyManagement/complete.service.js",
    );
    expect(completeSource).not.toContain("recordCompletionReceiptTrigger");

    const sweepSource = readSource("Services/Receipts/eimsSweep.service.js");
    expect(sweepSource).not.toContain("recordCompletionReceiptTrigger");
    expect(sweepSource).not.toContain("sweepMissingCompletionReceipts");
  });

  test("receipt issue sets the flag and void clears it in the receipt service", () => {
    const source = readSource("Services/Receipts/receipt.service.js");
    expect(source).toContain("UPDATE Journey SET journeyReceiptIssued = ?");
    expect(source).toContain("markJourneyReceiptIssued(conn, journey.journeyUniqueId, true)");
    expect(source).toContain("markJourneyReceiptIssued(db(), row.jobUniqueId, false)");
    expect(source).toContain('"voided"');
  });

  test("platform receipt issue requires shipper TIN or shipper_dont_have_tin", () => {
    const base = {
      jobSource: "PLATFORM_JOURNEY",
      journeyUniqueId: "11111111-1111-4111-8111-111111111111",
      receiptNumber: "M-001",
    };
    expect(validation.generateReceipt.validate(base).error).toBeDefined();
    expect(
      validation.generateReceipt.validate({ ...base, customerTin: "1234567890" })
        .error,
    ).toBeUndefined();
    expect(
      validation.generateReceipt.validate({
        ...base,
        receiptNumber: "",
        customerTin: "1234567890",
      }).error,
    ).toBeDefined();
    expect(
      validation.generateReceipt.validate({ ...base, customerTin: "1234567890" })
        .error,
    ).toBeUndefined();
    expect(
      validation.generateReceipt.validate({
        ...base,
        customerTin: "shipper_dont_have_tin",
      }).error,
    ).toBeUndefined();
    expect(
      validation.generateReceipt.validate({ ...base, customerTin: "12345" })
        .error,
    ).toBeDefined();
    expect(
      validation.generateReceipt.validate({
        ...base,
        customerTin: "shipper_dont_have_tin",
        commissionRatePercent: 12.5,
      }).error,
    ).toBeUndefined();
    expect(
      validation.generateReceipt.validate({
        ...base,
        customerTin: "1234567890",
        commissionRatePercent: 120,
      }).error,
    ).toBeDefined();
    const source = readSource("Services/Receipts/receipt.service.js");
    expect(source).toContain('manual === "shipper_dont_have_tin"');
    expect(source).toContain("data.commissionRatePercent");
    expect(source).toContain("data.receiptNumber");
    expect(source).toContain("assertReceiptNumberAvailable");
    const financeSource = readSource(
      "Services/CompanyFinance/companyFinance.service.js",
    );
    expect(financeSource).toContain("commissionRatePercent === undefined");
  });

  test("off-platform receipt validates optional TIN and place coordinates", () => {
    const base = {
      jobSource: "OFF_PLATFORM",
      receiptNumber: "M-002",
      companyUniqueId: "11111111-1111-4111-8111-111111111111",
      jobCompletedAt: "2026-12-20T09:00:00.000Z",
      serviceDescription: "Grain delivery",
      shipperPhoneNumber: "+251911000001",
      originPlace: "Adama",
      amount: 1000,
      driverPhone: "+251911000002",
    };
    expect(validation.generateReceipt.validate(base).error).toBeUndefined();
    expect(
      validation.generateReceipt.validate({ ...base, receiptNumber: "" })
        .error,
    ).toBeDefined();
    expect(
      validation.generateReceipt.validate({
        ...base,
        commissionRatePercent: 3,
      }).error,
    ).toBeUndefined();
    expect(
      validation.generateReceipt.validate({ ...base, customerTin: "" }).error,
    ).toBeUndefined();
    expect(
      validation.generateReceipt.validate({
        ...base,
        customerTin: "1234567890",
      }).error,
    ).toBeUndefined();
    expect(
      validation.generateReceipt.validate({ ...base, customerTin: "12345" })
        .error,
    ).toBeDefined();
    expect(
      validation.generateReceipt.validate({
        ...base,
        originLatitude: 8.54,
        originLongitude: 39.27,
        destinationLatitude: 7.68,
        destinationLongitude: 38.31,
      }).error,
    ).toBeUndefined();
    expect(
      validation.generateReceipt.validate({ ...base, originLatitude: 8.54 })
        .error,
    ).toBeDefined();
    const source = readSource("Services/Receipts/receipt.service.js");
    expect(source).toContain("assertCanIssueCompanyReceipt");
    expect(source).toContain("MANAGER_COMPANY_ROLE_IDS");
  });

  test("manual income receipt requires income UUID, receipt number, and optional valid TIN", () => {
    const base = {
      jobSource: "MANUAL_INCOME",
      companyIncomeUniqueId: "11111111-1111-4111-8111-111111111111",
      receiptNumber: "M-100",
    };
    expect(validation.generateReceipt.validate(base).error).toBeUndefined();
    expect(
      validation.generateReceipt.validate({ ...base, receiptNumber: "" }).error,
    ).toBeDefined();
    expect(
      validation.generateReceipt.validate({ ...base, companyIncomeUniqueId: undefined })
        .error,
    ).toBeDefined();
    expect(
      validation.generateReceipt.validate({
        ...base,
        customerTin: "1234567890",
        customerName: "Customer A",
      }).error,
    ).toBeUndefined();
    expect(
      validation.generateReceipt.validate({ ...base, customerTin: "123" }).error,
    ).toBeDefined();
    expect(
      validation.generateReceipt.validate({ ...base, journeyUniqueId: "11111111-1111-4111-8111-111111111111" })
        .error,
    ).toBeDefined();
    const source = readSource("Services/Receipts/receipt.service.js");
    expect(source).toContain("getReceiptByIncome");
    expect(source).toContain("linkReceiptToIncome");
    expect(source).toContain("generateIncomeReceipt");
    expect(source).toContain("companyIncomeUniqueId: income.companyIncomeUniqueId");
    const tableManage = readSource("Services/Database/tableManage.service.js");
    expect(tableManage).toContain("ensureJobReciteIncomeLinkColumn(adminConnection)");
    expect(tableManage).toContain("uk_job_recite_company_income");
    const receiptSchema = readSource("Database/schema/24_receipts.js");
    expect(receiptSchema).toContain("companyIncomeUniqueId VARCHAR(36) NULL");
    expect(receiptSchema).toContain("MANUAL_INCOME");
  });

  test("receipt number is unique when a company has no registration number", () => {
    const source = readSource("Services/Receipts/receipt.service.js");
    expect(source).toContain('return `JR-${reg}-${companyJobId}`');
    expect(source).toContain('return `JR-${companyTag || "X"}-${companyJobId}`');
  });

  test("off-platform receipt marks its journey and blocks a second issue", () => {
    const source = readSource("Services/Receipts/receipt.service.js");
    expect(source).toContain(
      "markJourneyReceiptIssued(conn, offPlatform.journeyUniqueId, true)",
    );
    expect(source).toContain("assertJourneyHasNoOtherReceipt");
    expect(source).toContain("This job already has receipt");
    // The pending list also skips journeys that an off-platform receipt owns.
    expect(source).toContain("JSON_UNQUOTE(JSON_EXTRACT(off_jr.serviceSnapshot, '$.journeyUniqueId')) = j.journeyUniqueId");
    // Void reverses the linked income and keeps the off-platform flag set.
    expect(source).toContain("if (row.companyIncomeUniqueId) {");
    expect(source).toContain('row.jobSource === "PLATFORM_JOURNEY" && row.jobUniqueId');
  });

  test("startup backfills off-platform journeys as receipted", () => {
    const source = readSource("Services/Database/tableManage.service.js");
    expect(source).toContain("backfillOffPlatformJourneyReceipts(adminConnection)");
    expect(source).toContain("jr.jobSource = 'OFF_PLATFORM'");
    expect(source).toContain("SET j.journeyReceiptIssued = 1");
  });

  test("pending journeys endpoint and query validation are wired", () => {
    expect(RECEIPTS_ENDPOINTS.GET_PENDING_JOURNEY_RECEIPTS).toBe(
      "/api/transportCompany/receipts/pending-journeys",
    );
    const routesSource = readSource("Routes/Receipts.routes.js");
    const pendingRoutePos = routesSource.indexOf(
      "EP.ROUTER.GET_PENDING_JOURNEY_RECEIPTS",
    );
    const receiptByIdPos = routesSource.indexOf("EP.ROUTER.GET_RECEIPT_BY_ID");
    expect(pendingRoutePos).toBeGreaterThan(-1);
    expect(pendingRoutePos).toBeLessThan(receiptByIdPos);

    const ok = validation.listPendingJourneyReceiptsQuery.validate({
      companyUniqueId: "11111111-1111-4111-8111-111111111111",
      page: 1,
      limit: 20,
    });
    expect(ok.error).toBeUndefined();
    const bad = validation.listPendingJourneyReceiptsQuery.validate({
      receiptStatus: "issued",
    });
    expect(bad.error).toBeDefined();
  });

  test("listPendingJourneyReceipts filters pending journeys for the company", async () => {
    pool.query.mockReset();
    pool.query.mockImplementation(async (sql) => {
      if (sql.includes("SELECT companyUniqueId FROM CompanyMembership")) {
        return [[{ companyUniqueId: "co-1" }]];
      }
      if (sql.includes("COUNT(*) AS total")) {
        return [[{ total: 1 }]];
      }
      if (sql.includes("pending.journeyCompletedAt DESC")) {
        return [
          [
            {
              journeyUniqueId: "j-1",
              journeyDecisionUniqueId: "d-1",
              journeyCompletedAt: "2026-12-20 10:00:00",
              shippingCostByDriver: 1200,
              shippingCost: 1000,
              shipperRequestUniqueId: "sr-1",
              shipperRequestId: 34,
              batchUniqueId: "batch-1",
              batchId: 12,
              originPlace: "Addis Ababa",
              destinationPlace: "Adama",
              shippableItemName: "Cement",
              shippableItemQtyInQuintal: 100,
              driverName: "Driver One",
            },
          ],
        ];
      }
      return [[]];
    });

    const result = await receiptService.listPendingJourneyReceipts(
      { companyUniqueId: "co-1", page: 1, limit: 10 },
      { userUniqueId: "u-1", roleId: 7 },
    );

    expect(result.data).toEqual([
      expect.objectContaining({
        journeyUniqueId: "j-1",
        originPlace: "Addis Ababa",
        destinationPlace: "Adama",
        batchUniqueId: "batch-1",
        batchId: 12,
        shipperRequestUniqueId: "sr-1",
        shipperRequestId: 34,
        amount: 1200,
        driverName: "Driver One",
      }),
    ]);
    expect(result.pagination.total).toBe(1);

    const selectCall = pool.query.mock.calls.find(([sql]) =>
      sql.includes("pending.journeyCompletedAt DESC"),
    );
    expect(selectCall[0]).toContain("j.journeyReceiptIssued = 0");
    expect(selectCall[0]).toContain("j.journeyStatusId = ?");
    expect(selectCall[0]).toContain("sr.targetCompanyUniqueId = ?");
    expect(selectCall[0]).toContain("sr.shipperRequestId");
    expect(selectCall[0]).toContain("srb.batchId");
    expect(selectCall[1].slice(1, 5)).toEqual(["co-1", "co-1", "co-1", "co-1"]);
  });
});
