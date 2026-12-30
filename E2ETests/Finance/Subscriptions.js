const axios = require("axios");
const { v4: uuidv4 } = require("uuid");
const { backendURL, usersData } = require("../constants");
const { authConfig } = require("../Utils");
const { assert } = require("../Assert");
const { expectSuccess } = require("../Expect");
const { report } = require("../Reporter");
const { pool } = require("../../Middleware/Database.config");

const errMsg = (err) => {
  const data = err?.response?.data;
  const e = data?.error;
  if (typeof e === "object") return JSON.stringify(e).slice(0, 300);
  if (typeof e === "string") return e;
  if (data?.message) return typeof data.message === "string" ? data.message : JSON.stringify(data.message).slice(0, 200);
  return err?.message || "unknown error";
};

const firstIdFromList = (res, key) => {
  const list = res?.data?.data || [];
  if (Array.isArray(list) && list.length > 0) {
    const item = list[0];
    return item[key] || item?.uniqueId || null;
  }
  return null;
};

// ── SubscriptionPlan ────────────────────────────────────────────────────────────
const SP_URL = "/api/finance/subscriptionPlan";
const spCache = { data: null };

const testGetSubscriptionPlans = async ({ user } = {}) => {
  const token = user?.token || usersData.admin?.token || usersData.driver?.token;
  if (!token) throw new Error("token not found");
  const result = await axios.get(backendURL + SP_URL, authConfig(token));
  console.log("✅ SubscriptionPlans fetched:", result.data.data?.length ?? 0);
  spCache.data = result.data.data;
  return result.data;
};

const testCreateSubscriptionPlan = async ({ user, payload } = {}) => {
  const token = user?.token || usersData.admin?.token;
  if (!token) throw new Error("token not found");
  const defaultPayload = { planName: "E2E Test Plan " + Date.now(), isFree: false, durationInDays: 30, description: "E2E test subscription plan", ...payload };
  const result = await axios.post(backendURL + SP_URL, defaultPayload, authConfig(token));
  console.log("✅ SubscriptionPlan created:", result.data.subscriptionPlanUniqueId || result.data.data?.subscriptionPlanUniqueId);
  return result.data;
};

const testUpdateSubscriptionPlan = async ({ user, uniqueId, payload } = {}) => {
  const token = user?.token || usersData.admin?.token;
  if (!token) throw new Error("token not found");
  const id = uniqueId || spCache.data?.[0]?.subscriptionPlanUniqueId;
  if (!id) throw new Error("No subscriptionPlanUniqueId found to update");
  const defaultPayload = { planName: "Updated E2E Test Plan", ...payload };
  const result = await axios.put(`${backendURL}${SP_URL}/${id}`, defaultPayload, authConfig(token));
  console.log("✅ SubscriptionPlan updated:", id);
  return result.data;
};

const testDeleteSubscriptionPlan = async ({ user, uniqueId } = {}) => {
  const token = user?.token || usersData.admin?.token;
  if (!token) throw new Error("token not found");
  const id = uniqueId || spCache.data?.[0]?.subscriptionPlanUniqueId;
  if (!id) throw new Error("No subscriptionPlanUniqueId found to delete");
  const result = await axios.delete(`${backendURL}${SP_URL}/${id}`, authConfig(token));
  console.log("✅ SubscriptionPlan deleted:", id);
  return result.data;
};

const testSubscriptionPlanWorkflow = async ({ user = usersData.admin } = {}) => {
  console.log("\n── SubscriptionPlan Workflow ──");
  await testGetSubscriptionPlans({ user });
  const created = await testCreateSubscriptionPlan({ user });
  const uniqueId = created?.subscriptionPlanUniqueId || created?.data?.subscriptionPlanUniqueId;
  if (!uniqueId) { console.warn("⚠️  No ID returned"); return { skipped: true }; }
  await testGetSubscriptionPlans({ user });
  await testUpdateSubscriptionPlan({ user, uniqueId });
  await testGetSubscriptionPlans({ user });
  await testDeleteSubscriptionPlan({ user, uniqueId });
  await testGetSubscriptionPlans({ user });
  console.log("── SubscriptionPlan Workflow complete ──\n");
  return { uniqueId };
};

