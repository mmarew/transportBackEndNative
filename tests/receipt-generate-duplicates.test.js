"use strict";

jest.mock("../Middleware/Database.config", () => ({
  pool: { query: jest.fn() },
  config: {},
}));

jest.mock("../Services/Receipts/taxProfile.service", () => ({
  getPlatformTaxProfile: jest.fn(),
}));

jest.mock("../Services/Receipts/taxRate.service", () => ({
  resolveTaxRate: jest.fn(async () => ({ rate: 0 })),
}));

jest.mock("../Services/CompanyFinance/companyFinance.service", () => ({
  recordJourneyCompanyIncome: jest.fn(async () => ({
    data: { companyIncomeUniqueId: "income-1" },
  })),
}));

const { pool } = require("../Middleware/Database.config");
const receiptService = require("../Services/Receipts/receipt.service");
const globalErrorHandler = require("../Middleware/GlobalErrorHandler");

const COMPANY_ID = "34e32fb8-7009-450a-8079-16bbca40c838";
const JOURNEY_ID = "6049a64c-dda9-4e6c-98d7-a2142781395a";
const FISCAL_KEY = `job:${JOURNEY_ID}:JOB_COMPLETION`;
const USER = { userUniqueId: "admin-1", roleId: 7 };

const journeyRow = {
  journeyUniqueId: JOURNEY_ID,
  journeyStatusId: 9,
  journeyCompletedAt: "2026-12-11T19:30:00.000Z",
  journeyCreatedAt: "2026-12-11T19:00:00.000Z",
  journeyDecisionUniqueId: "decision-1",
  shippingCostByDriver: "540000.00",
  shippingCost: "540000.00",
  shipperRequestUniqueId: "shipper-req-1",
  targetCompanyUniqueId: COMPANY_ID,
  originPlace: "Addis Ababa",
  destinationPlace: "Adama",
  driverUserUniqueId: "driver-1",
  driverName: "Driver One",
};

const companyRow = {
  companyUniqueId: COMPANY_ID,
  companyName: "Test Company",
  companyRegistrationNumber: null,
  companyPhone: "+251911000000",
  companyEmail: "company@example.com",
  companyAddress: "Addis Ababa",
};

function makeReceipt(overrides = {}) {
  return {
    jobReciteId: 1,
    jobReciteUniqueId: "rec-1",
    receiptNumber: "R-001",
    companyUniqueId: COMPANY_ID,
    companyJobId: 1,
    jobType: "TRANSPORT_JOURNEY",
    jobSource: "PLATFORM_JOURNEY",
    jobUniqueId: JOURNEY_ID,
    externalJobReference: null,
    idempotencyKey: null,
    transactionType: "JOB_COMPLETION",
    receiptStatus: "awaiting_company",
    receiptSource: "AUTO_COMPLETION",
    generatedByUserUniqueId: null,
    vatRate: 0,
    vatMode: "exclusive",
    netAmount: "540000.00",
    vatAmount: "0.00",
    totalAmount: "540000.00",
    currency: "ETB",
    paymentStatus: "unpaid",
    customerSnapshot: "{}",
    serviceSnapshot: "{}",
    issuerSnapshot: "{}",
    fiscalProvider: null,
    fiscalEnvironment: null,
    fiscalIdempotencyKey: FISCAL_KEY,
    fiscalRequestPayload: null,
    fiscalResponsePayload: null,
    fiscalReceiptId: null,
    fiscalReceiptNumber: null,
    fiscalVerificationCode: null,
    fiscalQrData: null,
    fiscalStatus: null,
    fiscalSubmittedAt: null,
    fiscalAcknowledgedAt: null,
    fiscalLastErrorCode: null,
    fiscalLastErrorMessage: null,
    fiscalRetryCount: 0,
    jobCompletedAt: journeyRow.journeyCompletedAt,
    issuedAt: null,
    issuedByUserUniqueId: null,
    createdAt: "2026-12-11T19:31:00.000Z",
    ...overrides,
  };
}

