"use strict";

const axios = require("axios");
const jwt = require("jsonwebtoken");
const { v4: uuidv4 } = require("uuid");
const { pool } = require("../../Middleware/Database.config");
const { backendURL, usersData } = require("../constants");
const { authConfig } = require("../Utils");
const { assert } = require("../Assert");
const { expectSuccess } = require("../Expect");
const { report } = require("../Reporter");

const errMsg = (err) => {
  const data = err?.response?.data;
  const e = data?.error;
  if (typeof e === "object") return JSON.stringify(e).slice(0, 300);
  if (typeof e === "string") return e;
  if (data?.message) {
    return typeof data.message === "string"
      ? data.message
      : JSON.stringify(data.message).slice(0, 200);
  }
  return err?.message || "unknown error";
};

const statusOf = (err) => err?.response?.status;

// ServerResponder wraps the service result, so the balance record can sit at
// either `body.data` or `body.data[0]`. Accept both shapes defensively.
const readNetBalance = (res) => {
  const body = res?.data;
  const payload = body?.data;
  const record = Array.isArray(payload) ? payload[0] : payload;
  return Number(record?.netBalance);
};

const companyContext = () => {
  const token = usersData?.companyAdmin?.token;
  const companyUniqueId =
    usersData?.companyAdmin?.companies?.[0]?.companyUniqueId;
  return { token, companyUniqueId };
};

// Admin account data is not fetched by the E2E flow, so resolve the actor id
// from the database by the known test phone number.
const getAdminUserId = async () => {
  const phoneNumber = usersData?.admin?.phoneNumber;
  if (!phoneNumber) return null;
  const [[row]] = await pool.query(
    "SELECT userUniqueId FROM Users WHERE phoneNumber = ? LIMIT 1",
    [phoneNumber],
  );
  return row?.userUniqueId || null;
};

const ensureDepositSource = async () => {
  const [[existing]] = await pool.query(
    `SELECT depositSourceUniqueId FROM DepositSource
     WHERE sourceKey <> 'santimpay'
     ORDER BY depositSourceId ASC LIMIT 1`,
  );
  if (existing?.depositSourceUniqueId) return existing.depositSourceUniqueId;

  const adminId = await getAdminUserId();
  if (!adminId) return null;
  const depositSourceUniqueId = uuidv4();
  await pool.query(
    `INSERT INTO DepositSource
       (depositSourceUniqueId, sourceKey, sourceLabel, depositSourceCreatedBy)
     VALUES (?, 'manual_bank_transfer', 'Manual Bank Transfer', ?)`,
    [depositSourceUniqueId, adminId],
  );
  return depositSourceUniqueId;
};

const ensureInstitutionAccount = async () => {
  const [[existing]] = await pool.query(
    `SELECT accountUniqueId FROM FinancialInstitutionAccounts
     WHERE isActive = TRUE AND financialInstitutionAccountDeletedAt IS NULL
     ORDER BY accountId ASC LIMIT 1`,
  );
  if (existing?.accountUniqueId) return existing.accountUniqueId;

  const adminId = await getAdminUserId();
  if (!adminId) return null;
  const accountUniqueId = uuidv4();
  await pool.query(
    `INSERT INTO FinancialInstitutionAccounts
       (accountUniqueId, institutionName, accountHolderName, accountNumber,
        accountType, isActive, financialInstitutionAccountsCreatedBy)
     VALUES (?, 'E2E Bank', 'E2E Holder', ?, 'bank', TRUE, ?)`,
    [accountUniqueId, `E2E-${Date.now()}`, adminId],
  );
  return accountUniqueId;
};

const companyDepositUrl = (companyUniqueId) =>
  `/api/finance/company/${companyUniqueId}/userDeposit`;