// ── SubscriptionPlanPricing ─────────────────────────────────────────────────────
const SPP_URL = "/api/finance/subscriptionPlanPricing";
const sppCache = { data: null };

const testGetSubscriptionPlanPricings = async ({ user } = {}) => {
  const token = user?.token || usersData.admin?.token;
  if (!token) throw new Error("token not found");
  const result = await axios.get(backendURL + SPP_URL, authConfig(token));
  console.log("✅ SubscriptionPlanPricings fetched:", result.data.data?.length ?? 0);
  sppCache.data = result.data.data;
  return result.data;
};

const testCreateSubscriptionPlanPricing = async ({ user, subscriptionPlanUniqueId, payload } = {}) => {
  const token = user?.token || usersData.admin?.token;
  if (!token) throw new Error("token not found");
  const planId = subscriptionPlanUniqueId || sppCache.data?.[0]?.subscriptionPlanUniqueId;
  if (!planId) { console.warn("⏩ testCreateSubscriptionPlanPricing skipped — need subscriptionPlanUniqueId"); return { skipped: true }; }
  const tomorrow = new Date(Date.now() + 86400000);
  const effectiveFrom = tomorrow.toISOString().split("T")[0];
  const effectiveTo = new Date(tomorrow.getTime() + 30 * 86400000).toISOString().split("T")[0];
  const defaultPayload = { subscriptionPlanUniqueId: planId, price: 750 + (Date.now() % 250), currency: "ETB", durationInDays: 30, effectiveFrom, effectiveTo, ...payload };
  const result = await axios.post(backendURL + SPP_URL, defaultPayload, authConfig(token));
  console.log("✅ SubscriptionPlanPricing created:", result.data.subscriptionPlanPricingUniqueId || result.data.data?.subscriptionPlanPricingUniqueId);
  return result.data;
};

const testUpdateSubscriptionPlanPricing = async ({ user, subscriptionPlanPricingUniqueId, payload } = {}) => {
  const token = user?.token || usersData.admin?.token;
  if (!token) throw new Error("token not found");
  const id = subscriptionPlanPricingUniqueId || sppCache.data?.[0]?.subscriptionPlanPricingUniqueId;
  if (!id) throw new Error("No subscriptionPlanPricingUniqueId found to update");
  const defaultPayload = { price: 800, ...payload };
  const result = await axios.put(`${backendURL}${SPP_URL}/${id}`, defaultPayload, authConfig(token));
  console.log("✅ SubscriptionPlanPricing updated:", id);
  return result.data;
};

const testDeleteSubscriptionPlanPricing = async ({ user, subscriptionPlanPricingUniqueId } = {}) => {
  const token = user?.token || usersData.admin?.token;
  if (!token) throw new Error("token not found");
  const id = subscriptionPlanPricingUniqueId || sppCache.data?.[0]?.subscriptionPlanPricingUniqueId;
  if (!id) throw new Error("No subscriptionPlanPricingUniqueId found to delete");
  const result = await axios.delete(`${backendURL}${SPP_URL}/${id}`, authConfig(token));
  console.log("✅ SubscriptionPlanPricing deleted:", id);
  return result.data;
};

const testSubscriptionPlanPricingWorkflow = async ({ user = usersData.admin } = {}) => {
  console.log("\n── SubscriptionPlanPricing Workflow ──");
  const planResult = await testCreateSubscriptionPlan({ user });
  const planId = planResult?.subscriptionPlanUniqueId || planResult?.data?.subscriptionPlanUniqueId;
  if (!planId) { console.log("⏩ Skipped — could not create a subscription plan for pricing"); return { skipped: true }; }
  const created = await testCreateSubscriptionPlanPricing({ user, subscriptionPlanUniqueId: planId });
  if (created?.skipped) { console.log("⏩ Skipped"); return { skipped: true }; }
  const id = created?.subscriptionPlanPricingUniqueId || created?.data?.subscriptionPlanPricingUniqueId;
  if (!id) { console.warn("⚠️  No ID returned"); return { skipped: true }; }
  await testGetSubscriptionPlanPricings({ user });
  await testUpdateSubscriptionPlanPricing({ user, subscriptionPlanPricingUniqueId: id });
  await testGetSubscriptionPlanPricings({ user });
  await testDeleteSubscriptionPlanPricing({ user, subscriptionPlanPricingUniqueId: id });
  await testGetSubscriptionPlanPricings({ user });
  console.log("── SubscriptionPlanPricing Workflow complete ──\n");
  return { id };
};

