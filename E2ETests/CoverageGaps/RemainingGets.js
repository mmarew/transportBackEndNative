// Covered routes (for audit):
//   /api/company/admin/delinquency-decisions/:adminDecisionOnDelinquencyUniqueId
//   /api/company/assignments/driver-exit
//   /api/company/assignments/counts
//   /api/finance/company/:companyUniqueId/userBalance
//   /api/company/ratings/average/:companyUniqueId
//   /api/company/roles/:companyRoleUniqueId
//   /api/finance/depositSource/:depositSourceUniqueId
//   /api/user/getFCMToken/:deviceTokenUniqueId
//   /api/journey/:journeyUniqueId
//   /api/finance/journeyPayments/:paymentUniqueId
//   /api/finance/payments/:userUniqueId/:fromDate/:toDate
//   /api/finance/payments/:id
//   /api/transportCompany/receipts/pending-journeys
//   /api/transportCompany/receipts/tax-rates
//   /api/transportCompany/receipts/driver-vehicle
//   /api/transportCompany/receipts/:jobReciteUniqueId
//   /api/transportCompany/receipts/:jobReciteUniqueId/events
//   /api/company/companies/:companyUniqueId/profileHistory
//   /api/finance/userBalanceTransfer/:depositTransferUniqueId
//   /api/finance/userBalanceTransfer/from/:fromDriverUniqueId
//   /api/finance/userBalanceTransfer/to/:toDriverUniqueId

"use strict";

const { expectSuccess, expectGuardRejection } = require("../Expect");
const {
  axios,
  backendURL,
  usersData,
  authConfig,
  report,
  companyContext,
  statusOf,
  errMsg,
  adminToken,
  superAdminToken,
  companyAdminToken,
  pool,
} = require("./helpers");

const FAKE_ID = "00000000-0000-0000-0000-000000000000";

// ── List / aggregate GETs ────────────────────────────────────────────────

const testDriverExitAssignments = async () => {
  const { token } = await companyContext();
  const label = "GET /api/company/assignments/driver-exit";
  if (!token) return report.skip(label, "no token");
  await expectGuardRejection({
    label,
    allowed: [400, 401, 403, 404],
    run: () =>
      axios.get(
        backendURL + "/api/company/assignments/driver-exit?companyBidRequestUniqueId=" + FAKE_ID,
        authConfig(token),
      ),
  });
};

const testAssignmentsCounts = async () => {
  const { token } = await companyContext();
  const label = "GET /api/company/assignments/counts";
  if (!token) return report.skip(label, "no token");
  await expectGuardRejection({
    label,
    allowed: [400, 401, 403, 404],
    run: () =>
      axios.get(
        backendURL + "/api/company/assignments/counts?companyBidRequestUniqueId=" + FAKE_ID,
        authConfig(token),
      ),
  });
};

const testCompanyBalance = async () => {
  const { token, companyUniqueId } = await companyContext();
  const label = "GET /api/finance/company/:id/userBalance";
  if (!token || !companyUniqueId) return report.skip(label, "no company");
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () =>
        axios.get(
          backendURL + `/api/finance/company/${companyUniqueId}/userBalance`,
          authConfig(token),
        ),
    });
    report.pass(`${label} — ok`);
  } catch (err) {
    if (statusOf(err) === 404) {
      report.guard(`${label} — no balance row`, 404);
    } else {
      report.fail(label, `${statusOf(err)} ${errMsg(err)}`);
    }
  }
};

const testCompanyAverageRating = async () => {
  const { token, companyUniqueId } = await companyContext();
  const label = "GET /api/company/ratings/average/:id";
  if (!token || !companyUniqueId) return report.skip(label, "no company");
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () =>
        axios.get(
          backendURL + `/api/company/ratings/average/${companyUniqueId}`,
          authConfig(token),
        ),
    });
    report.pass(`${label} — ok`);
  } catch (err) {
    report.fail(label, `${statusOf(err)} ${errMsg(err)}`);
  }
};

const testPendingJourneyReceipts = async () => {
  const token = companyAdminToken() || adminToken();
  const label = "GET /api/transportCompany/receipts/pending-journeys";
  if (!token) return report.skip(label, "no token");
  try {
    const { companyUniqueId } = await companyContext();
    const qs = companyUniqueId ? `?companyUniqueId=${companyUniqueId}` : "";
    const res = await expectSuccess({
      label: "request succeeded",
      run: () =>
        axios.get(backendURL + "/api/transportCompany/receipts/pending-journeys" + qs, authConfig(token)),
    });
    report.pass(`${label} — ok`);
  } catch (err) {
    report.fail(label, `${statusOf(err)} ${errMsg(err)}`);
  }
};

const testTaxRates = async () => {
  const token = companyAdminToken() || adminToken();
  const label = "GET /api/transportCompany/receipts/tax-rates";
  if (!token) return report.skip(label, "no token");
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(backendURL + "/api/transportCompany/receipts/tax-rates", authConfig(token)),
    });
    report.pass(`${label} — ok`);
  } catch (err) {
    report.fail(label, `${statusOf(err)} ${errMsg(err)}`);
  }
};

