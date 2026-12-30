"use strict";

const { expectSuccess } = require("../Expect");
// Coverage-gap tests for company finance routes that the main suites never
// touched:
//   GET  /api/finance/company/:companyUniqueId/accountStatus
//   GET  /api/finance/company/:companyUniqueId/userSubscription/history
//   POST /api/finance/company/:companyUniqueId/userDeposit/initiateSantimPay
//   POST /api/finance/company/:companyUniqueId/userDeposit/reconcile
//   POST /api/finance/company/:companyUniqueId/userDeposit/initiateYagoutPay (disabled)
//   POST /api/finance/userDeposit/yagoutPay/webhook                     (disabled)
//
// The SantimPay rail is external. A refusal/outage is reported as SKIP, not a
// failure: what this suite proves locally is the request contract, the minimum
// guard and the disabled-rail guards.

const {
  axios,
  backendURL,
  authConfig,
  report,
  companyContext,
  errMsg,
  statusOf,
  pool,
} = require("./helpers");

const companyPath = (companyUniqueId) =>
  `/api/finance/company/${companyUniqueId}`;

const testAccountStatus = async () => {
  const { token, companyUniqueId } = await companyContext();
  const label = "GET /api/finance/company/:id/accountStatus";
  if (!token || !companyUniqueId) {
    return report.skip(label, "no company token/companyUniqueId");
  }
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL + companyPath(companyUniqueId) + "/accountStatus",
      authConfig(token),
    ),
    });
    const data = res?.data?.data || res?.data;
    if (
      data &&
      data.companyUniqueId === companyUniqueId &&
      typeof data.status === "string" &&
      typeof data.canOperate === "boolean"
    ) {
      report.pass(
        `${label} — status=${data.status} canOperate=${data.canOperate}`,
      );
    } else {
      report.fail(label, `unexpected payload: ${JSON.stringify(data).slice(0, 200)}`);
    }
  } catch (err) {
    report.fail(label, `${statusOf(err)} ${errMsg(err)}`);
  }
};

const testSubscriptionHistory = async () => {
  const { token, companyUniqueId } = await companyContext();
  const label = "GET /api/finance/company/:id/userSubscription/history";
  if (!token || !companyUniqueId) {
    return report.skip(label, "no company token/companyUniqueId");
  }
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL +
        companyPath(companyUniqueId) +
        "/userSubscription/history?page=1&limit=5",
      authConfig(token),
    ),
    });
    const body = res?.data || {};
    const rows = body?.data;
    if (res.status === 200 && Array.isArray(rows)) {
      report.pass(`${label} — ${rows.length} history row(s)`);
    } else {
      report.fail(label, `unexpected payload: ${JSON.stringify(body).slice(0, 200)}`);
    }
  } catch (err) {
    report.fail(label, `${statusOf(err)} ${errMsg(err)}`);
  }
};

const testSantimPayInitiate = async () => {
  const { token, companyUniqueId } = await companyContext();
  const label = "POST /api/finance/company/:id/userDeposit/initiateSantimPay";
  if (!token || !companyUniqueId) {
    return report.skip(label, "no company token/companyUniqueId");
  }

  // The schema itself enforces the gateway minimum, independent of the
  // gateway being reachable.
  try {
    await axios.post(
      backendURL + companyPath(companyUniqueId) + "/userDeposit/initiateSantimPay",
      { depositAmount: 1 },
      authConfig(token),
    );
    report.fail(`${label} — below minimum`, "expected 400, request succeeded");
  } catch (err) {
    if (statusOf(err) === 400) {
      report.guard(`${label} — below minimum`, 400);
    } else {
      report.fail(
        `${label} — below minimum`,
        `expected 400, got ${statusOf(err)} (${errMsg(err)})`,
      );
    }
  }

  let createdId = null;
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
      backendURL + companyPath(companyUniqueId) + "/userDeposit/initiateSantimPay",
      { depositAmount: 5 },
      authConfig(token),
    ),
    });
    const data = res?.data?.data || res?.data;
    createdId = data?.userDepositUniqueId || null;
    if (res.status === 200 && createdId && data?.paymentUrl) {
      report.pass(`${label} — checkout created (${createdId})`);
    } else {
      report.skip(label, "gateway returned no checkout URL");
    }
  } catch (err) {
    const status = statusOf(err);
    if ([400, 502, 503].includes(status)) {
      report.skip(label, `gateway unavailable (${status})`);
    } else {
      report.fail(label, `${status} ${errMsg(err)}`);
    }
  } finally {
    if (createdId) {
      try {
        await pool.query("DELETE FROM UserDeposit WHERE userDepositUniqueId = ?", [
          createdId,
        ]);
      } catch (cleanupError) {
        report.fail(`${label} — cleanup`, errMsg(cleanupError));
      }
    }
  }
};

const testReconcile = async () => {
  const { token, companyUniqueId } = await companyContext();
  const label = "POST /api/finance/company/:id/userDeposit/reconcile";
  if (!token || !companyUniqueId) {
    return report.skip(label, "no company token/companyUniqueId");
  }
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
      backendURL + companyPath(companyUniqueId) + "/userDeposit/reconcile",
      {},
      authConfig(token),
    ),
    });
    const body = res?.data || {};
    const result = body?.data;
    // The reconciler reports `{checked, updated, results[]}` (or a bare array
    // in older builds).
    const checked = Array.isArray(result) ? result.length : result?.checked;
    if (res.status === 200 && Number.isInteger(checked)) {
      report.pass(`${label} — ${checked} deposit(s) checked`);
    } else {
      report.fail(label, `unexpected payload: ${JSON.stringify(body).slice(0, 200)}`);
    }
  } catch (err) {
    report.fail(label, `${statusOf(err)} ${errMsg(err)}`);
  }
};

const testDisabledYagoutPay = async () => {
  const { token, companyUniqueId } = await companyContext();
  const labelInit = "POST .../initiateYagoutPay is hidden while disabled";
  const labelHook = "POST /api/finance/userDeposit/yagoutPay/webhook is hidden while disabled";

  if (!token || !companyUniqueId) {
    report.skip(labelInit, "no company token/companyUniqueId");
  } else {
    try {
      await axios.post(
        backendURL +
          companyPath(companyUniqueId) +
          "/userDeposit/initiateYagoutPay",
        { depositAmount: 1 },
        authConfig(token),
      );
      report.fail(labelInit, "expected 404, request succeeded");
    } catch (err) {
      if (statusOf(err) === 404) {
        report.guard(labelInit, 404);
      } else {
        report.fail(labelInit, `expected 404, got ${statusOf(err)} (${errMsg(err)})`);
      }
    }
  }

  try {
    await axios.post(
      backendURL + "/api/finance/userDeposit/yagoutPay/webhook",
      { requestId: "e2e-disabled", status: "COMPLETED" },
    );
    report.fail(labelHook, "expected 404, request succeeded");
  } catch (err) {
    if (statusOf(err) === 404) {
      report.guard(labelHook, 404);
    } else {
      report.fail(labelHook, `expected 404, got ${statusOf(err)} (${errMsg(err)})`);
    }
  }
};

const runFinanceCoverageTests = async () => {
  console.log("\n── Coverage gap: company finance ──");
  await testAccountStatus();
  await testSubscriptionHistory();
  await testSantimPayInitiate();
  await testReconcile();
  await testDisabledYagoutPay();
};

module.exports = { runFinanceCoverageTests };
