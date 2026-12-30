// Receipts E2E tests — fiscal receipt generation, list, download, void and tax profile.
// Self-contained: provisions its own company admin + company via ensureUser/API.

const axios = require("axios");
const { pool } = require("../../Middleware/Database.config");
const { backendURL, usersData } = require("../constants");
const { authConfig } = require("../Utils");
const { ensureUser } = require("../Auth/ensureUser");

const RECEIPTS_URL = backendURL + "/api/transportCompany/receipts";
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
  // The off-platform driver must be an active company member with the driver role.
  await ensureUser({ userType: "driver", options: { fetchAccount: false } });
  const driverPhone = usersData.driver.phoneNumber;
  // Pick one existing vehicle and make sure it is an active vehicle of this company.
  const [vehicleRows] = await pool.query(
    "SELECT vehicleUniqueId, licensePlate FROM Vehicle WHERE vehicleDeletedAt IS NULL LIMIT 1",
  );
  let fleetPlate = null;
  const [driverUserRows] = await pool.query(
    "SELECT userUniqueId FROM Users WHERE phoneNumber = ? AND isDeleted = 0 LIMIT 1",
    [driverPhone],
  );
  assert(driverUserRows?.[0]?.userUniqueId, "Driver user was not found for receipt tests");
  const driverUser = { userUniqueId: driverUserRows[0].userUniqueId };
  const [driverRoleRows] = await pool.query(
    "SELECT companyRoleUniqueId FROM CompanyRoles WHERE companyRoleName = 'driver' AND companyRoleDeletedAt IS NULL LIMIT 1",
  );
  assert(driverRoleRows?.[0], "Seed driver company role is missing");
  const [existingMembership] = await pool.query(
    "SELECT membershipUniqueId FROM CompanyMembership WHERE companyUniqueId = ? AND userUniqueId = ?",
    [company.companyUniqueId, driverUser.userUniqueId],
  );
  if (!existingMembership?.length) {
    await pool.query(
      `INSERT INTO CompanyMembership
        (membershipUniqueId, companyUniqueId, userUniqueId, companyRoleUniqueId,
         membershipStatus, membershipStartDate, membershipCreatedBy, membershipCreatedAt)
       VALUES (?, ?, ?, ?, 'active', NOW(), ?, NOW())`,
      [
        require("crypto").randomUUID(),
        company.companyUniqueId,
        driverUser.userUniqueId,
        driverRoleRows[0].companyRoleUniqueId,
        driverUser.userUniqueId,
      ],
    );
  }
  if (vehicleRows?.[0]) {
    const vehicleId = vehicleRows[0].vehicleUniqueId;
    fleetPlate = vehicleRows[0].licensePlate;
    const [fleetMembership] = await pool.query(
      "SELECT companyVehicleUniqueId FROM CompanyVehicle WHERE companyUniqueId = ? AND vehicleUniqueId = ?",
      [company.companyUniqueId, vehicleId],
    );
    if (!fleetMembership?.length) {
      await pool.query(
        `INSERT INTO CompanyVehicle
          (companyVehicleUniqueId, companyUniqueId, vehicleUniqueId, fleetAvailabilityStatus,
           assignmentStartDate, companyVehicleCreatedBy)
         VALUES (?, ?, ?, 'active', NOW(), ?)`,
        [require("crypto").randomUUID(), company.companyUniqueId, vehicleId, driverUser.userUniqueId],
      );
    }
  }
  const idempotencyKey = `e2e-${Date.now()}`;
  const offPayload = {
    jobSource: "OFF_PLATFORM",
    receiptNumber: `JR-E2E-${Date.now()}`,
    jobCompletedAt: new Date().toISOString(),
    serviceDescription: "E2E off-platform transport job",
    originPlace: "Adama",
    destinationPlace: "Addis Ababa",
    amount: 1000,
    shipperPhoneNumber: usersData.shipper.phoneNumber,
    driverPhone,
    ...(fleetPlate ? { vehiclePlate: fleetPlate } : {}),
    idempotencyKey,
  };
  await expectStatus(
    "non-member driver phone is rejected",
    axios.post(
      RECEIPTS_URL + "/generate",
      { ...offPayload, driverPhone: "+251900000000", idempotencyKey: `${idempotencyKey}-bad-driver` },
      authConfig(companyToken),
    ),
    400,
  );
  await expectStatus(
    "vehicle that is not an active company vehicle is rejected",
    axios.post(
      RECEIPTS_URL + "/generate",
      { ...offPayload, vehiclePlate: "E2E-NOT-A-COMPANY-VEHICLE", idempotencyKey: `${idempotencyKey}-bad-vehicle` },
      authConfig(companyToken),
    ),
    400,
  );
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
  assert(
    receipt.receiptStatus === "issued",
    "Without EIMS the receipt must be issued in the normal way",
  );
  assert(receipt.issuedAt, "Issued receipt must have issuedAt");
  assert(
    receipt.fiscalStatus === "not_required",
    "Fiscal status must be not_required while EIMS is off",
  );
  assert(String(receipt.receiptNumber || "").startsWith("JR-"), "Receipt number format is wrong");
  assert(
    receipt.serviceSnapshot?.originPlace === offPayload.originPlace &&
      receipt.serviceSnapshot?.destinationPlace === offPayload.destinationPlace,
    "serviceSnapshot must copy pickup/destination from ShipperRequest",
  );
  const [srRows] = await pool.query(
    `SELECT shipperRequestUniqueId, journeyStatusId, originPlace, destinationPlace
       FROM ShipperRequest WHERE shipperRequestUniqueId = ? LIMIT 1`,
    [receipt.jobUniqueId],
  );
  const sr = srRows?.[0];
  assert(sr, "Off-platform receipt must link to a ShipperRequest");
  assert(Number(sr.journeyStatusId) === 9, "Off-platform ShipperRequest status must be 9");
  assert(
    sr.originPlace === offPayload.originPlace && sr.destinationPlace === offPayload.destinationPlace,
    "ShipperRequest must be the source of pickup/destination",
  );
  console.log(`✅ Off-platform receipt generated: ${receipt.receiptNumber}`);

  await expectStatus(
    "originPlace (pickup) is required",
    axios.post(
      RECEIPTS_URL + "/generate",
      { ...offPayload, originPlace: undefined, idempotencyKey: `${idempotencyKey}-no-origin` },
      authConfig(companyToken),
    ),
    400,
  );
  await expectStatus(
    "shipperPhoneNumber is required",
    axios.post(
      RECEIPTS_URL + "/generate",
      { ...offPayload, shipperPhoneNumber: undefined, idempotencyKey: `${idempotencyKey}-no-shipper` },
      authConfig(companyToken),
    ),
    400,
  );

  const idem = await axios.post(
    RECEIPTS_URL + "/generate",
    offPayload,
    authConfig(companyToken),
  );
  assert(
    idem.data?.data?.jobReciteUniqueId === receipt.jobReciteUniqueId,
    "Same idempotencyKey must return the same receipt",
  );
  const [srAfterIdem] = await pool.query(
    `SELECT COUNT(*) AS cnt FROM ShipperRequest WHERE shipperRequestUniqueId = ?`,
    [receipt.jobUniqueId],
  );
  assert(
    Number(srAfterIdem?.[0]?.cnt) === 1,
    "Idempotent retry must not create a duplicate ShipperRequest",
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
  const events = await axios.get(
    `${RECEIPTS_URL}/${receipt.jobReciteUniqueId}/events`,
    authConfig(companyToken),
  );
  assert(Array.isArray(events.data?.data), "Receipt events must return a list");
  console.log("✅ Receipt detail + download + fiscal events work");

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
       JOIN JourneyDecisions jd ON jd.journeyDecisionUniqueId = j.journeyDecisionUniqueId
       LEFT JOIN ShipperRequest sr ON sr.shipperRequestId = jd.shipperRequestId
       LEFT JOIN ShipperRequestBatch srb ON srb.batchUniqueId = sr.shipperRequestBatchUniqueId
       LEFT JOIN CompanyBidVehicleAssignment cbva
         ON cbva.journeyDecisionUniqueId = jd.journeyDecisionUniqueId
        AND cbva.assignmentDeletedAt IS NULL
       LEFT JOIN CompanyBidRequest cbr
         ON cbr.companyBidRequestUniqueId = cbva.companyBidRequestUniqueId
       LEFT JOIN JobRecite r
         ON r.jobUniqueId = j.journeyUniqueId
        AND r.jobType = 'TRANSPORT_JOURNEY'
        AND r.transactionType = 'JOB_COMPLETION'
      WHERE j.journeyStatusId = 9 AND r.jobReciteId IS NULL
        AND COALESCE(sr.targetCompanyUniqueId, srb.targetCompanyUniqueId, cbr.companyUniqueId) IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM CompanyIncome ci
          JOIN JobRecite jr ON jr.companyIncomeUniqueId = ci.companyIncomeUniqueId
          WHERE ci.journeyUniqueId = j.journeyUniqueId AND jr.receiptStatus <> 'voided'
        )
      LIMIT 1`,
  );
  if (!journeys?.length) {
    console.log("⏩ SKIP: platform journey generate — no completed journey without a receipt");
  } else {
    const journeyUniqueId = journeys[0].journeyUniqueId;
    const platformReceiptNumber = `JR-PLATFORM-${Date.now()}`;
    let platformRes;
    try {
      platformRes = await axios.post(
        RECEIPTS_URL + "/generate",
        {
          jobSource: "PLATFORM_JOURNEY",
          journeyUniqueId,
          receiptNumber: platformReceiptNumber,
          customerTin: "shipper_dont_have_tin",
        },
        authConfig(superToken),
      );
    } catch (genErr) {
      if (genErr?.response?.status === 409) {
        console.log("⏩ SKIP: platform journey generate — income already linked to another receipt");
        return;
      }
      throw genErr;
    }
    const platformReceipt = platformRes.data?.data;
    assert(platformReceipt?.jobSource === "PLATFORM_JOURNEY", "Platform receipt jobSource is wrong");
    const dupRes = await axios.post(
      RECEIPTS_URL + "/generate",
      {
        jobSource: "PLATFORM_JOURNEY",
        journeyUniqueId,
        receiptNumber: platformReceiptNumber,
        customerTin: "shipper_dont_have_tin",
      },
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
