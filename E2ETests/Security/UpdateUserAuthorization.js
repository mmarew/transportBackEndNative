"use strict";

// CWE-639 regression coverage for PUT /api/user/updateUser/:ownerUserUniqueId.
//
// Before the fix the endpoint accepted any target id from any authenticated
// caller, and the service minted its response token from the client-supplied
// `roleId`. These tests prove that:
//   1. a non-owner (lowest-privilege shipper) cannot rename another shipper,
//      a company admin or an admin, and nothing persists;
//   2. the owner can still update their own profile;
//   3. a `roleId` in the body cannot raise the role carried by the token;
//   4. an admin can still edit another user, without changing that user's role.

const axios = require("axios");
const { backendURL, usersData, usersRoles } = require("../constants");
const { authConfig, findUserByPhone } = require("../Utils");
const { assert } = require("../Assert");
const { armExpect, disarmExpect, expectSuccess } = require("../Expect");
const { report } = require("../Reporter");

const UPDATE_PATH = (userUniqueId) => `/api/user/updateUser/${userUniqueId}`;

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

const decodeJwtPayload = (token) => {
  try {
    const payload = String(token || "").split(".")[1];
    if (!payload) return null;
    const json = Buffer.from(
      payload.replace(/-/g, "+").replace(/_/g, "/"),
      "base64",
    ).toString("utf8");
    return JSON.parse(json);
  } catch {
    return null;
  }
};

// The probe is declared to the harness so an expected 403 is reported as a
// deliberate guard check rather than as an undeclared 4xx.
const callUpdate = async ({ targetId, token, data, expectStatus }) => {
  const probe = armExpect(expectStatus, `updateUser → ${expectStatus.join("/")}`, {
    urlIncludes: "/api/user/updateUser/",
  });
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.put(
      backendURL + UPDATE_PATH(targetId),
      data,
      authConfig(token),
    ),
    });
    if (!expectStatus.includes(res.status)) {
      throw new Error(
        `expected ${expectStatus.join("/")}, got success (${res.status})`,
      );
    }
    return res.data;
  } catch (error) {
    if (!error.response) throw error;
    const status = error.response.status;
    if (!expectStatus.includes(status)) {
      throw new Error(
        `expected ${expectStatus.join("/")}, got ${status}: ${errMsg(error)}`,
      );
    }
    return error.response.data;
  } finally {
    disarmExpect(probe);
  }
};

