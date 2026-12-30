"use strict";

const { expectSuccess } = require("../Expect");
// Coverage-gap tests for the remaining standalone endpoints:
//   GET   /api/deliveryConfirmations/:id/verify-hash
//   GET   /api/company/assignments/availability
//   GET   /api/shippingRequest/getJobsAlongRoute
//   GET   /me/account
//   GET   /tableColumns/:tableName
//   CRUD  /smsSender, /smsSender/:id
//   CRUD  /vehicleStatusType, /vehicleStatusTypes, /vehicleStatusType/:id
//   PATCH /api/admin/bannedUsers/:banUniqueId/deactivate
//
// The route-corridor search depends on the external OSRM service; an OSRM
// refusal is reported as SKIP (the local contract is still exercised by the
// missing-pair guard).

const {
  axios,
  backendURL,
  authConfig,
  report,
  adminToken,
  shipperToken,
  companyContext,
  errMsg,
  statusOf,
  usersData,
  getUserIdByPhone,
  pool,
} = require("./helpers");
const { runId } = require("../constants");
const { apiCreateUser } = require("../Auth/authApi");
const { ensureUser } = require("../Auth/ensureUser");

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

const testVerifyHash = async () => {
  const label = "GET /api/deliveryConfirmations/:id/verify-hash";
  const token = adminToken();
  let id = null;
  try {
    const [[row]] = await pool.query(
      `SELECT deliveryConfirmationUniqueId
         FROM DeliveryConfirmations
        WHERE deliveryConfirmationDeletedAt IS NULL
        ORDER BY deliveryConfirmationId DESC LIMIT 1`,
    );
    id = row?.deliveryConfirmationUniqueId || null;
  } catch (err) {
    return report.fail(label, `could not load fixture: ${errMsg(err)}`);
  }
  if (!id) return report.skip(label, "no delivery confirmation exists");

  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL + `/api/deliveryConfirmations/${id}/verify-hash`,
      authConfig(token),
    ),
    });
    const data = res?.data?.data;
    if (
      res.status === 200 &&
      data?.deliveryConfirmationUniqueId === id &&
      (typeof data.valid === "boolean" || data.valid === null) &&
      typeof data.legacy === "boolean"
    ) {
      report.pass(`${label} — valid=${data.valid} legacy=${data.legacy}`);
    } else {
      report.fail(label, `unexpected payload: ${JSON.stringify(data).slice(0, 200)}`);
    }
  } catch (err) {
    report.fail(label, `${statusOf(err)} ${errMsg(err)}`);
  }
};

const testAssignmentsAvailability = async () => {
  const label = "GET /api/company/assignments/availability";
  const { token, companyUniqueId } = await companyContext();
  if (!token || !companyUniqueId) {
    return report.skip(label, "no company token/companyUniqueId");
  }
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL +
        `/api/company/assignments/availability?companyUniqueId=${companyUniqueId}`,
      authConfig(token),
    ),
    });
    const data = res?.data?.data;
    if (
      res.status === 200 &&
      data &&
      Array.isArray(data.free) &&
      Array.isArray(data.reserved) &&
      Array.isArray(data.notAssignable)
    ) {
      report.pass(
        `${label} — free=${data.free.length} reserved=${data.reserved.length} notAssignable=${data.notAssignable.length}`,
      );
    } else {
      report.fail(label, `unexpected payload: ${JSON.stringify(data).slice(0, 220)}`);
    }
  } catch (err) {
    report.fail(label, `${statusOf(err)} ${errMsg(err)}`);
  }
};

const testJobsAlongRoute = async () => {
  const label = "GET /api/shippingRequest/getJobsAlongRoute";
  const token = shipperToken();
  if (!token) return report.skip(label, "no shipper token");

  // All four route points are required together.
  await expectStatus(
    "getJobsAlongRoute rejects a half-filled route",
    () =>
      axios.get(
        backendURL + "/api/shippingRequest/getJobsAlongRoute?startLat=9.03",
        authConfig(token),
      ),
    [400, 422],
  );

  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL +
        "/api/shippingRequest/getJobsAlongRoute" +
        "?startLat=9.03&startLng=38.74&endLat=8.54&endLng=39.27&limit=5",
      authConfig(token),
    ),
    });
    const data = res?.data?.data;
    if (res.status === 200 && data !== undefined) {
      report.pass(`${label} — route search answered`);
    } else {
      report.fail(label, `unexpected payload: ${JSON.stringify(res?.data).slice(0, 200)}`);
    }
  } catch (err) {
    if ([400, 502, 503, 504].includes(statusOf(err))) {
      report.skip(label, `OSRM unavailable (${statusOf(err)})`);
    } else {
      report.fail(label, `${statusOf(err)} ${errMsg(err)}`);
    }
  }
};

