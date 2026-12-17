// Receipts E2E tests — fiscal receipt generation, list, download, void and tax profile.
// Self-contained: provisions its own company admin + company via ensureUser/API.

const axios = require("axios");
const { pool } = require("../../Middleware/Database.config");
const { backendURL, usersData } = require("../constants");
const { authConfig } = require("../Utils");
const { ensureUser } = require("../Auth/ensureUser");

const RECEIPTS_URL = backendURL + "/api/receipts";
const TAX_PROFILE_URL = backendURL + "/api/admin/tax-profile";

const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

const expectStatus = async (label, promise, status) => {
  try {
    await promise;
  } catch (error) {
    const actual = error?.response?.status;
    if (actual === status) {
      console.log(`  🛡 GUARD OK: ${label} — rejected with ${status}`);
      return;
    }
    throw new Error(
      `${label}: expected ${status}, got ${actual || error.message} — ${JSON.stringify(
        error?.response?.data || {},
      )}`,
    );
  }
  throw new Error(`${label}: expected rejection with ${status}, but the call succeeded`);
};

const ensureTestCompany = async () => {
  const token = usersData.companyAdmin.token;
  const res = await axios.get(backendURL + "/api/company/companies", authConfig(token));
  const existing = (res.data?.data || []).find(
    (c) => c.companyRegistrationNumber === usersData.company.companyRegistrationNumber,
  );
  if (existing) return existing;

  const created = await axios.post(
    backendURL + "/api/company/companies",
    usersData.company,
    authConfig(token),
  );
  const companyUniqueId = created.data?.data?.companyUniqueId || created.data?.companyUniqueId;
  if (companyUniqueId) return { companyUniqueId };

  const again = await axios.get(backendURL + "/api/company/companies", authConfig(token));
  const found = (again.data?.data || [])[0];
  assert(found?.companyUniqueId, "Company could not be created for companyAdmin");
  return found;
};

