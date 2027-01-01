"use strict";

/**
 * Ownership & Role Access Control Regression Suite (CWE-639 / CWE-862)
 *
 * Covers all 7 categories in docs/API_ENDPOINTS.md:
 *   1. Auth
 *   2. Admin
 *   3. Company
 *   4. Finance
 *   5. Queue
 *   6. System
 *   7. Core
 */

const axios = require("axios");
const { backendURL, usersData } = require("../constants");
const { authConfig } = require("../Utils");
const { pool } = require("../../Middleware/Database.config");
const { armExpect, disarmExpect, expectSuccess } = require("../Expect");
const { report } = require("../Reporter");

const assertForbidden = async (label, method, path, token, data = undefined) => {
  armExpect(403, label);
  try {
    const res = await axios({
      method,
      url: backendURL + path,
      data,
      ...authConfig(token),
    });
    report.fail(label, `expected 403, got ${res.status}`);
  } catch (err) {
    const status = err?.response?.status;
    if (status === 403 || status === 401) {
      report.pass(`${label} (denied ${status})`);
    } else {
      report.fail(label, `expected 403, got ${status || err.message}`);
    }
  } finally {
    disarmExpect();
  }
};

const assertScopedEmptyOrOwn = async (label, path, token, selfUserUniqueId, { allowForeignUserUniqueId = false } = {}) => {
  try {
    const res = await expectSuccess({
      label,
      run: () => axios.get(backendURL + path, authConfig(token)),
    });
    const rows = res.data?.data;
    if (Array.isArray(rows)) {
      const foreign = rows.find(
        (r) =>
          (!allowForeignUserUniqueId && r.userUniqueId && r.userUniqueId !== selfUserUniqueId) ||
          r.phoneNumber ||
          r.email ||
          r.fullName,
      );
      if (foreign) {
        report.fail(label, "returned foreign user or PII fields");
        return;
      }
    }
    report.pass(`${label} (scoped safely)`);
  } catch (err) {
    if (err?.response?.status === 403 || err?.response?.status === 401) {
      report.pass(`${label} (denied ${err.response.status})`);
    } else {
      report.fail(label, err?.response?.data?.error || err.message);
    }
  }
};