const testMeAccount = async () => {
  const label = "GET /me/account";
  const token = shipperToken();
  if (!token) return report.skip(label, "no shipper token");
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL + "/me/account",
      authConfig(token),
    ),
    });
    const data = res?.data?.data || res?.data;
    if (res.status === 200 && data && typeof data.status === "number") {
      report.pass(`${label} — status=${data.status}`);
    } else {
      report.fail(label, `unexpected payload: ${JSON.stringify(data).slice(0, 200)}`);
    }
  } catch (err) {
    report.fail(label, `${statusOf(err)} ${errMsg(err)}`);
  }
};

const testTableColumns = async () => {
  const label = "GET /tableColumns/:tableName";
  const token = adminToken();
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL + "/tableColumns/Users",
      authConfig(token),
    ),
    });
    const rows = res?.data?.data;
    if (
      res.status === 200 &&
      Array.isArray(rows) &&
      rows.some((c) => c.Field === "userUniqueId")
    ) {
      report.pass(`${label} — ${rows.length} column(s)`);
    } else {
      report.fail(label, `unexpected payload: ${JSON.stringify(res?.data).slice(0, 200)}`);
    }
  } catch (err) {
    report.fail(label, `${statusOf(err)} ${errMsg(err)}`);
  }
};

const testSmsSenderCrud = async () => {
  const label = "SMS sender CRUD";
  const token = adminToken();
  const phoneNumber = `+25193${runId}55`;
  let id = null;

  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
      backendURL + "/smsSender",
      { phoneNumber, password: "CoveragePass123!" },
      authConfig(token),
    ),
    });
    if (res.status === 200 && res?.data?.token) {
      const [[row]] = await pool.query(
        "SELECT SMSSenderId FROM SMSSender WHERE phoneNumber = ? LIMIT 1",
        [phoneNumber],
      );
      id = row?.SMSSenderId || null;
    }
    if (id) {
      report.pass(`${label} — created (id ${id})`);
    } else {
      report.fail(`${label} — create`, `unexpected payload: ${JSON.stringify(res?.data).slice(0, 200)}`);
    }
  } catch (err) {
    report.fail(`${label} — create`, `${statusOf(err)} ${errMsg(err)}`);
  }

  if (!id) return;

  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(backendURL + "/smsSender", authConfig(token)),
    });
    const rows = res?.data?.data || res?.data || [];
    if (Array.isArray(rows) && rows.some((r) => r.SMSSenderId === id)) {
      report.pass(`${label} — list includes the new sender`);
    } else {
      report.fail(
        `${label} — list includes the new sender`,
        `unexpected payload: ${JSON.stringify(res?.data).slice(0, 160)}`,
      );
    }
  } catch (err) {
    report.fail(`${label} — list`, `${statusOf(err)} ${errMsg(err)}`);
  }

  await expectStatus(
    `${label} — get by id`,
    () => axios.get(backendURL + `/smsSender/${id}`, authConfig(token)),
    200,
  );
  await expectStatus(
    `${label} — update`,
    () =>
      axios.put(
        backendURL + `/smsSender/${id}`,
        { phoneNumber, password: "CoveragePass456!" },
        authConfig(token),
      ),
    200,
  );
  await expectStatus(
    `${label} — delete`,
    () => axios.delete(backendURL + `/smsSender/${id}`, authConfig(token)),
    200,
  );

  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL + `/smsSender/${id}`,
      authConfig(token),
    ),
    });
    report.fail(`${label} — deleted row`, `expected 404, got ${res.status}`);
  } catch (err) {
    if (statusOf(err) === 404) {
      report.guard(`${label} — deleted row is gone`, 404);
    } else {
      report.fail(`${label} — deleted row is gone`, `${statusOf(err)} ${errMsg(err)}`);
    }
  }
};

const testVehicleStatusTypeCrud = async () => {
  const label = "Vehicle status type CRUD";
  const token = adminToken();
  const typeName = `CoverageType${Date.now()}`;
  let id = null;

  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
      backendURL + "/vehicleStatusType",
      { typeName, description: "Coverage-gap throwaway" },
      authConfig(token),
    ),
    });
    id = res?.data?.data?.vehicleStatusTypeUniqueId || null;
    if (res.status === 201 && id) {
      report.pass(`${label} — created (${id})`);
    } else {
      report.fail(`${label} — create`, `unexpected payload: ${JSON.stringify(res?.data).slice(0, 200)}`);
    }
  } catch (err) {
    report.fail(`${label} — create`, `${statusOf(err)} ${errMsg(err)}`);
  }

  if (!id) return;

  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL + `/vehicleStatusTypes?typeName=${encodeURIComponent(typeName)}`,
      authConfig(token),
    ),
    });
    const rows = Array.isArray(res?.data?.data)
      ? res.data.data
      : res?.data?.data?.data || [];
    // Raw SELECT * rows keep the DB column casing
    // (`VehicleStatusTypeUniqueId`), while create responses use camelCase.
    const idOf = (r) =>
      r.vehicleStatusTypeUniqueId || r.VehicleStatusTypeUniqueId;
    if (rows.some((r) => idOf(r) === id)) {
      report.pass(`${label} — list finds the new type`);
    } else {
      report.fail(`${label} — list finds the new type`, "row missing");
    }
  } catch (err) {
    report.fail(`${label} — list`, `${statusOf(err)} ${errMsg(err)}`);
  }

  await expectStatus(
    `${label} — update`,
    () =>
      axios.put(
        backendURL + `/vehicleStatusType/${id}`,
        { typeName, description: "Updated by coverage-gap suite" },
        authConfig(token),
      ),
    200,
  );
  await expectStatus(
    `${label} — delete`,
    () =>
      axios.delete(
        backendURL + `/vehicleStatusType/${id}`,
        authConfig(token),
      ),
    200,
  );
};