// ── Access control ────────────────────────────────────────────────────────────
const testCompanyFinanceAccessControl = async () => {
  const { companyUniqueId } = companyContext();
  const driverToken = usersData?.driver?.token;
  const adminToken = usersData?.admin?.token;

  if (!companyUniqueId) {
    return report.skip(
      "Company finance authz",
      "no company created by runCompanyFlow",
    );
  }

  if (driverToken) {
    try {
      await axios.get(
        backendURL + companyDepositUrl(companyUniqueId),
        authConfig(driverToken),
      );
      report.fail(
        "GET company deposits as non-member driver",
        "expected 403, request succeeded",
      );
    } catch (err) {
      if (statusOf(err) === 403) {
        report.guard(
          "GET company deposits as non-member driver",
          statusOf(err),
        );
      } else {
        report.fail(
          "GET company deposits as non-member driver",
          `expected 403, got ${statusOf(err)} (${errMsg(err)})`,
        );
      }
    }
  } else {
    report.skip(
      "GET company deposits as non-member driver",
      "no driver token",
    );
  }

  // The driver deposit endpoint must not become a side door into company
  // payment history. Non-admins are pinned to their own DRIVER deposits, so
  // asking for a COMPANY owner yields no company rows.
  if (driverToken) {
    try {
      const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(backendURL + "/api/finance/userDeposit", {
        ...authConfig(driverToken),
        params: { ownerType: "COMPANY", userUniqueId: companyUniqueId },
      }),
    });
      const rows = res.data?.data || [];
      const leaked = rows.some(
        (row) =>
          row.ownerType === "COMPANY" || row.userUniqueId === companyUniqueId,
      );
      if (!leaked) {
        report.pass(
          "GET /api/finance/userDeposit — driver cannot read company deposits",
        );
      } else {
        report.fail(
          "GET /api/finance/userDeposit — driver cannot read company deposits",
          `returned ${rows.length} company-scoped row(s)`,
        );
      }
    } catch (err) {
      report.fail(
        "GET /api/finance/userDeposit — driver cannot read company deposits",
        errMsg(err),
      );
    }
  } else {
    report.skip(
      "GET /api/finance/userDeposit — driver cannot read company deposits",
      "no driver token",
    );
  }

  if (adminToken) {
    try {
      await axios.get(
        backendURL + companyDepositUrl(uuidv4()),
        authConfig(adminToken),
      );
      report.fail(
        "GET unknown company deposits as admin",
        "expected 404, request succeeded",
      );
    } catch (err) {
      if (statusOf(err) === 404) {
        report.guard(
          "GET unknown company deposits as admin",
          statusOf(err),
        );
      } else {
        report.fail(
          "GET unknown company deposits as admin",
          `expected 404, got ${statusOf(err)} (${errMsg(err)})`,
        );
      }
    }
  } else {
    report.skip(
      "GET unknown company deposits as admin",
      "no admin token",
    );
  }
};