const runReceiptTests = async () => {
  console.log("\n── Receipts Workflow ──");

  await ensureUser({ userType: "supperAdmin", options: { fetchAccount: false } });
  await ensureUser({ userType: "companyAdmin", options: { fetchAccount: false } });

  const superToken = usersData.supperAdmin.token;
  const companyToken = usersData.companyAdmin.token;
  const company = await ensureTestCompany();
  assert(company?.companyUniqueId, "Company missing for receipt tests");

  // ── Tax profile ────────────────────────────────────────────────────────────
  const updatedTax = await axios.put(
    TAX_PROFILE_URL,
    {
      vatRate: 15,
      vatMode: "exclusive",
      defaultCurrency: "ETB",
      issuerName: "Transport Platform",
      issuerTin: "0000000000",
    },
    authConfig(superToken),
  );
  assert(updatedTax.data?.data?.vatRate !== undefined, "Tax profile update failed");
  const taxGet = await axios.get(TAX_PROFILE_URL, authConfig(superToken));
  assert(Number(taxGet.data?.data?.vatRate) === 15, "Tax profile GET did not return vatRate 15");
  console.log("✅ Tax profile GET/PUT works");

  // The global /api/admin gate rejects non-admin roles with 401.
  await expectStatus(
    "company admin cannot update tax profile",
    axios.put(TAX_PROFILE_URL, { vatRate: 0 }, authConfig(companyToken)),
    401,
  );
  await expectStatus(
    "invalid vatRate is rejected",
    axios.put(TAX_PROFILE_URL, { vatRate: 20 }, authConfig(superToken)),
    400,
  );

  // ── Off-platform generate ──────────────────────────────────────────────────
  const idempotencyKey = `e2e-${Date.now()}`;
  const offPayload = {
    jobSource: "OFF_PLATFORM",
    jobCompletedAt: new Date().toISOString(),
    serviceDescription: "E2E off-platform transport job",
    originPlace: "Adama",
    destinationPlace: "Addis Ababa",
    amount: 1000,
    driverName: "E2E Driver",
    idempotencyKey,
  };
  const generated = await axios.post(
    RECEIPTS_URL + "/generate",
    offPayload,
    authConfig(companyToken),
  );
  const receipt = generated.data?.data;
  assert(receipt?.jobReciteUniqueId, "Off-platform receipt was not generated");
  assert(receipt.jobSource === "OFF_PLATFORM", "Off-platform jobSource is wrong");
  assert(receipt.jobType === "TRANSPORT_JOURNEY", "Off-platform jobType is wrong");
  assert(Number(receipt.netAmount) === 1000, "Net amount should be 1000");
  assert(Number(receipt.vatAmount) === 150, "VAT amount should be 150");
  assert(Number(receipt.totalAmount) === 1150, "Total amount should be 1150");
  assert(receipt.receiptStatus === "pending_fiscal", "Receipt should be pending_fiscal");
  assert(String(receipt.receiptNumber || "").startsWith("JR-"), "Receipt number format is wrong");
  console.log(`✅ Off-platform receipt generated: ${receipt.receiptNumber}`);

  const idem = await axios.post(
    RECEIPTS_URL + "/generate",
    offPayload,
    authConfig(companyToken),
  );
  assert(
    idem.data?.data?.jobReciteUniqueId === receipt.jobReciteUniqueId,
    "Same idempotencyKey must return the same receipt",
  );
  console.log("✅ Idempotency key returns the same receipt");

  await expectStatus(
    "amount 0 is rejected",
    axios.post(
      RECEIPTS_URL + "/generate",
      { ...offPayload, amount: 0, idempotencyKey: `${idempotencyKey}-zero` },
      authConfig(companyToken),
    ),
    400,
  );
  await expectStatus(
    "missing auth is rejected",
    axios.post(RECEIPTS_URL + "/generate", offPayload),
    401,
  );

  // ── List / detail / download ───────────────────────────────────────────────
  const list = await axios.get(RECEIPTS_URL + "?limit=100", authConfig(companyToken));
  const listed = (list.data?.data || []).find(
    (r) => r.jobReciteUniqueId === receipt.jobReciteUniqueId,
  );
  assert(listed, "Generated receipt is missing from the company list");
  console.log("✅ Receipt list contains the new receipt");

  const detail = await axios.get(
    `${RECEIPTS_URL}/${receipt.jobReciteUniqueId}`,
    authConfig(companyToken),
  );
  assert(detail.data?.data?.jobReciteUniqueId === receipt.jobReciteUniqueId, "Receipt detail mismatch");

  const download = await axios.get(
    `${RECEIPTS_URL}/${receipt.jobReciteUniqueId}/download`,
    authConfig(companyToken),
  );
  assert(
    typeof download.data === "string" && download.data.includes(receipt.receiptNumber),
    "Downloaded receipt HTML does not contain the receipt number",
  );
  console.log("✅ Receipt detail + download work");

  await expectStatus(
    "driver cannot read company receipt",
    axios.get(
      `${RECEIPTS_URL}/${receipt.jobReciteUniqueId}`,
      authConfig(await ensureUser({ userType: "driver", options: { fetchAccount: false } }).then(
        (u) => u.token,
      )),
    ),
    403,
  );

  // ── Void ───────────────────────────────────────────────────────────────────
  await expectStatus(
    "company admin cannot void a receipt",
    axios.post(
      `${RECEIPTS_URL}/${receipt.jobReciteUniqueId}/void`,
      { reason: "E2E guard check" },
      authConfig(companyToken),
    ),
    403,
  );
  const voided = await axios.post(
    `${RECEIPTS_URL}/${receipt.jobReciteUniqueId}/void`,
    { reason: "E2E void test" },
    authConfig(superToken),
  );
  assert(voided.data?.data?.receiptStatus === "voided", "Receipt was not voided");
  console.log("✅ Receipt void works (system admin only)");

  // ── Platform journey generate ──────────────────────────────────────────────
  const [journeys] = await pool.query(
    `SELECT j.journeyUniqueId
       FROM Journey j
       LEFT JOIN JobRecite r
         ON r.jobUniqueId = j.journeyUniqueId
        AND r.jobType = 'TRANSPORT_JOURNEY'
        AND r.transactionType = 'JOB_COMPLETION'
      WHERE j.journeyStatusId = 9 AND r.jobReciteId IS NULL
      LIMIT 1`,
  );
  if (!journeys?.length) {
    console.log("⏩ SKIP: platform journey generate — no completed journey without a receipt");
  } else {
    const journeyUniqueId = journeys[0].journeyUniqueId;
    const platformRes = await axios.post(
      RECEIPTS_URL + "/generate",
      { jobSource: "PLATFORM_JOURNEY", journeyUniqueId },
      authConfig(superToken),
    );
    const platformReceipt = platformRes.data?.data;
    assert(platformReceipt?.jobSource === "PLATFORM_JOURNEY", "Platform receipt jobSource is wrong");
    const dupRes = await axios.post(
      RECEIPTS_URL + "/generate",
      { jobSource: "PLATFORM_JOURNEY", journeyUniqueId },
      authConfig(superToken),
    );
    assert(
      dupRes.data?.data?.jobReciteUniqueId === platformReceipt.jobReciteUniqueId,
      "Duplicate platform generate must return the same receipt",
    );
    console.log(`✅ Platform journey receipt generated: ${platformReceipt.receiptNumber}`);
  }

  console.log("✅ Receipts workflow complete");
};

module.exports = { runReceiptTests };
