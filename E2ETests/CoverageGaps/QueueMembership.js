"use strict";

const { expectSuccess } = require("../Expect");
// Coverage-gap tests for queue-organization staff membership:
//   GET/POST  /api/queueOrganization/:id/members
//   PATCH     .../members/:membershipId/deactivate
//   PATCH     .../members/:membershipId/reactivate
//   DELETE    .../members/:membershipId
//
// A throwaway queue organization is created for the suite. The canonical
// shipper is attached as a QueueDispatcher (role 12) and then deactivated,
// reactivated and removed. The org is soft-deleted afterwards.

const {
  axios,
  backendURL,
  authConfig,
  report,
  superAdminToken,
  errMsg,
  statusOf,
  usersData,
  getUserIdByPhone,
} = require("./helpers");
const { ensureUser } = require("../Auth/ensureUser");
const {
  createQueueOrganization,
  deleteQueueOrganization,
} = require("../Queue/helpers");

const orgPath = (orgId) => `/api/queueOrganization/${orgId}/members`;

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

const runQueueMembershipCoverageTests = async () => {
  console.log("\n── Coverage gap: queue organization members ──");
  const token = superAdminToken();
  if (!token) {
    report.skip("Queue membership suite", "no super-admin token");
    return;
  }
  await ensureUser({ userType: "shipper" });
  const shipperId = await getUserIdByPhone(usersData.shipper.phoneNumber);
  if (!shipperId) {
    report.skip("Queue membership suite", "shipper user id not found");
    return;
  }

  let org = null;
  try {
    org = await createQueueOrganization(
      `E2E Coverage Members ${Date.now()}`,
      token,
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
  report.pass(`Throwaway queue organization created (${orgId})`);

  const config = authConfig(token);
  let membershipId = null;

  // Invalid staff role (role 10) must be rejected before any row is written.
  await expectStatus(
    "POST members rejects a non-queue role",
    () =>
      axios.post(
        backendURL + orgPath(orgId),
        { userUniqueId: shipperId, roleId: 10 },
        config,
      ),
    400,
  );

  // Add the shipper as a dispatcher.
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
      backendURL + orgPath(orgId),
      { userUniqueId: shipperId, roleId: 12, isActive: true },
      config,
    ),
    });
    if (res.status === 201) {
      report.pass("POST members — added dispatcher (role 12)");
    } else {
      report.fail("POST members", `expected 201, got ${res.status}`);
    }
  } catch (err) {
    report.fail("POST members", `${statusOf(err)} ${errMsg(err)}`);
  }

  // Duplicate add is a conflict while the membership is live.
  await expectStatus(
    "POST members rejects a duplicate membership",
    () =>
      axios.post(
        backendURL + orgPath(orgId),
        { userUniqueId: shipperId, roleId: 12 },
        config,
      ),
    409,
  );

  // List members and capture the membership id.
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL + orgPath(orgId) + "?roleId=12&isActive=true",
      config,
    ),
    });
    const rows = res?.data?.data || [];
    const row = rows.find((r) => r.userUniqueId === shipperId);
    membershipId = row?.queueOrganizationMembershipUniqueId || null;
    if (res.status === 200 && membershipId) {
      report.pass(`GET members — dispatcher listed (${membershipId})`);
    } else {
      report.fail(
        "GET members",
        `expected the shipper membership, got ${JSON.stringify(rows).slice(0, 200)}`,
      );
    }
  } catch (err) {
    report.fail("GET members", `${statusOf(err)} ${errMsg(err)}`);
  }

  if (!membershipId) {
    report.skip(
      "Queue membership lifecycle",
      "membership id was not discovered",
    );
  } else {
    const lifecycle = `${orgPath(orgId)}/${membershipId}`;
    await expectStatus(
      "PATCH members/:id/deactivate",
      () => axios.patch(backendURL + lifecycle + "/deactivate", {}, config),
      200,
    );

    try {
      const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
        backendURL + orgPath(orgId) + "?roleId=12&isActive=false",
        config,
      ),
    });
      const rows = res?.data?.data || [];
      if (
        rows.some((r) => r.queueOrganizationMembershipUniqueId === membershipId)
      ) {
        report.pass("Deactivated membership appears in the inactive filter");
      } else {
        report.fail(
          "Deactivated membership appears in the inactive filter",
          "membership missing from isActive=false list",
        );
      }
    } catch (err) {
      report.fail(
        "Deactivated membership appears in the inactive filter",
        errMsg(err),
      );
    }

    await expectStatus(
      "PATCH members/:id/reactivate",
      () => axios.patch(backendURL + lifecycle + "/reactivate", {}, config),
      200,
    );

    try {
      const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
        backendURL + orgPath(orgId) + "?roleId=12&isActive=true",
        config,
      ),
    });
      const rows = res?.data?.data || [];
      if (
        rows.some((r) => r.queueOrganizationMembershipUniqueId === membershipId)
      ) {
        report.pass("Reactivated membership appears in the active filter");
      } else {
        report.fail(
          "Reactivated membership appears in the active filter",
          "membership missing from isActive=true list",
        );
      }
    } catch (err) {
      report.fail(
        "Reactivated membership appears in the active filter",
        errMsg(err),
      );
    }

    await expectStatus(
      "DELETE members/:id",
      () => axios.delete(backendURL + lifecycle, config),
      200,
    );

    try {
      const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
        backendURL + orgPath(orgId) + "?roleId=12",
        config,
      ),
    });
      const rows = res?.data?.data || [];
      if (
        !rows.some(
          (r) => r.queueOrganizationMembershipUniqueId === membershipId,
        )
      ) {
        report.pass("Deleted membership is absent from the member list");
      } else {
        report.fail(
          "Deleted membership is absent from the member list",
          "row still returned",
        );
      }
    } catch (err) {
      report.fail(
        "Deleted membership is absent from the member list",
        errMsg(err),
      );
    }
  }

  // Cleanup: soft-delete the throwaway organization.
  try {
    await deleteQueueOrganization(orgId, token);
    report.pass("Throwaway queue organization deleted");
  } catch (err) {
    report.fail("Throwaway queue organization cleanup", errMsg(err));
  }
};

module.exports = { runQueueMembershipCoverageTests };