const runUpdateUserAuthorizationTests = async () => {
  console.log(
    "\n── PUT /api/user/updateUser/:ownerUserUniqueId — authorization (CWE-639) ──",
  );

  const adminToken = usersData?.admin?.token;
  const shipperToken = usersData?.shipper?.token;
  if (!adminToken || !shipperToken) {
    report.skip("updateUser authorization", "admin or shipper token unavailable");
    return;
  }

  const lookup = (phoneNumber) =>
    findUserByPhone({ token: adminToken, phoneNumber });

  const [shipper, shipper2, companyAdmin, admin] = await Promise.all([
    lookup(usersData.shipper.phoneNumber),
    lookup(usersData.shipper2.phoneNumber),
    lookup(usersData.companyAdmin.phoneNumber),
    lookup(usersData.admin.phoneNumber),
  ]);

  const missing = [
    ["shipper", shipper],
    ["shipper2", shipper2],
    ["companyAdmin", companyAdmin],
    ["admin", admin],
  ]
    .filter(([, user]) => !user?.userUniqueId)
    .map(([name]) => name);

  if (missing.length > 0) {
    report.skip(
      "updateUser authorization",
      `could not resolve ${missing.join(", ")} via getUserByFilterDetailed`,
    );
    return;
  }

  const check = async (label, fn) => {
    try {
      const reported = await fn();
      if (reported !== false) report.pass(label);
    } catch (error) {
      report.fail(label, error);
    }
  };

  const originalShipperName = usersData.shipper.fullName;

  await check("shipper cannot rename another shipper (403)", async () => {
    await callUpdate({
      targetId: shipper2.userUniqueId,
      token: shipperToken,
      data: { fullName: "Hijacked Shipper" },
      expectStatus: [403],
    });
    const after = await lookup(usersData.shipper2.phoneNumber);
    if (after?.fullName === "Hijacked Shipper") {
      throw new Error("rejected request still changed the display name");
    }
  });

  await check("shipper cannot rename a company admin (403)", async () => {
    await callUpdate({
      targetId: companyAdmin.userUniqueId,
      token: shipperToken,
      data: { fullName: "Hijacked Company Admin" },
      expectStatus: [403],
    });
    const after = await lookup(usersData.companyAdmin.phoneNumber);
    if (after?.fullName === "Hijacked Company Admin") {
      throw new Error("rejected request still changed the display name");
    }
  });

  await check("shipper cannot rename an admin (403)", async () => {
    await callUpdate({
      targetId: admin.userUniqueId,
      token: shipperToken,
      data: { fullName: "Hijacked Admin" },
      expectStatus: [403],
    });
    const after = await lookup(usersData.admin.phoneNumber);
    if (after?.fullName === "Hijacked Admin") {
      throw new Error("rejected request still changed the display name");
    }
  });

  await check("owner can update own profile (200)", async () => {
    const name = `E2E Shipper ${Date.now()}`;
    await callUpdate({
      targetId: shipper.userUniqueId,
      token: shipperToken,
      data: { fullName: name },
      expectStatus: [200],
    });
    const after = await lookup(usersData.shipper.phoneNumber);
    if (after?.fullName !== name) {
      throw new Error(`own update did not persist (stored: ${after?.fullName})`);
    }
  });

  await check("roleId in body cannot raise the caller's token role", async () => {
    const res = await callUpdate({
      targetId: shipper.userUniqueId,
      token: shipperToken,
      data: {
        fullName: "Role Escalation Probe",
        roleId: usersRoles.adminRoleId,
        statusId: 1,
      },
      expectStatus: [200],
    });
    // createJWT nests the claims under `data`.
    const tokenRoleId = Number(decodeJwtPayload(res?.token)?.data?.roleId);
    if (!Number.isInteger(tokenRoleId)) {
      report.skip(
        "roleId in body cannot raise the caller's token role",
        "no token in the response (phone unverified)",
      );
      return false;
    }
    if (tokenRoleId !== usersRoles.shipperRoleId) {
      throw new Error(
        `token roleId is ${tokenRoleId}, expected ${usersRoles.shipperRoleId}`,
      );
    }
  });

  await check(
    "admin can update another user without changing their role (200)",
    async () => {
      const name = `Admin Edited ${Date.now()}`;
      const res = await callUpdate({
        targetId: shipper.userUniqueId,
        token: adminToken,
        data: { fullName: name, roleId: usersRoles.supperAdminRoleId },
        expectStatus: [200],
      });
      const after = await lookup(usersData.shipper.phoneNumber);
      if (after?.fullName !== name) {
        throw new Error(`admin update did not persist (stored: ${after?.fullName})`);
      }
      const tokenRoleId = Number(decodeJwtPayload(res?.token)?.data?.roleId);
      if (Number.isInteger(tokenRoleId) && tokenRoleId !== usersRoles.shipperRoleId) {
        throw new Error(
          `target token roleId is ${tokenRoleId}, expected ${usersRoles.shipperRoleId}`,
        );
      }
    },
  );

  // Leave the canonical shipper account as the suite found it.
  try {
    await callUpdate({
      targetId: shipper.userUniqueId,
      token: adminToken,
      data: { fullName: originalShipperName },
      expectStatus: [200],
    });
  } catch (error) {
    report.skip("updateUser authorization cleanup", errMsg(error));
  }
};

module.exports = { runUpdateUserAuthorizationTests };