const runOwnershipAccessControlTests = async () => {
  console.log("\n=== OWNERSHIP & ACCESS CONTROL TESTS (7 CATEGORIES) ===");
  const shipperToken = usersData?.shipper?.token;
  let shipperId = usersData?.shipper?.userUniqueId;
  if (!shipperId && usersData?.shipper?.phoneNumber) {
    const [[u]] = await pool.query(
      "SELECT userUniqueId FROM Users WHERE phoneNumber = ? LIMIT 1",
      [usersData.shipper.phoneNumber],
    );
    shipperId = u?.userUniqueId;
  }
  let driverId = usersData?.driver?.userUniqueId;
  if (!driverId && usersData?.driver?.phoneNumber) {
    const [[u]] = await pool.query(
      "SELECT userUniqueId FROM Users WHERE phoneNumber = ? LIMIT 1",
      [usersData.driver.phoneNumber],
    );
    driverId = u?.userUniqueId;
  }
  const adminToken = usersData?.admin?.token;

  if (!shipperToken || !shipperId) {
    report.skip("OwnershipAccessControl", "shipper user not provisioned");
    return;
  }

  const [[foreignVehicle]] = await pool.query(
    `SELECT vehicleUniqueId FROM Vehicle WHERE vehicleDeletedAt IS NULL LIMIT 1`,
  );
  const [[foreignDecision]] = await pool.query(
    `SELECT jd.journeyDecisionUniqueId
     FROM JourneyDecisions jd
     JOIN ShipperRequest sr ON sr.shipperRequestId = jd.shipperRequestId
     WHERE sr.userUniqueId <> ?
     LIMIT 1`,
    [shipperId],
  );
  const [[foreignBatch]] = await pool.query(
    `SELECT batchUniqueId FROM ShipperRequestBatch WHERE shipperUserUniqueId <> ? AND batchDeletedAt IS NULL LIMIT 1`,
    [shipperId],
  );

  // Category 1: Auth
  await assertForbidden("Cat1 Auth: createUserByAdmin denied for shipper", "post", "/api/admin/createUser", shipperToken, {});
  await assertForbidden("Cat1 Auth: createUserByQueueAdmin denied for shipper", "post", "/api/queueOrganization/createUserByQueueAdmin", shipperToken, {});

  // Category 2: Admin
  await assertForbidden("Cat2 Admin: taxProfile denied for shipper", "get", "/api/admin/taxProfile", shipperToken);
  await assertForbidden("Cat2 Admin: getAllActiveDrivers denied for shipper", "get", "/api/admin/getAllActiveDrivers", shipperToken);
  await assertForbidden("Cat2 Admin: userDelinquencyDecisions denied for shipper", "get", "/api/admin/userDelinquencyDecisions", shipperToken);

  // Category 3: Company
  await assertForbidden("Cat3 Company: createCompanyRole denied for shipper", "post", "/api/company/roles", shipperToken, { companyRoleName: "x", companyRoleDescription: "x" });
  await assertForbidden("Cat3 Company: createAssignment denied for shipper", "post", "/api/company/assignments", shipperToken, {});
  await assertForbidden("Cat3 Company: createCompany denied for shipper", "post", "/api/company/companies", shipperToken, {});

  // Category 4: Finance
  await assertScopedEmptyOrOwn("Cat4 Finance: userBalance scoped to self", "/api/finance/userBalance/", shipperToken, shipperId);
  await assertScopedEmptyOrOwn("Cat4 Finance: userSubscription scoped to self", "/api/finance/userSubscription/", shipperToken, shipperId);
  if (driverId) {
    await assertForbidden("Cat4 Finance: foreign userSubscription denied", "get", `/api/finance/userSubscription?driverUniqueId=${driverId}`, shipperToken);
    await assertForbidden("Cat4 Finance: foreign driverEarnings denied", "get", `/api/finance/driverEarning?driverUniqueId=${driverId}`, shipperToken);
  }
  await assertScopedEmptyOrOwn("Cat4 Finance: journeyPayments scoped to self", "/api/finance/journeyPayments/", shipperToken, shipperId);
  await assertForbidden("Cat4 Finance: payments list denied for shipper", "get", "/api/finance/payments/", shipperToken);
  await assertForbidden("Cat4 Finance: commission list denied for shipper", "get", "/api/finance/commission", shipperToken);
  await assertScopedEmptyOrOwn("Cat4 Finance: userBalanceTransfer scoped to self", "/api/finance/userBalanceTransfer", shipperToken, shipperId);
  await assertScopedEmptyOrOwn("Cat4 Finance: userRefund scoped to self", "/api/finance/userRefund", shipperToken, shipperId);
  await assertForbidden("Cat4 Finance: createSubscriptionPlan denied for shipper", "post", "/api/finance/subscriptionPlan", shipperToken, {});
  await assertForbidden("Cat4 Finance: createTariffRate denied for shipper", "post", "/api/finance/tariffRate", shipperToken, {});

  // Category 5: Queue
  await assertForbidden("Cat5 Queue: dispatch denied for shipper", "post", "/api/queue/dispatch", shipperToken, {});
  await assertForbidden("Cat5 Queue: createQueueOrganization denied for shipper", "post", "/api/queueOrganization", shipperToken, {});

  // Category 6: System
  await assertForbidden("Cat6 System: admin tables denied for shipper", "get", "/api/admin/tables", shipperToken);
  await assertForbidden("Cat6 System: admin database stats denied for shipper", "get", "/api/admin/database/stats", shipperToken);

  // Category 7: Core
  await assertScopedEmptyOrOwn("Cat7 Core: ratings scoped to self", "/api/ratings/", shipperToken, shipperId);
  await assertScopedEmptyOrOwn("Cat7 Core: driverRequest scoped to self", "/api/user/getDriverRequest", shipperToken, shipperId);
  await assertScopedEmptyOrOwn("Cat7 Core: journeyDecisions scoped to self", "/api/user/getJourneyDecision4AllOrSingleUser", shipperToken, shipperId);
  await assertScopedEmptyOrOwn("Cat7 Core: activeRequests has no PII", "/api/shippingRequest/getAllActiveRequests", shipperToken, shipperId, { allowForeignUserUniqueId: true });
  await assertForbidden("Cat7 Core: shipperRequest target=all denied for shipper", "get", "/api/user/getShipperRequest4allOrSingleUser?target=all", shipperToken);
  await assertScopedEmptyOrOwn("Cat7 Core: vehicleDriver scoped to self", "/api/vehicleDriver/", shipperToken, shipperId);
  await assertForbidden("Cat7 Core: vehicleStatus denied for shipper", "get", "/api/vehicleStatus/", shipperToken);
  await assertForbidden("Cat7 Core: createVehicleType denied for shipper", "post", "/api/admin/vehicleTypes", shipperToken, {});
  await assertForbidden("Cat7 Core: createVehicleStatusType denied for shipper", "post", "/vehicleStatusType", shipperToken, {});
  await assertForbidden("Cat7 Core: userRoleStatusCurrent denied for shipper", "get", "/api/admin/userRoleStatusCurrent", shipperToken);
  await assertForbidden("Cat7 Core: send-to-user notification denied for shipper", "post", "/api/notifications/send-to-user", shipperToken, {});
  await assertForbidden("Cat7 Core: canceledJourney admin list denied for shipper", "get", "/api/admin/getCanceledJourneyByFilter", shipperToken);
  if (driverId) {
    await assertForbidden("Cat7 Core: foreign vehicles denied for shipper", "get", `/api/vehicles?ownerUserUniqueId=${driverId}`, shipperToken);
  }
  if (foreignVehicle) {
    await assertForbidden("Cat7 Core: foreign vehicle update denied for shipper", "put", `/api/user/vehicles/${foreignVehicle.vehicleUniqueId}`, shipperToken, { color: "Red" });
  }
  if (foreignDecision) {
    await assertForbidden("Cat7 Core: foreign journeyRoutePoints denied for shipper", "get", `/api/journeyRoutePoints?journeyDecisionUniqueId=${foreignDecision.journeyDecisionUniqueId}`, shipperToken);
  }
  if (foreignBatch) {
    await assertForbidden("Cat7 Core: foreign batch update denied for shipper", "patch", `/api/shipperRequestBatch/${foreignBatch.batchUniqueId}`, shipperToken, { totalVehicles: 2 });
  }

  // Object-level IDOR & audit immutability checks (CWE-639)
  const [[anyBalance]] = await pool.query(
    `SELECT userBalanceUniqueId FROM UserBalance WHERE userBalanceDeletedAt IS NULL LIMIT 1`,
  );
  if (anyBalance) {
    await assertForbidden(
      "Cat4 Finance: IDOR PUT userBalance denied for shipper",
      "put",
      `/api/finance/userBalance/${anyBalance.userBalanceUniqueId}`,
      shipperToken,
      {
        userUniqueId: driverId || shipperId,
        transactionType: "Deposit",
        transactionUniqueId: anyBalance.userBalanceUniqueId,
        transactionTime: new Date().toISOString(),
        netBalance: 999999,
      },
    );
  }
  const [[anyVehicleDriver]] = await pool.query(
    `SELECT vehicleDriverUniqueId FROM VehicleDriver WHERE vehicleDriverDeletedAt IS NULL LIMIT 1`,
  );
  if (anyVehicleDriver) {
    await assertForbidden(
      "Cat7 Core: IDOR PUT vehicleDriver denied for shipper",
      "put",
      `/api/vehicleDriver/${anyVehicleDriver.vehicleDriverUniqueId}`,
      shipperToken,
      { driverLinkStatus: "inactive" },
    );
  }
  const [[anyVehicleStatus]] = await pool.query(
    `SELECT vehicleStatusUniqueId FROM VehicleStatus WHERE vehicleStatusDeletedAt IS NULL LIMIT 1`,
  );
  if (anyVehicleStatus) {
    await assertForbidden(
      "Cat7 Core: IDOR PUT vehicleStatus denied for shipper",
      "put",
      `/api/vehicleStatus/${anyVehicleStatus.vehicleStatusUniqueId}`,
      shipperToken,
      { statusDescription: "tampered" },
    );
  }

  // Positive sanity: Admin can still read admin-only endpoints
  if (adminToken) {
    const res = await expectSuccess({
      label: "Admin sanity: GET /api/finance/commission",
      run: () => axios.get(backendURL + "/api/finance/commission", authConfig(adminToken)),
    });
    if (res.status === 200) {
      report.pass("Admin sanity: GET /api/finance/commission");
    }
  }
};

module.exports = { runOwnershipAccessControlTests };