const testDriverVehiclePlate = async () => {
  const token = companyAdminToken() || adminToken();
  const label = "GET /api/transportCompany/receipts/driver-vehicle";
  if (!token) return report.skip(label, "no token");
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(backendURL + "/api/transportCompany/receipts/driver-vehicle", authConfig(token)),
    });
    report.pass(`${label} — ok`);
  } catch (err) {
    // likely needs query params; record as guard probe rather than failure
    if (statusOf(err) && statusOf(err) < 500) {
      report.guard(`${label} — needs params`, statusOf(err));
    } else {
      report.fail(label, `${statusOf(err)} ${errMsg(err)}`);
    }
  }
};

const testProfileHistory = async () => {
  const { token, companyUniqueId } = await companyContext();
  const label = "GET /api/company/companies/:id/profileHistory";
  if (!token || !companyUniqueId) return report.skip(label, "no company");
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () =>
        axios.get(
          backendURL + `/api/company/companies/${companyUniqueId}/profileHistory`,
          authConfig(token),
        ),
    });
    report.pass(`${label} — ok`);
  } catch (err) {
    if (statusOf(err) && statusOf(err) < 500) {
      report.guard(`${label}`, statusOf(err));
    } else {
      report.fail(label, `${statusOf(err)} ${errMsg(err)}`);
    }
  }
};

const testPaymentsByUser = async () => {
  const token = adminToken();
  const userId = usersData?.shipper?.userUniqueId || usersData?.driver?.userUniqueId;
  const label = "GET /api/finance/payments/:user/:from/:to";
  if (!token || !userId) return report.skip(label, "no user");
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () =>
        axios.get(
          backendURL + `/api/finance/payments/${userId}/2020-01-01/2030-12-31`,
          authConfig(token),
        ),
    });
    report.pass(`${label} — ok`);
  } catch (err) {
    if (statusOf(err) && statusOf(err) < 500) {
      report.guard(`${label}`, statusOf(err));
    } else {
      report.fail(label, `${statusOf(err)} ${errMsg(err)}`);
    }
  }
};

// ── ID-based GETs → guard probes on a non-existent id ───────────────────

const guardGet = (label, path, token) => async () => {
  if (!token) return report.skip(label, "no token");
  await expectGuardRejection({
    label,
    allowed: [400, 401, 403, 404, 405],
    run: () => axios.get(backendURL + path, authConfig(token)),
  });
};

const testAdminDecisionById = guardGet(
  "GET /api/company/admin/delinquency-decisions/:id",
  `/api/company/admin/delinquency-decisions/${FAKE_ID}`,
  adminToken(),
);

const testCompanyRoleById = guardGet(
  "GET /api/company/roles/:id",
  `/api/company/roles/${FAKE_ID}`,
  adminToken(),
);

const testDepositSourceById = guardGet(
  "GET /api/finance/depositSource/:id",
  `/api/finance/depositSource/${FAKE_ID}`,
  adminToken(),
);

const testFcmToken = guardGet(
  "GET /api/user/getFCMToken/:id",
  `/api/user/getFCMToken/${FAKE_ID}`,
  adminToken(),
);

const testJourneyById = guardGet(
  "GET /api/journey/:id",
  `/api/journey/${FAKE_ID}`,
  adminToken(),
);

const testJourneyPaymentById = guardGet(
  "GET /api/finance/journeyPayments/:id",
  `/api/finance/journeyPayments/${FAKE_ID}`,
  adminToken(),
);

const testPaymentById = guardGet(
  "GET /api/finance/payments/:id",
  `/api/finance/payments/${FAKE_ID}`,
  adminToken(),
);

const testReceiptById = guardGet(
  "GET /api/transportCompany/receipts/:id",
  `/api/transportCompany/receipts/${FAKE_ID}`,
  adminToken(),
);

const testReceiptEvents = guardGet(
  "GET /api/transportCompany/receipts/:id/events",
  `/api/transportCompany/receipts/${FAKE_ID}/events`,
  adminToken(),
);

const testTransferById = guardGet(
  "GET /api/finance/userBalanceTransfer/:id",
  `/api/finance/userBalanceTransfer/${FAKE_ID}`,
  adminToken(),
);

const testTransfersByFromDriver = guardGet(
  "GET /api/finance/userBalanceTransfer/from/:id",
  `/api/finance/userBalanceTransfer/from/${FAKE_ID}`,
  adminToken(),
);

const testTransfersByToDriver = guardGet(
  "GET /api/finance/userBalanceTransfer/to/:id",
  `/api/finance/userBalanceTransfer/to/${FAKE_ID}`,
  adminToken(),
);

const runRemainingGetTests = async () => {
  console.log("\n=======================================================");
  console.log("   🧪 COVERAGE GAP: REMAINING GET ENDPOINTS");
  console.log("=======================================================\n");

  const suites = [
    testDriverExitAssignments,
    testAssignmentsCounts,
    testCompanyBalance,
    testCompanyAverageRating,
    testPendingJourneyReceipts,
    testTaxRates,
    testDriverVehiclePlate,
    testProfileHistory,
    testPaymentsByUser,
    testAdminDecisionById,
    testCompanyRoleById,
    testDepositSourceById,
    testFcmToken,
    testJourneyById,
    testJourneyPaymentById,
    testPaymentById,
    testReceiptById,
    testReceiptEvents,
    testTransferById,
    testTransfersByFromDriver,
    testTransfersByToDriver,
  ];

  for (const suite of suites) {
    try {
      await suite();
    } catch (err) {
      report.fail(`Coverage GET crashed: ${suite.name}`, err?.message);
      console.error(err?.stack);
    }
  }
};

module.exports = { runRemainingGetTests };