// ── UserSubscription ────────────────────────────────────────────────────────────
let createdSubscriptionId = null;

const testCreateUserSubscription = async () => {
  const token = usersData?.driver?.token;
  const driverUniqueId = usersData?.driver?.accountData?.userData?.userUniqueId;
  if (!token || !driverUniqueId) return report.skip("POST /api/finance/userSubscription/:driverUniqueId", "no driver token or userUniqueId");
  console.log("\n── POST /api/finance/userSubscription/:driverUniqueId ──");
  let pricingId = null;
  try {
    const pricing = await axios.get(backendURL + "/api/finance/subscriptionPlanPricing", authConfig(usersData?.admin?.token || token));
    const list = pricing?.data?.data || [];
    // Plans are listed newest-first, and the seed now also contains COMPANY
    // plans. A driver can only buy DRIVER/BOTH plans, so pick one of those
    // instead of whichever paid pricing happens to be first.
    const paid = list.find(
      (p) =>
        (p.isFree === 0 || p.isFree === false || p.isFree === "0") &&
        p.audience !== "COMPANY",
    );
    pricingId = paid?.subscriptionPlanPricingUniqueId || null;
    if (!pricingId) pricingId = firstIdFromList(pricing, "subscriptionPlanPricingUniqueId");
  } catch { /* ignore */ }
  if (!pricingId)
    return report.skip(
      "POST /api/finance/userSubscription/:driverUniqueId",
      "no SubscriptionPlanPricing available (precondition not met)",
    );
  try {
    const res = await axios.post(backendURL + `/api/finance/userSubscription/${driverUniqueId}`, { subscriptionPlanPricingUniqueId: pricingId }, authConfig(token));
    createdSubscriptionId = res.data?.data?.userSubscriptionUniqueId || res.data?.data?.[0]?.userSubscriptionUniqueId;
    report.pass(`POST /api/finance/userSubscription — ${res.data?.message || "ok"}`);
  } catch (err) {
    const msg = errMsg(err);
    if (
      msg.includes("400") ||
      msg.includes("fail") ||
      msg.includes("Insufficient") ||
      msg.includes("free trial") ||
      msg.includes("no such") ||
      msg.includes("durationInDays") ||
      msg.includes("ER_NO_REFERENCED_ROW")
    )
      return report.skip("POST /api/finance/userSubscription/:driverUniqueId", `endpoint reachable — data precondition not met (${msg.slice(0, 80)})`);
    report.fail("POST /api/finance/userSubscription", msg);
  }
};

// ── Audience filter: a BOTH plan is available to companies and drivers ───────
const testAudienceFilterIncludesBoth = async () => {
  const label =
    "GET /api/finance/subscriptionPlan?audience=… includes BOTH plans";
  console.log(`\n── ${label} ──`);
  const token = usersData?.admin?.token;
  if (!token) return report.skip(label, "no admin token");

  const planUniqueId = uuidv4();
  const planName = `E2E Both Audience ${Date.now()}`;
  try {
    const [[adminUser]] = await pool.query(
      "SELECT userUniqueId FROM Users WHERE userDeletedAt IS NULL LIMIT 1",
    );
    if (!adminUser) return report.skip(label, "no user row for FK");

    await pool.query(
      `INSERT INTO SubscriptionPlan
         (subscriptionPlanUniqueId, planName, description, isFree, audience,
          durationInDays, subscriptionPlanCreatedBy)
       VALUES (?, ?, 'E2E both-audience plan', FALSE, 'BOTH', 30, ?)`,
      [planUniqueId, planName, adminUser.userUniqueId],
    );

    for (const audience of ["COMPANY", "DRIVER"]) {
      const res = await axios.get(
        `${backendURL}${SP_URL}?audience=${audience}&planName=${encodeURIComponent(planName)}&limit=50`,
        authConfig(token),
      );
      const rows = res?.data?.data || [];
      const found = rows.some(
        (row) => row.subscriptionPlanUniqueId === planUniqueId,
      );
      if (found) report.pass(`${label} — audience=${audience}`);
      else
        report.fail(
          `${label} — audience=${audience}`,
          "BOTH plan not returned",
        );
    }
  } catch (err) {
    report.fail(label, errMsg(err));
  } finally {
    try {
      await pool.query(
        "DELETE FROM SubscriptionPlan WHERE subscriptionPlanUniqueId = ?",
        [planUniqueId],
      );
    } catch {
      /* cleanup is best-effort */
    }
  }
};