const UNIQUE_KEYS = [
  {
    name: "uk_job_recite_unique_id",
    values: (r) => [r.jobReciteUniqueId],
  },
  {
    name: "uk_job_recite_company_job",
    values: (r) => [r.companyUniqueId, r.companyJobId],
  },
  {
    name: "uk_job_recite_job_tx",
    values: (r) => [r.jobType, r.jobUniqueId, r.transactionType],
  },
  {
    name: "uk_job_recite_company_number",
    values: (r) => [r.companyUniqueId, r.receiptNumber],
    nullable: true,
  },
  {
    // Matches the legacy global index still present in the live database.
    name: "uk_job_recite_number",
    values: (r) => [r.receiptNumber],
    nullable: true,
  },
  {
    name: "uk_job_recite_fiscal_idempotency",
    values: (r) => [r.fiscalIdempotencyKey],
    nullable: true,
  },
  {
    name: "uk_job_recite_company_income",
    values: (r) => [r.companyIncomeUniqueId],
    nullable: true,
  },
];

/**
 * In-memory JobRecite store that enforces the same unique keys as MySQL so
 * the self-healing paths are exercised under real duplicate-key failures.
 */
function createReceiptStore(initialRows = []) {
  const rows = initialRows.map((r, i) => ({
    jobReciteId: i + 1,
    ...r,
  }));

  function assertUnique(candidate, ignoreId = null) {
    for (const key of UNIQUE_KEYS) {
      const candidateValues = key.values(candidate);
      if (
        key.nullable &&
        candidateValues.some((v) => v === null || v === undefined)
      ) {
        continue;
      }
      const conflict = rows.find(
        (r) =>
          r.jobReciteUniqueId !== ignoreId &&
          JSON.stringify(key.values(r)) === JSON.stringify(candidateValues),
      );
      if (conflict) {
        const error = new Error(
          `Duplicate entry '${candidateValues.join("-")}' for key 'JobRecite.${key.name}'`,
        );
        error.code = "ER_DUP_ENTRY";
        error.sqlMessage = error.message;
        error.sqlState = "23000";
        throw error;
      }
    }
  }

  function query(sql, params = []) {
    const normalized = sql.replace(/\s+/g, " ").trim();

    if (
      normalized.startsWith("SELECT") &&
      normalized.includes("FROM Journey j")
    ) {
      return Promise.resolve([[journeyRow]]);
    }
    if (normalized.includes("FROM CompanyMembership")) {
      return Promise.resolve([
        [
          {
            companyUniqueId: COMPANY_ID,
            companyRoleUniqueId: "57898801-e280-4020-9178-f5122fe6bec9",
          },
        ],
      ]);
    }
    if (normalized.includes("FROM TransportCompany")) {
      return Promise.resolve([[companyRow]]);
    }
    if (normalized.includes("FROM AttachedDocuments")) {
      return Promise.resolve([[]]);
    }

    if (normalized.startsWith("SELECT * FROM JobRecite")) {
      let matched = rows.slice();
      if (normalized.includes("WHERE jobReciteUniqueId = ?")) {
        matched = matched.filter((r) => r.jobReciteUniqueId === params[0]);
      } else if (normalized.includes("WHERE jobType = ? AND jobUniqueId = ?")) {
        matched = matched.filter(
          (r) =>
            r.jobType === params[0] &&
            r.jobUniqueId === params[1] &&
            r.transactionType === params[2],
        );
      } else if (normalized.includes("WHERE companyIncomeUniqueId = ?")) {
        matched = matched.filter((r) => r.companyIncomeUniqueId === params[0]);
      } else if (normalized.includes("ORDER BY jobReciteId ASC")) {
        const [
          companyUniqueId,
          journeyUniqueId,
          fiscalKey,
          receiptNumber,
          jId,
          fKey,
        ] = params;
        matched = matched.filter(
          (r) =>
            (r.companyUniqueId === companyUniqueId &&
              r.jobType === "TRANSPORT_JOURNEY" &&
              r.jobUniqueId === journeyUniqueId &&
              r.transactionType === "JOB_COMPLETION") ||
            r.fiscalIdempotencyKey === fiscalKey ||
            (r.receiptNumber === receiptNumber &&
              (r.jobUniqueId === jId || r.fiscalIdempotencyKey === fKey)),
        );
      } else if (
        normalized.includes("WHERE companyUniqueId = ? AND receiptNumber = ?")
      ) {
        matched = matched.filter(
          (r) =>
            r.companyUniqueId === params[0] && r.receiptNumber === params[1],
        );
      }
      return Promise.resolve([matched]);
    }

    if (normalized.startsWith("INSERT INTO JobRecite SET ?")) {
      const candidate = { jobReciteId: rows.length + 1, ...params[0] };
      assertUnique(candidate);
      rows.push(candidate);
      return Promise.resolve([{ affectedRows: 1 }]);
    }

    if (normalized.startsWith("UPDATE JobRecite")) {
      const setClause = normalized.split("SET")[1].split("WHERE")[0];
      const whereClause = normalized.split("WHERE")[1];
      const targetId = whereClause.includes("jobReciteUniqueId = ?")
        ? params[params.length - 1]
        : null;
      const target = rows.find((r) => r.jobReciteUniqueId === targetId);
      if (!target) return Promise.resolve([{ affectedRows: 0 }]);
      if (
        whereClause.includes("receiptStatus <> 'issued'") &&
        target.receiptStatus === "issued"
      ) {
        return Promise.resolve([{ affectedRows: 0 }]);
      }
      if (
        whereClause.includes("receiptStatus <> 'voided'") &&
        target.receiptStatus === "voided"
      ) {
        return Promise.resolve([{ affectedRows: 0 }]);
      }
      // Map SET columns to bind parameter positions; literal assignments such
      // as `receiptNumber = NULL` consume no bind parameter.
      const assignments = setClause
        .split(",")
        .map((part) => part.trim().match(/^(\w+)\s*=\s*(.+)$/))
        .filter(Boolean);
      const updated = { ...target };
      let paramIndex = 0;
      assignments.forEach(([, col, valueExpr]) => {
        if (valueExpr === "?") {
          updated[col] = params[paramIndex++];
        } else if (valueExpr === "NULL") {
          updated[col] = null;
        } else {
          updated[col] = valueExpr.replace(/^'(.*)'$/, "$1");
        }
      });
      assertUnique(updated, target.jobReciteUniqueId);
      Object.assign(target, updated);
      return Promise.resolve([{ affectedRows: 1 }]);
    }

    if (normalized.startsWith("UPDATE Journey")) {
      return Promise.resolve([{ affectedRows: 1 }]);
    }

    return Promise.resolve([[]]);
  }

  return { rows, query };
}