// ── Manual deposit + admin approval + balance ─────────────────────────────────
const testCompanyDepositLifecycle = async () => {
  const { token, companyUniqueId } = companyContext();
  const adminToken = usersData?.admin?.token;
  const label = "Company deposit lifecycle";

  if (!token || !companyUniqueId) {
    return report.skip(label, "no company token/companyUniqueId");
  }
  if (!adminToken) {
    return report.skip(label, "no admin token to approve the deposit");
  }

  const accountUniqueId = await ensureInstitutionAccount();
  if (!accountUniqueId) {
    return report.skip(label, "no FinancialInstitutionAccounts row available");
  }
  const depositSourceUniqueId = await ensureDepositSource();
  if (!depositSourceUniqueId) {
    return report.skip(label, "no DepositSource row available");
  }

  const depositAmount = 500;
  const externalTransactionId = `E2E-CO-${Date.now()}-${uuidv4().slice(0, 8)}`;
  const depositURL = `https://receipts.example.com/${uuidv4()}`;
  let userDepositUniqueId = null;

  try {
    const created = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
      backendURL + companyDepositUrl(companyUniqueId),
      {
        depositAmount,
        depositSourceUniqueId,
        accountUniqueId,
        depositURL,
        externalTransactionId,
      },
      authConfig(token),
    ),
    });
    const data = created?.data?.data;
    userDepositUniqueId = data?.userDepositUniqueId;

    if (!userDepositUniqueId) {
      report.fail(`${label} — create`, "response missing deposit id");
      return;
    }
    if (data?.ownerType !== "COMPANY" || data?.userUniqueId !== companyUniqueId) {
      report.fail(
        `${label} — create`,
        `wrong owner: ownerType=${data?.ownerType} userUniqueId=${data?.userUniqueId}`,
      );
      return;
    }
    report.pass(
      `${label} — manual deposit created with COMPANY owner (${userDepositUniqueId})`,
    );

    // A gateway/bank reference may settle at most one deposit.
    try {
      await axios.post(
        backendURL + companyDepositUrl(companyUniqueId),
        {
          depositAmount,
          depositSourceUniqueId,
          accountUniqueId,
          depositURL: `https://receipts.example.com/${uuidv4()}`,
          externalTransactionId,
        },
        authConfig(token),
      );
      report.fail(
        `${label} — duplicate externalTransactionId`,
        "expected 409, request succeeded",
      );
    } catch (err) {
      if (statusOf(err) === 409) {
        report.guard(
          `${label} — duplicate externalTransactionId`,
          statusOf(err),
        );
      } else {
        report.fail(
          `${label} — duplicate externalTransactionId`,
          `expected 409, got ${statusOf(err)} (${errMsg(err)})`,
        );
      }
    }

    const list = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL + companyDepositUrl(companyUniqueId),
      authConfig(token),
    ),
    });
    const rows = list?.data?.data || [];
    if (Array.isArray(rows) && rows.some((r) => r.userDepositUniqueId === userDepositUniqueId)) {
      report.pass(`${label} — company can list its own deposit`);
    } else {
      report.fail(`${label} — company can list its own deposit`, "not found in list");
    }

    await axios.put(
      backendURL + `/api/finance/userDeposit/${userDepositUniqueId}`,
      { depositStatus: "approved", acceptRejectReason: "E2E approval" },
      authConfig(adminToken),
    );
    report.pass(`${label} — admin approved the company deposit`);

    const balance = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL + `/api/finance/company/${companyUniqueId}/userBalance`,
      authConfig(token),
    ),
    });
    const netBalance = readNetBalance(balance);
    if (Number.isFinite(netBalance) && netBalance >= depositAmount) {
      report.pass(
        `${label} — balance credited (${netBalance} ETB)`,
      );
    } else {
      report.fail(
        `${label} — balance credited`,
        `expected >= ${depositAmount}, got ${netBalance}`,
      );
    }
  } catch (err) {
    report.fail(label, errMsg(err));
  } finally {
    // Keep the deposit until the subscription test has a funded wallet.
    if (userDepositUniqueId) {
      usersData.companyAdmin.__e2eDeposit = {
        userDepositUniqueId,
        amount: depositAmount,
        accountUniqueId,
      };
    }
  }
};