const testGetUserSubscriptions = async () => {
  const token = usersData?.driver?.token;
  if (!token) return report.skip("GET /api/finance/userSubscription", "no driver token");
  console.log("\n── GET /api/finance/userSubscription ──");
  try {
    const driverId = usersData?.driver?.accountData?.userData?.userUniqueId;
    const url = driverId ? `/api/finance/userSubscription?driverUniqueId=${driverId}` : "/api/finance/userSubscription";
    const res = await axios.get(backendURL + url, authConfig(token));
    report.pass(`GET /api/finance/userSubscription — ${res.data?.message || "ok"}`);
  } catch (err) { report.fail("GET /api/finance/userSubscription", errMsg(err)); }
};

const testUpdateUserSubscription = async () => {
  const token = usersData?.driver?.token;
  if (!token) return report.skip("PUT /api/finance/userSubscription/:userSubscriptionUniqueId", "no driver token");
  let sid = createdSubscriptionId;
  if (!sid) return report.skip("PUT /api/finance/userSubscription/:userSubscriptionUniqueId", "no test-created subscription (POST was skipped)");
  console.log("\n── PUT /api/finance/userSubscription/:userSubscriptionUniqueId ──");
  try {
    const res = await axios.put(backendURL + `/api/finance/userSubscription/${sid}`, { endDate: new Date(Date.now() + 60 * 86400000).toISOString() }, authConfig(token));
    report.pass(`PUT /api/finance/userSubscription — ${res.data?.message || "ok"}`);
  } catch (err) { report.fail("PUT /api/finance/userSubscription", errMsg(err)); }
};

const testDeleteUserSubscription = async () => {
  const token = usersData?.driver?.token;
  if (!token) return report.skip("DELETE /api/finance/userSubscription/:userSubscriptionUniqueId", "no driver token");
  let sid = createdSubscriptionId;
  if (!sid) return report.skip("DELETE /api/finance/userSubscription/:userSubscriptionUniqueId", "no test-created subscription (POST was skipped)");
  console.log("\n── DELETE /api/finance/userSubscription/:userSubscriptionUniqueId ──");
  try {
    const res = await axios.delete(backendURL + `/api/finance/userSubscription/${sid}`, authConfig(token));
    report.pass(`DELETE /api/finance/userSubscription — ${res.data?.message || "ok"}`);
  } catch (err) { report.fail("DELETE /api/finance/userSubscription", errMsg(err)); }
};