function installStore(store) {
  pool.query.mockReset();
  pool.query.mockImplementation((sql, params) => store.query(sql, params));
}

beforeEach(() => {
  require("../Services/Receipts/taxProfile.service").getPlatformTaxProfile.mockResolvedValue(
    {
      vatRate: 0,
      vatMode: "exclusive",
      defaultCurrency: "ETB",
      issuerTin: "123456789012345",
      issuerName: "Platform",
    },
  );
  jest.spyOn(require("../Utils/logger"), "warn").mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("POST /api/transportCompany/receipts/generate duplicate self-healing", () => {
  test("issues the existing awaiting_company receipt and voids legacy duplicate rows", async () => {
    const store = createReceiptStore([
      makeReceipt({
        jobReciteUniqueId: "legacy-1",
        companyJobId: 1,
        receiptNumber: "AUTO-1",
        receiptStatus: "awaiting_company",
        receiptSource: "AUTO_COMPLETION",
        fiscalIdempotencyKey: FISCAL_KEY,
        companyIncomeUniqueId: "income-1",
      }),
      makeReceipt({
        jobReciteUniqueId: "legacy-2",
        companyJobId: 2,
        jobType: "OTHER",
        jobUniqueId: "income-legacy-2",
        receiptNumber: "AUTO-2",
        receiptStatus: "awaiting_company",
        receiptSource: "AUTO_COMPLETION",
        fiscalIdempotencyKey: FISCAL_KEY,
      }),
    ]);
    installStore(store);

    const result = await receiptService.generateReceipt(
      {
        jobSource: "PLATFORM_JOURNEY",
        journeyUniqueId: JOURNEY_ID,
        receiptNumber: "R-001",
        customerTin: "1234567890",
      },
      USER,
    );

    expect(result.message).toBe("Receipt generated");
    expect(result.data.receiptNumber).toBe("R-001");
    expect(result.data.receiptStatus).toBe("issued");
    expect(store.rows.filter((r) => r.receiptStatus === "voided")).toHaveLength(
      1,
    );
    expect(
      store.rows.find((r) => r.jobReciteUniqueId === "legacy-1").receiptStatus,
    ).toBe("issued");
  });

  test("reuses and issues a legacy row that already holds the requested number", async () => {
    const store = createReceiptStore([
      makeReceipt({
        jobReciteUniqueId: "legacy-number",
        receiptNumber: "001",
        jobUniqueId: JOURNEY_ID,
        fiscalIdempotencyKey: FISCAL_KEY,
        receiptStatus: "awaiting_company",
      }),
    ]);
    installStore(store);

    const result = await receiptService.generateReceipt(
      {
        jobSource: "PLATFORM_JOURNEY",
        journeyUniqueId: JOURNEY_ID,
        receiptNumber: "001",
        customerTin: "1234567890",
      },
      USER,
    );

    expect(result.message).toBe("Receipt generated");
    expect(result.data.receiptNumber).toBe("001");
    expect(
      store.rows.find((r) => r.jobReciteUniqueId === "legacy-number")
        .receiptStatus,
    ).toBe("issued");
  });

  test("returns existing receipt idempotently when the row is already issued", async () => {
    const store = createReceiptStore([
      makeReceipt({
        jobReciteUniqueId: "issued-1",
        receiptNumber: "R-001",
        receiptStatus: "issued",
        fiscalIdempotencyKey: FISCAL_KEY,
      }),
    ]);
    installStore(store);

    const result = await receiptService.generateReceipt(
      {
        jobSource: "PLATFORM_JOURNEY",
        journeyUniqueId: JOURNEY_ID,
        receiptNumber: "R-001",
        customerTin: "1234567890",
      },
      USER,
    );

    expect(result.message).toBe("Receipt already exists");
    expect(result.data.jobReciteUniqueId).toBe("issued-1");
    expect(store.rows).toHaveLength(1);
  });

  test("returns a specific 409 when the number belongs to another receipt", async () => {
    const store = createReceiptStore([
      makeReceipt({
        jobReciteUniqueId: "other-company",
        companyUniqueId: "10be8080-082a-4b08-9ff9-f3160dbaeaeb",
        receiptNumber: "001",
        jobType: "OTHER",
        jobUniqueId: "income-other",
        receiptStatus: "issued",
        fiscalIdempotencyKey: "income:income-other:JOB_COMPLETION",
        companyIncomeUniqueId: "income-other",
      }),
    ]);
    installStore(store);

    await expect(
      receiptService.generateReceipt(
        {
          jobSource: "PLATFORM_JOURNEY",
          journeyUniqueId: JOURNEY_ID,
          receiptNumber: "001",
          customerTin: "1212121211",
        },
        USER,
      ),
    ).rejects.toMatchObject({
      message: "This receipt number is already used by another receipt",
      statusCode: 409,
    });
    expect(store.rows).toHaveLength(1);
  });

  test("GlobalErrorHandler maps known JobRecite duplicate keys to specific 409s and never leaks SQL", () => {
    const err = new Error(
      "Duplicate entry '001' for key 'JobRecite.uk_job_recite_number'",
    );
    err.code = "ER_DUP_ENTRY";
    err.sqlMessage = err.message;
    err.sqlState = "23000";
    const res = { status: jest.fn(), json: jest.fn(), locals: {} };
    res.status.mockReturnValue(res);
    globalErrorHandler(err, {}, res, jest.fn());
    expect(res.status).toHaveBeenCalledWith(409);
    const payload = res.json.mock.calls[0][0];
    expect(payload.error).toBe(
      "This receipt number is already used by another receipt",
    );
    expect(payload.error).not.toContain("Duplicate entry");
  });
});