// ── One active company subscription, auto-deducted from the wallet ────────────
const testCompanySubscriptionLifecycle = async () => {
  const { token, companyUniqueId } = companyContext();
  const adminId = await getAdminUserId();
  const label = "Company subscription lifecycle";

  if (!token || !companyUniqueId) {
    return report.skip(label, "no company token/companyUniqueId");
  }
  if (!adminId) {
    return report.skip(label, "no admin id for plan fixtures");
  }

  const planUniqueId = uuidv4();
  const pricingUniqueId = uuidv4();
  const driverPlanUniqueId = uuidv4();
  const driverPricingUniqueId = uuidv4();
  let subscriptionId = null;

  try {
    await pool.query(
      `INSERT INTO SubscriptionPlan
         (subscriptionPlanUniqueId, planName, description, isFree, audience,
          durationInDays, subscriptionPlanCreatedBy)
       VALUES (?, ?, 'E2E company plan', FALSE, 'COMPANY', 30, ?)`,
      [planUniqueId, `E2E Company ${Date.now()}`, adminId],
    );
    await pool.query(
      `INSERT INTO SubscriptionPlanPricing
         (subscriptionPlanPricingUniqueId, subscriptionPlanUniqueId, price,
          effectiveFrom, effectiveTo, subscriptionPlanPricingCreatedBy)
       VALUES (?, ?, 100, CURDATE(), NULL, ?)`,
      [pricingUniqueId, planUniqueId, adminId],
    );

    const created = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
      backendURL + `/api/finance/company/${companyUniqueId}/userSubscription`,
      { subscriptionPlanPricingUniqueId: pricingUniqueId },
      authConfig(token),
    ),
    });
    subscriptionId =
      created?.data?.data?.userSubscriptionUniqueId ||
      created?.data?.data?.[0]?.userSubscriptionUniqueId ||
      null;
    if (subscriptionId) {
      report.pass(`${label} — company subscription created (${subscriptionId})`);
    } else {
      report.fail(`${label} — create`, "response missing subscription id");
    }

    const list = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL + `/api/finance/company/${companyUniqueId}/userSubscription?isActive=true`,
      authConfig(token),
    ),
    });
    const rows = list?.data?.data || [];
    if (Array.isArray(rows) && rows.length === 1) {
      report.pass(`${label} — one active company subscription`);
    } else {
      report.fail(
        `${label} — one active company subscription`,
        `expected 1 active row, got ${rows?.length}`,
      );
    }

    // Second purchase must be rejected while the first is active.
    try {
      await axios.post(
        backendURL + `/api/finance/company/${companyUniqueId}/userSubscription`,
        { subscriptionPlanPricingUniqueId: pricingUniqueId },
        authConfig(token),
      );
      report.fail(
        `${label} — second active subscription`,
        "expected 409, request succeeded",
      );
    } catch (err) {
      if (statusOf(err) === 409) {
        report.guard(`${label} — second active subscription`, statusOf(err));
      } else {
        report.fail(
          `${label} — second active subscription`,
          `expected 409, got ${statusOf(err)} (${errMsg(err)})`,
        );
      }
    }

    // A driver-only plan is not purchasable by a company.
    await pool.query(
      `INSERT INTO SubscriptionPlan
         (subscriptionPlanUniqueId, planName, description, isFree, audience,
          durationInDays, subscriptionPlanCreatedBy)
       VALUES (?, ?, 'E2E driver-only plan', FALSE, 'DRIVER', 30, ?)`,
      [driverPlanUniqueId, `E2E Driver Only ${Date.now()}`, adminId],
    );
    await pool.query(
      `INSERT INTO SubscriptionPlanPricing
         (subscriptionPlanPricingUniqueId, subscriptionPlanUniqueId, price,
          effectiveFrom, effectiveTo, subscriptionPlanPricingCreatedBy)
       VALUES (?, ?, 100, CURDATE(), NULL, ?)`,
      [driverPricingUniqueId, driverPlanUniqueId, adminId],
    );
    try {
      await axios.post(
        backendURL + `/api/finance/company/${companyUniqueId}/userSubscription`,
        { subscriptionPlanPricingUniqueId: driverPricingUniqueId },
        authConfig(token),
      );
      report.fail(
        `${label} — driver-only plan rejected`,
        "expected 400, request succeeded",
      );
    } catch (err) {
      if (statusOf(err) === 400) {
        report.guard(`${label} — driver-only plan rejected`, statusOf(err));
      } else {
        report.fail(
          `${label} — driver-only plan rejected`,
          `expected 400, got ${statusOf(err)} (${errMsg(err)})`,
        );
      }
    }

    const balance = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL + `/api/finance/company/${companyUniqueId}/userBalance`,
      authConfig(token),
    ),
    });
    const netBalance = readNetBalance(balance);
    if (Number.isFinite(netBalance) && netBalance <= 400) {
      report.pass(`${label} — plan price auto-deducted (${netBalance} ETB left)`);
    } else {
      report.fail(
        `${label} — plan price auto-deducted`,
        `expected balance <= 400, got ${netBalance}`,
      );
    }
  } catch (err) {
    report.fail(label, errMsg(err));
  } finally {
    const deposit = usersData.companyAdmin?.__e2eDeposit;
    try {
      if (subscriptionId) {
        await pool.query(
          `DELETE FROM UserBalance
           WHERE ownerType = 'COMPANY' AND userUniqueId = ?
             AND transactionType = 'Subscription' AND transactionUniqueId = ?`,
          [companyUniqueId, subscriptionId],
        );
        await pool.query(
          `DELETE FROM UserSubscription WHERE userSubscriptionUniqueId = ?`,
          [subscriptionId],
        );
      }
      if (deposit?.userDepositUniqueId) {
        await pool.query(
          `DELETE FROM UserBalance
           WHERE ownerType = 'COMPANY' AND userUniqueId = ?
             AND transactionType = 'Deposit' AND transactionUniqueId = ?`,
          [companyUniqueId, deposit.userDepositUniqueId],
        );
        await pool.query(
          `DELETE FROM UserDeposit WHERE userDepositUniqueId = ?`,
          [deposit.userDepositUniqueId],
        );
      }
      await pool.query(
        `DELETE FROM SubscriptionPlanPricing
         WHERE subscriptionPlanPricingUniqueId IN (?, ?)`,
        [pricingUniqueId, driverPricingUniqueId],
      );
      await pool.query(
        `DELETE FROM SubscriptionPlan
         WHERE subscriptionPlanUniqueId IN (?, ?)`,
        [planUniqueId, driverPlanUniqueId],
      );
      if (usersData.companyAdmin) {
        delete usersData.companyAdmin.__e2eDeposit;
      }
    } catch (cleanupError) {
      report.fail(`${label} — fixture cleanup`, errMsg(cleanupError));
    }
  }
};

