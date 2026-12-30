"use strict";

const { expectSuccess } = require("../Expect");
// Coverage-gap tests for the queue bidding board and driver directory:
//   GET  /api/queue/driverDirectory
//   POST /api/queue/bidding/approve
//   GET  /api/queue/bidding/order/:shipperRequestUniqueId/bids
//
// A throwaway organization, a fresh queue order owned by the canonical shipper,
// and the shipper's own token are enough to prove the success paths. A plain
// admin token (role 3) proves the ownership fence on both bidding endpoints.

const {
  axios,
  backendURL,
  authConfig,
  report,
  superAdminToken,
  adminToken,
  shipperToken,
  errMsg,
  statusOf,
  usersData,
  getUserIdByPhone,
  pool,
} = require("./helpers");
const { ensureUser } = require("../Auth/ensureUser");
const {
  createQueueOrganization,
  deleteQueueOrganization,
  getVehicleTypes,
  createQueueOrder,
  getLatestOrders,
} = require("../Queue/helpers");
const { queueState } = require("../Queue/state");

const expectStatus = async (label, run, allowed) => {
  const allowedArr = Array.isArray(allowed) ? allowed : [allowed];
  try {
    const res = await run();
    if (allowedArr.includes(res.status)) {
      report.pass(label);
      return res;
    }
    report.fail(label, `expected ${allowedArr.join("/")}, got ${res.status}`);
    return null;
  } catch (err) {
    if (allowedArr.includes(statusOf(err))) {
      report.guard(label, statusOf(err));
      return err.response;
    }
    report.fail(
      label,
      `expected ${allowedArr.join("/")}, got ${statusOf(err)} (${errMsg(err)})`,
    );
    return null;
  }
};

const runQueueBiddingCoverageTests = async () => {
  console.log("\n── Coverage gap: queue bidding + driver directory ──");
  const sToken = superAdminToken();
  if (!sToken) {
    report.skip("Queue bidding suite", "no super-admin token");
    return;
  }
  await ensureUser({ userType: "shipper" });
  const shipperId = await getUserIdByPhone(usersData.shipper.phoneNumber);
  if (!shipperId) {
    report.skip("Queue bidding suite", "shipper user id not found");
    return;
  }
  queueState.shipper.userUniqueId = shipperId;

  let org = null;
  let orderUniqueId = null;
  try {
    org = await createQueueOrganization(
      `E2E Coverage Bidding ${Date.now()}`,
      sToken,
    );
  } catch (err) {
    report.fail("Create throwaway queue organization", errMsg(err));
    return;
  }
  const orgId = org?.queueOrganizationUniqueId;
  if (!orgId) {
    report.fail("Create throwaway queue organization", "missing org id");
    return;
  }

  // Driver directory: super admins are exempt from membership, but the search
  // still needs one identity filter.
  await expectStatus(
    "GET /api/queue/driverDirectory requires an identity filter",
    () =>
      axios.get(
        backendURL + `/api/queue/driverDirectory?queueOrganizationUniqueId=${orgId}`,
        authConfig(sToken),
      ),
    400,
  );
  await expectStatus(
    "GET /api/queue/driverDirectory — name search",
    () =>
      axios.get(
        backendURL +
          `/api/queue/driverDirectory?queueOrganizationUniqueId=${orgId}&name=` +
          encodeURIComponent("Coverage"),
        authConfig(sToken),
      ),
    200,
  );

  // Create one queue order owned by the canonical shipper.
  try {
    const types = await getVehicleTypes();
    const vehicleTypeUniqueId = types[0]?.vehicleTypeUniqueId;
    if (!vehicleTypeUniqueId) {
      throw new Error("no seeded vehicle type");
    }
    await createQueueOrder({
      queueOrganizationUniqueId: orgId,
      vehicleTypeUniqueId,
      shippableItemName: "Coverage bidding cargo",
    });
    const [latest] = await getLatestOrders(1);
    orderUniqueId = latest?.shipperRequestUniqueId || null;
    if (!orderUniqueId) throw new Error("order id not found after create");
    report.pass(`Throwaway queue order created (${orderUniqueId})`);
  } catch (err) {
    report.fail("Create throwaway queue order", errMsg(err));
  }

  if (!orderUniqueId) {
    try {
      await deleteQueueOrganization(orgId, sToken);
    } catch {
      /* best-effort */
    }
    return;
  }

  const ownerConfig = authConfig(shipperToken());

  // Approve (open the bidding board) as the order owner.
  await expectStatus(
    "POST /api/queue/bidding/approve — owner opens the board",
    () =>
      axios.post(
        backendURL + "/api/queue/bidding/approve",
        { shipperRequestUniqueIds: [orderUniqueId], approved: true },
        ownerConfig,
      ),
    200,
  );

  // The flag must be persisted.
  try {
    const [[row]] = await pool.query(
      "SELECT isBiddingApproved FROM ShipperRequest WHERE shipperRequestUniqueId = ?",
      [orderUniqueId],
    );
    if (Number(row?.isBiddingApproved) === 1) {
      report.pass("Bidding approval flag persisted on the order");
    } else {
      report.fail(
        "Bidding approval flag persisted on the order",
        `isBiddingApproved=${row?.isBiddingApproved}`,
      );
    }
  } catch (err) {
    report.fail("Bidding approval flag persisted on the order", errMsg(err));
  }

  // Owner can list bids (normally empty; more if drivers bid concurrently).
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL +
        `/api/queue/bidding/order/${orderUniqueId}/bids?page=1&limit=20`,
      ownerConfig,
    ),
    });
    const rows = res?.data?.data;
    if (res.status === 200 && Array.isArray(rows)) {
      report.pass(`GET bidding order bids — ${rows.length} bid(s)`);
    } else {
      report.fail(
        "GET bidding order bids",
        `unexpected payload: ${JSON.stringify(res?.data).slice(0, 200)}`,
      );
    }
  } catch (err) {
    report.fail("GET bidding order bids", `${statusOf(err)} ${errMsg(err)}`);
  }

  // A plain admin is neither the owner nor a SuperAdmin nor a role-11 member.
  await expectStatus(
    "GET bidding order bids — plain admin is fenced out",
    () =>
      axios.get(
        backendURL + `/api/queue/bidding/order/${orderUniqueId}/bids`,
        authConfig(adminToken()),
      ),
    403,
  );
  await expectStatus(
    "POST /api/queue/bidding/approve — plain admin is fenced out",
    () =>
      axios.post(
        backendURL + "/api/queue/bidding/approve",
        { shipperRequestUniqueIds: [orderUniqueId], approved: false },
        authConfig(adminToken()),
      ),
    403,
  );

  // Close the board again as the owner.
  await expectStatus(
    "POST /api/queue/bidding/approve — owner closes the board",
    () =>
      axios.post(
        backendURL + "/api/queue/bidding/approve",
        { shipperRequestUniqueIds: [orderUniqueId], approved: false },
        ownerConfig,
      ),
    200,
  );

  // Cleanup: retire the order and the throwaway org.
  try {
    await pool.query(
      `UPDATE ShipperRequest
          SET shipperRequestDeletedAt = NOW(), journeyStatusId = 13
        WHERE shipperRequestUniqueId = ?`,
      [orderUniqueId],
    );
    await deleteQueueOrganization(orgId, sToken);
    report.pass("Bidding fixtures cleaned up");
  } catch (err) {
    report.fail("Bidding fixtures cleanup", errMsg(err));
  }
};

module.exports = { runQueueBiddingCoverageTests };