const testBannedUserDeactivate = async () => {
  const label = "PATCH /api/admin/bannedUsers/:banUniqueId/deactivate";
  const token = adminToken();
  const key = "coverageBanUser";
  if (!usersData[key]) {
    usersData[key] = {
      fullName: "Coverage Ban Target",
      email: `coverage-ban+${runId}@test.com`,
      phoneNumber: `+25194${runId}66`,
      roleId: 1,
      OTP: 101010,
      token: null,
    };
  }

  let userUniqueId = null;
  let banUniqueId = null;
  try {
    await apiCreateUser(key);
    userUniqueId = await getUserIdByPhone(usersData[key].phoneNumber);
    if (!userUniqueId) throw new Error("ban target user not found");
    const [[role]] = await pool.query(
      `SELECT userRoleUniqueId FROM UserRole
        WHERE userUniqueId = ? AND roleId = 1
        ORDER BY userRoleId DESC LIMIT 1`,
      [userUniqueId],
    );
    if (!role?.userRoleUniqueId) throw new Error("ban target role not found");

    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
      backendURL + "/api/admin/bannedUsers",
      {
        userRoleUniqueId: role.userRoleUniqueId,
        reason: "Coverage-gap throwaway ban",
        banDuration: 1,
      },
      authConfig(token),
    ),
    });
    banUniqueId =
      res?.data?.banUniqueId ||
      res?.data?.data?.banUniqueId ||
      null;
    if (!banUniqueId) {
      const [[row]] = await pool.query(
        `SELECT banUniqueId FROM BannedUsers
          WHERE userUniqueId = ? AND isActive = TRUE
          ORDER BY banId DESC LIMIT 1`,
        [userUniqueId],
      );
      banUniqueId = row?.banUniqueId || null;
    }
    if (!banUniqueId) throw new Error("ban row was not created");
    report.pass(`${label} — throwaway ban created (${banUniqueId})`);
  } catch (err) {
    report.fail(`${label} — fixture`, `${statusOf(err) || ""} ${errMsg(err)}`);
  }

  if (banUniqueId) {
    await expectStatus(
      label,
      () =>
        axios.patch(
          backendURL + `/api/admin/bannedUsers/${banUniqueId}/deactivate`,
          {},
          authConfig(token),
        ),
      200,
    );
    try {
      const [[row]] = await pool.query(
        "SELECT isActive FROM BannedUsers WHERE banUniqueId = ?",
        [banUniqueId],
      );
      if (Number(row?.isActive) === 0) {
        report.pass("Ban row is inactive after deactivate");
      } else {
        report.fail("Ban row is inactive after deactivate", `isActive=${row?.isActive}`);
      }
    } catch (err) {
      report.fail("Ban row is inactive after deactivate", errMsg(err));
    }
  } else {
    report.skip(label, "no throwaway ban was created");
  }

  // Cleanup: remove the throwaway ban and account.
  try {
    if (banUniqueId) {
      await pool.query("DELETE FROM BannedUsers WHERE banUniqueId = ?", [
        banUniqueId,
      ]);
    }
    if (userUniqueId) {
      await pool.query(
        `UPDATE Users SET isDeleted = 1, userDeletedAt = NOW()
          WHERE userUniqueId = ?`,
        [userUniqueId],
      );
    }
  } catch {
    /* cleanup is best-effort */
  }
};

const runMiscCoverageTests = async () => {
  console.log("\n── Coverage gap: miscellaneous endpoints ──");
  await ensureUser({ userType: "shipper" });
  await testVerifyHash();
  await testAssignmentsAvailability();
  await testJobsAlongRoute();
  await testMeAccount();
  await testTableColumns();
  await testSmsSenderCrud();
  await testVehicleStatusTypeCrud();
  await testBannedUserDeactivate();
  await testCompanyVehicleOwnershipDeleteGuard();
};

const testCompanyVehicleOwnershipDeleteGuard = async () => {
  const label = "DELETE /api/company/vehicleOwnerships/:ownershipUniqueId";
  const { token, companyUniqueId } = await companyContext();
  if (!token || !companyUniqueId) {
    return report.skip(label, "no company token/companyUniqueId");
  }
  const ownershipUniqueId = require("uuid").v4();
  await expectStatus(
    label,
    () =>
      axios.delete(
        backendURL + `/api/company/vehicleOwnerships/${ownershipUniqueId}`,
        authConfig(token),
      ),
    404,
  );
};

module.exports = { runMiscCoverageTests, testCompanyVehicleOwnershipDeleteGuard };