// ── Operation gate: only an active subscription unlocks bidding ───────────────
// A funded wallet is NOT enough. This test works in both modes:
//   FREE_GIFTS_ENABLED=true  → the approval trial is active, so bidding passes
//                              the gate; expiring the trial must then block it.
//   FREE_GIFTS_ENABLED=false → there is no trial, so bidding is already blocked.
const testCompanyOperationGate = async () => {
  const { token, companyUniqueId } = companyContext();
  const label = "Company operation gate (subscription)";
  if (!token || !companyUniqueId) {
    return report.skip(label, "no company token/companyUniqueId");
  }

  const bidPayload = {
    shipperRequestBatchUniqueId: uuidv4(),
    companyUniqueId,
    proposedCostPerVehicle: 100,
  };

  // Snapshot every live subscription so the test can restore it afterwards.
  const [liveSubscriptions] = await pool.query(
    `SELECT userSubscriptionUniqueId, startDate, endDate
       FROM UserSubscription
      WHERE ownerType = 'COMPANY' AND userUniqueId = ?
        AND userSubscriptionDeletedAt IS NULL`,
    [companyUniqueId],
  );
  const [[activeSubscription]] = await pool.query(
    `SELECT userSubscriptionUniqueId
       FROM UserSubscription
      WHERE ownerType = 'COMPANY' AND userUniqueId = ?
        AND userSubscriptionDeletedAt IS NULL
        AND CURDATE() BETWEEN DATE(startDate) AND DATE(endDate)
      LIMIT 1`,
    [companyUniqueId],
  );

  const submitBid = () =>
    axios.post(backendURL + "/api/company/bids", bidPayload, authConfig(token));

  try {
    if (!activeSubscription) {
      // No trial (free gifts disabled): the gate must reject the bid outright.
      try {
        await submitBid();
        report.fail(
          `${label} — no active subscription blocks bidding`,
          "expected 403, request succeeded",
        );
      } catch (err) {
        if (statusOf(err) === 403) {
          report.guard(
            `${label} — no active subscription blocks bidding`,
            statusOf(err),
          );
        } else {
          report.fail(
            `${label} — no active subscription blocks bidding`,
            `expected 403, got ${statusOf(err)} (${errMsg(err)})`,
          );
        }
      }
      return;
    }

    // Active trial/plan: the gate lets the request through. The fake batch id
    // then 404s downstream — what matters is that it is not a 403.
    try {
      await submitBid();
      report.pass(`${label} — active subscription allows bidding`);
    } catch (err) {
      if (statusOf(err) === 403) {
        report.fail(
          `${label} — active subscription allows bidding`,
          `403 ${errMsg(err)}`,
        );
      } else {
        report.pass(
          `${label} — active subscription allows bidding (downstream ${statusOf(err)})`,
        );
      }
    }

    // Expire every live subscription: the same request must now be blocked.
    await pool.query(
      `UPDATE UserSubscription
          SET startDate = DATE_SUB(NOW(), INTERVAL 60 DAY),
              endDate   = DATE_SUB(NOW(), INTERVAL 30 DAY)
        WHERE ownerType = 'COMPANY' AND userUniqueId = ?
          AND userSubscriptionDeletedAt IS NULL`,
      [companyUniqueId],
    );

    try {
      await submitBid();
      report.fail(
        `${label} — expired subscription blocks bidding`,
        "expected 403, request succeeded",
      );
    } catch (err) {
      if (statusOf(err) === 403) {
        report.guard(
          `${label} — expired subscription blocks bidding`,
          statusOf(err),
        );
      } else {
        report.fail(
          `${label} — expired subscription blocks bidding`,
          `expected 403, got ${statusOf(err)} (${errMsg(err)})`,
        );
      }
    }
  } finally {
    for (const subscription of liveSubscriptions) {
      try {
        await pool.query(
          `UPDATE UserSubscription
              SET startDate = ?, endDate = ?
            WHERE userSubscriptionUniqueId = ?`,
          [
            subscription.startDate,
            subscription.endDate,
            subscription.userSubscriptionUniqueId,
          ],
        );
      } catch {
        /* restore is best-effort */
      }
    }
    // The blocked attempt persisted an inactive status; re-sync now that the
    // subscription dates are back so later phases see the company as active.
    try {
      const { syncCompanyStatus } = require("../../Services/CompanyStatus.service");
      const actor = await getAdminUserId();
      if (actor) await syncCompanyStatus(companyUniqueId, actor);
    } catch {
      /* status re-sync is best-effort */
    }
  }
};