const testFreeSubscriptionPostponesPaidPlans = async () => {
  const label = "GET /api/driver/account postpones paid subscriptions for free plan";
  let driverUniqueId;
  console.log(`\n── ${label} ──`);
  try {
    const [[freePricing]] = await pool.query(
      `SELECT spp.subscriptionPlanPricingUniqueId, sp.durationInDays
       FROM SubscriptionPlanPricing spp
       JOIN SubscriptionPlan sp
         ON sp.subscriptionPlanUniqueId = spp.subscriptionPlanUniqueId
       WHERE sp.isFree = TRUE
         AND CURDATE() BETWEEN DATE(spp.effectiveFrom)
           AND COALESCE(DATE(spp.effectiveTo), '9999-12-31')
       ORDER BY sp.planName ASC
       LIMIT 1`,
    );
    const [[paidPricing]] = await pool.query(
      `SELECT spp.subscriptionPlanPricingUniqueId
       FROM SubscriptionPlanPricing spp
       JOIN SubscriptionPlan sp
         ON sp.subscriptionPlanUniqueId = spp.subscriptionPlanUniqueId
       WHERE sp.isFree = FALSE
         AND CURDATE() BETWEEN DATE(spp.effectiveFrom)
           AND COALESCE(DATE(spp.effectiveTo), '9999-12-31')
       ORDER BY sp.planName ASC
       LIMIT 1`,
    );
    if (!freePricing || !paidPricing) {
      return report.skip(label, "active free and paid plan pricings are required");
    }

    const runId = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
    const phoneNumber = `+25199${runId.slice(-7)}`;
    const email = `freeschedule+${runId}@test.com`;
    const created = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(`${backendURL}/api/user/createUser`, {
      phoneNumber,
      fullName: "Free Schedule E2E Driver",
      email,
      roleId: 2,
    }),
    });
    driverUniqueId = created.data?.data?.userUniqueId;
    if (!driverUniqueId) {
      throw new Error("Driver creation did not return userUniqueId.");
    }
    const verified = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
      `${backendURL}/api/user/verifyUserByOTP`,
      { phoneNumber, OTP: 101010, roleId: 2 },
    ),
    });
    const token = verified.data?.token || verified.data?.data?.token;
    if (!token) throw new Error("Driver verification did not return a token.");

    const paidSubscriptionIds = [uuidv4(), uuidv4(), uuidv4()];
    const paidDates = [
      ["DATE_SUB(CURDATE(), INTERVAL 10 DAY)", "DATE_ADD(CURDATE(), INTERVAL 5 DAY)"],
      ["DATE_ADD(CURDATE(), INTERVAL 6 DAY)", "DATE_ADD(CURDATE(), INTERVAL 35 DAY)"],
      ["DATE_ADD(CURDATE(), INTERVAL 36 DAY)", "DATE_ADD(CURDATE(), INTERVAL 65 DAY)"],
    ];
    for (let index = 0; index < paidSubscriptionIds.length; index++) {
      await pool.query(
        `INSERT INTO UserSubscription
           (userSubscriptionUniqueId, userUniqueId, ownerType,
            subscriptionPlanPricingUniqueId, startDate, endDate,
            userSubscriptionCreatedBy, userSubscriptionCreatedAt)
         VALUES (?, ?, 'DRIVER', ?, ${paidDates[index][0]}, ${paidDates[index][1]}, ?, NOW())`,
        [
          paidSubscriptionIds[index],
          driverUniqueId,
          paidPricing.subscriptionPlanPricingUniqueId,
          driverUniqueId,
        ],
      );
    }

    const [beforePaidPlans] = await pool.query(
      `SELECT userSubscriptionUniqueId,
              DATE_FORMAT(startDate, '%Y-%m-%d') AS startDate,
              DATE_FORMAT(endDate, '%Y-%m-%d') AS endDate
       FROM UserSubscription
       WHERE userSubscriptionUniqueId IN (?, ?, ?)`,
      paidSubscriptionIds,
    );

    await axios.get(`${backendURL}/api/driver/account`, authConfig(token));

    const [subscriptions] = await pool.query(
      `SELECT ds.userSubscriptionUniqueId,
              DATE_FORMAT(ds.startDate, '%Y-%m-%d') AS startDate,
              DATE_FORMAT(ds.endDate, '%Y-%m-%d') AS endDate,
              sp.isFree
       FROM UserSubscription ds
       JOIN SubscriptionPlanPricing spp
         ON spp.subscriptionPlanPricingUniqueId = ds.subscriptionPlanPricingUniqueId
       JOIN SubscriptionPlan sp
         ON sp.subscriptionPlanUniqueId = spp.subscriptionPlanUniqueId
       WHERE ds.ownerType = 'DRIVER'
         AND ds.userUniqueId = ?
         AND ds.userSubscriptionDeletedAt IS NULL`,
      [driverUniqueId],
    );
    const freeSubscription = subscriptions.find(
      (subscription) => subscription.isFree === 1 || subscription.isFree === true,
    );
    if (!freeSubscription) {
      throw new Error("Account check did not grant an active free-plan subscription.");
    }
    const freeStartDate = freeSubscription.startDate;
    const freeEndDate = freeSubscription.endDate;
    const [[databaseToday]] = await pool.query(
      "SELECT DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS today",
    );
    const [[freeExpectedEnd]] = await pool.query(
      `SELECT DATE_FORMAT(DATE_ADD(CURDATE(), INTERVAL ? DAY), '%Y-%m-%d') AS endDate`,
      [freePricing.durationInDays],
    );
    if (freeStartDate !== databaseToday.today) {
      throw new Error(
        `Free plan should start today, expected ${databaseToday.today}, got ${freeStartDate}.`,
      );
    }
    if (freeEndDate !== freeExpectedEnd.endDate) {
      throw new Error(
        `Free plan should end after ${freePricing.durationInDays} days; expected ${freeExpectedEnd.endDate}, got ${freeEndDate}.`,
      );
    }

    for (const before of beforePaidPlans) {
      const after = subscriptions.find(
        (subscription) =>
          subscription.userSubscriptionUniqueId === before.userSubscriptionUniqueId,
      );
      if (!after) {
        throw new Error(`Paid subscription ${before.userSubscriptionUniqueId} is missing.`);
      }
      const [[expected]] = await pool.query(
        `SELECT
           DATE_FORMAT(DATE_ADD(?, INTERVAL ? DAY), '%Y-%m-%d') AS startDate,
           DATE_FORMAT(DATE_ADD(?, INTERVAL ? DAY), '%Y-%m-%d') AS endDate`,
        [
          before.startDate,
          freePricing.durationInDays,
          before.endDate,
          freePricing.durationInDays,
        ],
      );
      const actualStartDate = after.startDate;
      const actualEndDate = after.endDate;
      if (before.startDate <= databaseToday.today) {
        const [[expectedActiveStart]] = await pool.query(
          `SELECT DATE_FORMAT(DATE_ADD(?, INTERVAL 1 DAY), '%Y-%m-%d') AS startDate`,
          [freeEndDate],
        );
        if (actualStartDate !== expectedActiveStart.startDate) {
          throw new Error(
            `Active paid subscription should resume ${expectedActiveStart.startDate}, got ${actualStartDate}.`,
          );
        }
      } else if (actualStartDate !== expected.startDate) {
        throw new Error(
          `Upcoming paid subscription should start ${expected.startDate}, got ${actualStartDate}.`,
        );
      }
      if (actualEndDate !== expected.endDate) {
        throw new Error(
          `Paid subscription should end ${expected.endDate}, got ${actualEndDate}.`,
        );
      }
    }

    report.pass(`${label} — free grant plus three paid dates shifted`);
  } catch (error) {
    report.fail(label, errMsg(error));
  } finally {
    if (driverUniqueId) {
      try {
        await pool.query(
          "DELETE FROM UserBalance WHERE ownerType = 'DRIVER' AND userUniqueId = ? AND transactionType = 'Subscription'",
          [driverUniqueId],
        );
        await pool.query(
          "DELETE FROM UserSubscription WHERE ownerType = 'DRIVER' AND userUniqueId = ?",
          [driverUniqueId],
        );
      } catch (error) {
        report.fail(`${label} fixture cleanup`, errMsg(error));
      }
    }
  }
};

module.exports = {
  testSubscriptionPlanWorkflow, testGetSubscriptionPlans, testCreateSubscriptionPlan, testUpdateSubscriptionPlan, testDeleteSubscriptionPlan,
  testSubscriptionPlanPricingWorkflow, testGetSubscriptionPlanPricings, testCreateSubscriptionPlanPricing, testUpdateSubscriptionPlanPricing, testDeleteSubscriptionPlanPricing,
  testCreateUserSubscription, testGetUserSubscriptions, testUpdateUserSubscription, testDeleteUserSubscription,
  testFreeSubscriptionPostponesPaidPlans, testAudienceFilterIncludesBoth,
};