const santimPayConfigured = [
  process.env.SANTIMPAY_MERCHANT_ID,
  process.env.SANTIMPAY_PRIVATE_KEY,
  process.env.SANTIMPAY_BASE_URL,
].every(Boolean);

// SantimPay signs every field of the callback body with its key.
const signSantimPayWebhookPayload = (body) =>
  jwt.sign(
    JSON.stringify(body),
    String(process.env.SANTIMPAY_PRIVATE_KEY || "")
      .replace(/[`"]/g, "")
      .trim(),
    { algorithm: "ES256" },
  );

// ── SantimPay deposit settlement for a company ────────────────────────────────
// The driver webhook test runs before the company flow, so the company-side
// settlement is exercised here, where a company and its wallet exist.
const testCompanySantimPayWebhook = async () => {
  const label = "SantimPay webhook — company deposit credits the COMPANY wallet";
  const { companyUniqueId } = companyContext();
  if (!companyUniqueId) {
    return report.skip(label, "no company created by runCompanyFlow");
  }
  if (!santimPayConfigured) {
    return report.skip(
      label,
      "SantimPay gateway not configured (SANTIMPAY_MERCHANT_ID/PRIVATE_KEY/BASE_URL missing)",
    );
  }

  let companyAdminId =
    usersData?.companyAdmin?.accountData?.userData?.userUniqueId;
  if (!companyAdminId && usersData?.companyAdmin?.phoneNumber) {
    const [[row]] = await pool.query(
      "SELECT userUniqueId FROM Users WHERE phoneNumber = ? LIMIT 1",
      [usersData.companyAdmin.phoneNumber],
    );
    companyAdminId = row?.userUniqueId;
  }
  if (!companyAdminId) {
    return report.skip(label, "no company admin user");
  }

  let depositSourceUniqueId = null;
  const [sourceRows] = await pool.query(
    `SELECT depositSourceUniqueId FROM DepositSource WHERE sourceKey = 'santimpay' LIMIT 1`,
  );
  depositSourceUniqueId = sourceRows[0]?.depositSourceUniqueId;
  if (!depositSourceUniqueId) {
    depositSourceUniqueId = uuidv4();
    await pool.query(
      `INSERT INTO DepositSource
         (depositSourceUniqueId, sourceKey, sourceLabel, depositSourceCreatedBy)
       VALUES (?, 'santimpay', 'SantimPay Automatic Payment', ?)`,
      [depositSourceUniqueId, companyAdminId],
    );
  }

  const userDepositUniqueId = uuidv4();
  const depositAmount = 12.75;
  try {
    await pool.query(
      `INSERT INTO UserDeposit
         (userDepositUniqueId, userUniqueId, ownerType, depositAmount,
          depositSourceUniqueId, depositURL, depositStatus, depositTime,
          userDepositCreatedBy)
       VALUES (?, ?, 'COMPANY', ?, ?, ?, 'PENDING', NOW(), ?)`,
      [
        userDepositUniqueId,
        companyUniqueId,
        depositAmount,
        depositSourceUniqueId,
        `https://checkout.e2e.local/${userDepositUniqueId}`,
        companyAdminId,
      ],
    );

    const [[before]] = await pool.query(
      `SELECT netBalance FROM UserBalance
       WHERE ownerType = 'COMPANY' AND userUniqueId = ?
       ORDER BY userBalanceId DESC LIMIT 1`,
      [companyUniqueId],
    );
    const balanceBefore = Number(before?.netBalance || 0);
    const txnId = `E2E-CO-TXN-${uuidv4()}`;
    const body = {
      txnId,
      thirdPartyId: userDepositUniqueId,
      Status: "COMPLETED",
      amount: depositAmount,
      paymentVia: "telebirr",
      message: "e2e company success",
    };
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
      backendURL + "/api/finance/userDeposit/santimPay/webhook",
      body,
      { headers: { "Signed-Token": signSantimPayWebhookPayload(body) } },
    ),
    });

    const [[depositRow]] = await pool.query(
      `SELECT depositStatus, externalTransactionId,
              (SELECT netBalance FROM UserBalance
                WHERE ownerType = 'COMPANY' AND userUniqueId = ?
                ORDER BY userBalanceId DESC LIMIT 1) AS netBalance
         FROM UserDeposit WHERE userDepositUniqueId = ?`,
      [companyUniqueId, userDepositUniqueId],
    );
    const balanceAfter = Number(depositRow?.netBalance || 0);
    const ok =
      res.status === 200 &&
      depositRow?.depositStatus === "COMPLETED" &&
      depositRow?.externalTransactionId === txnId &&
      Math.round(balanceAfter * 100) ===
        Math.round((balanceBefore + depositAmount) * 100);
    if (ok) {
      report.pass(label);
    } else {
      report.fail(
        label,
        `status=${depositRow?.depositStatus} txn=${depositRow?.externalTransactionId} balance=${balanceAfter}`,
      );
    }
  } catch (err) {
    report.fail(label, errMsg(err));
  } finally {
    try {
      await pool.query(
        `DELETE FROM UserBalance
         WHERE ownerType = 'COMPANY' AND userUniqueId = ?
           AND transactionType = 'Deposit' AND transactionUniqueId = ?`,
        [companyUniqueId, userDepositUniqueId],
      );
      await pool.query(
        `DELETE FROM UserDeposit WHERE userDepositUniqueId = ?`,
        [userDepositUniqueId],
      );
    } catch (cleanupError) {
      report.fail(`${label} — fixture cleanup`, errMsg(cleanupError));
    }
  }
};

const runCompanyFinanceTests = async () => {
  console.log("\n── Finance: Company payments (unified owner) ──");
  await testCompanyFinanceAccessControl();
  await testCompanyDepositLifecycle();
  await testCompanySubscriptionLifecycle();
  await testCompanyOperationGate();
  // Runs last so its temporary credit cannot skew the wallet assertions above.
  await testCompanySantimPayWebhook();
};

module.exports = {
  runCompanyFinanceTests,
  testCompanyFinanceAccessControl,
  testCompanyDepositLifecycle,
  testCompanySubscriptionLifecycle,
  testCompanyOperationGate,
  testCompanySantimPayWebhook,
};
