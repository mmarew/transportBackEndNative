// CRUD for banned users
// Admin manually bans, reads, updates, deactivates bans

const axios = require("axios");
const { backendURL, usersData } = require("../constants");
const { authConfig } = require("../Utils");
const { assert } = require("../Assert");
const { expectSuccess } = require("../Expect");
const { report } = require("../Reporter");
const { apiVerifyUserByOTP } = require("../Auth/authApi");

const BASE_URL = "/api/admin/bannedUsers";
const bans = { data: null };

// Resolve a ban target from its own live token. We intentionally use a
// throwaway canonical user (shipper2) instead of the main driver so a ban does
// not disturb the journey/status state later phases rely on.
const resolveBanTarget = async (targetType) => {
  const target = usersData?.[targetType];
  if (!target?.token) return null;

  try {
    const res = await axios.get(
      backendURL + "/me/account",
      authConfig(target.token),
    );
    // ServerResponder returns the payload at the top level (no `data` wrapper)
    // for account endpoints, so accept both shapes.
    const data = res.data?.data ?? res.data;
    const userData = data?.userData;
    const userRoleUniqueId =
      userData?.userRoleUniqueId || userData?.userRole?.userRoleUniqueId;
    return {
      type: targetType,
      userRoleUniqueId,
      phoneNumber: target.phoneNumber,
      roleId: target.roleId,
      // The account-status endpoint already reports the effective status (1 for
      // a healthy shipper), which is what an unban should restore.
      statusId: data?.status ?? userData?.statusId ?? 1,
    };
  } catch (error) {
    console.warn(
      `⚠️  Could not resolve ban target ${targetType}:`,
      error.response?.data?.error || error.message,
    );
    return null;
  }
};

// ── GET banned users ──────────────────────────────────────────────────────────
const testGetBannedUsers = async ({ user } = {}) => {
  try {
    const token = user?.token;
    if (!token) throw new Error("token not found");

    const result = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(backendURL + BASE_URL, {
      headers: { Authorization: "Bearer " + token },
    }),
    });
   
    //save bans data to variable for use in other tests
    bans.data = result.data.data;
    return result.data;
  } catch (error) {
    console.error(
      "❌ testGetBannedUsers:",
      error.response?.data?.error || error.message,
    );
    throw error;
  }
};

// ── CREATE ban (manual) ───────────────────────────────────────────────────────
const testBanUser = async ({ user, userRoleUniqueId }) => {
  try {
    const token = user?.token;
    if (!token) throw new Error("token not found");

    // Get userRoleUniqueId from driver's accountData if not provided
    let targetUserRoleUniqueId = userRoleUniqueId;

    if (!targetUserRoleUniqueId) {
      // Try to get it from driver's account data
      const driverData = usersData?.driver?.accountData;

      if (driverData?.userData?.userRoleUniqueId) {
        targetUserRoleUniqueId = driverData.userData.userRoleUniqueId;
        console.log(
          "📋 Using driver's userRoleUniqueId from accountData:",
          targetUserRoleUniqueId,
        );
      } else if (driverData?.userRoleData?.userRoleUniqueId) {
        targetUserRoleUniqueId = driverData.userRoleData.userRoleUniqueId;
        console.log(
          "📋 Using driver's userRoleUniqueId from userRoleData:",
          targetUserRoleUniqueId,
        );
      } else {
        console.warn(
          "⚠️  Could not find userRoleUniqueId in driver accountData:",
          JSON.stringify(driverData, null, 2),
        );
        throw new Error(
          "userRoleUniqueId is required - not found in driver accountData",
        );
      }
    }

    const payload = {
      userRoleUniqueId: targetUserRoleUniqueId,
      reason: "Manual ban issued during E2E test — repeated policy violations.",
      banDuration: 7,
    };

    const result = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(backendURL + BASE_URL, payload, {
      headers: { Authorization: "Bearer " + token },
    }),
    });
    console.log(
      "✅ User banned:",
      result.data.data?.banUniqueId || result.data.banUniqueId,
    );
    return result.data;
  } catch (error) {
    console.error(
      "❌ testBanUser:",
      error.response?.data?.error || error.message,
    );
    if (error.response?.data) {
      console.error(
        "Response data:",
        JSON.stringify(error.response.data, null, 2),
      );
    }
    throw error;
  }
};

// ── UPDATE ban ────────────────────────────────────────────────────────────────
const testUpdateBan = async ({ user, banUniqueId }) => {
  try {
    const token = user?.token;
    if (!token) throw new Error("token not found");

    const id = banUniqueId || bans.data?.[0]?.banUniqueId;
    if (!id) throw new Error("No banUniqueId found to update");

    const payload = {
      reason:
        "Updated ban reason — additional violations discovered during review.",
    };

    const result = await expectSuccess({
      label: "request succeeded",
      run: () => axios.put(backendURL + BASE_URL + "/" + id, payload, {
      headers: { Authorization: "Bearer " + token },
    }),
    });
    console.log("✅ Ban updated:", id);
    return result.data;
  } catch (error) {
    console.error(
      "❌ testUpdateBan:",
      error.response?.data?.error || error.message,
    );
    throw error;
  }
};

// ── DEACTIVATE ban ────────────────────────────────────────────────────────────
const testDeactivateBan = async ({ user, banUniqueId }) => {
  try {
    const token = user?.token;
    if (!token) throw new Error("token not found");

    const id = banUniqueId || bans.data?.[0]?.banUniqueId;
    if (!id) throw new Error("No banUniqueId found to deactivate");

    const result = await expectSuccess({
      label: "request succeeded",
      run: () => axios.patch(
      backendURL + BASE_URL + "/" + id + "/deactivate",
      {},
      { headers: { Authorization: "Bearer " + token } },
    ),
    });
    console.log("✅ Ban deactivated:", id);
    return result.data;
  } catch (error) {
    console.error(
      "❌ testDeactivateBan:",
      error.response?.data?.error || error.message,
    );
    throw error;
  }
};

// ── UNBAN user (delete) ───────────────────────────────────────────────────────
// The controller reads query params (not a body), so banUniqueId + the identity
// and target status are all sent in the URL.
const testUnbanUser = async ({
  user,
  banUniqueId,
  phoneNumber,
  roleId,
  newStatusId,
} = {}) => {
  try {
    const token = user?.token;
    if (!token) throw new Error("token not found");

    const id = banUniqueId || bans.data?.[0]?.banUniqueId;
    if (!id) throw new Error("No banUniqueId found to unban");

    const result = await expectSuccess({
      label: "request succeeded",
      run: () => axios.delete(backendURL + BASE_URL, {
      headers: { Authorization: "Bearer " + token },
      params: { banUniqueId: id, phoneNumber, roleId, newStatusId },
    }),
    });
    console.log("✅ User unbanned:", id);
    return result.data;
  } catch (error) {
    console.error(
      "❌ testUnbanUser:",
      error.response?.data?.error || error.message,
    );
    throw error;
  }
};

// ── Full workflow ─────────────────────────────────────────────────────────────
const testBanWorkflow = async ({
  user = usersData.admin,
  userRoleUniqueId = undefined,
  targetType = "shipper2",
} = {}) => {
  console.log("\n── Ban Workflow ──");

  // Prefer a throwaway canonical user (shipper2) so banning does not disturb
  // the main driver's journey state. Fall back to the driver only if no
  // standalone target is available.
  let target = await resolveBanTarget(targetType);
  if (!target) {
    const driver = usersData?.driver;
    const driverRole = driver?.accountData?.userData;
    target = {
      type: "driver",
      userRoleUniqueId: driverRole?.userRoleUniqueId,
      phoneNumber: driver?.phoneNumber,
      roleId: driver?.roleId,
      statusId: driver?.accountData?.status ?? 1,
    };
  }

  const targetUserRoleUniqueId = userRoleUniqueId || target?.userRoleUniqueId;
  if (!targetUserRoleUniqueId) {
    report.skip(
      "AUTHZ ban/session invalidation",
      "no target userRoleUniqueId available",
    );
    return { skipped: true };
  }

  const restoreStatusId =
    !target.statusId || Number(target.statusId) === 6
      ? 1
      : Number(target.statusId);

  // GET (existing bans)
  await testGetBannedUsers({ user, actionsAfter: "initial fetch" });

  // CREATE
  const banResult = await testBanUser({
    user,
    userRoleUniqueId: targetUserRoleUniqueId,
  });
  const banUniqueId = banResult?.banUniqueId || banResult?.data?.banUniqueId;

  if (!banUniqueId) {
    console.warn("⚠️  No banUniqueId returned - cannot continue ban workflow");
    return { skipped: true };
  }

  // ── CWE-613 regression: a ban must invalidate the already-issued JWT and
  // stop OTP verification, not merely the next login. ────────────────────────
  if (usersData?.[target.type]?.token) {
    const oldTokenProbe = await axios.get(backendURL + "/me/account", {
      ...authConfig(usersData[target.type].token),
      validateStatus: () => true,
    });
    if ([401, 403].includes(oldTokenProbe.status)) {
      report.guard(
        "AUTHZ ban/session invalidation — pre-ban JWT rejected",
        oldTokenProbe.status,
      );
    } else {
      report.fail(
        "AUTHZ ban/session invalidation — pre-ban JWT still accepted",
        `status ${oldTokenProbe.status}`,
      );
    }
  }

  const blockedOtp = await axios.post(
    backendURL + "/api/user/verifyUserByOTP",
    {
      phoneNumber: target.phoneNumber,
      OTP: usersData?.[target.type]?.OTP ?? 101010,
      roleId: target.roleId,
    },
    { validateStatus: () => true },
  );
  if ([401, 403].includes(blockedOtp.status)) {
    report.guard(
      "AUTHZ ban/session invalidation — OTP verification refused",
      blockedOtp.status,
    );
  } else {
    report.fail(
      "AUTHZ ban/session invalidation — banned account obtained a session",
      `status ${blockedOtp.status}`,
    );
  }

  //get banned user after ban
  await testGetBannedUsers({ user, actionsAfter: "after ban" });
  // UPDATE
  await testUpdateBan({ user, banUniqueId });

  // GET banned user (after update of ban)
  await testGetBannedUsers({ user, actionsAfter: "after update" });

  // DEACTIVATE exercises the deactivate endpoint and lifts the active flag.
  await testDeactivateBan({ user, banUniqueId });

  // Restore the pre-ban role status (deactivate alone leaves statusId=6).
  await testUnbanUser({
    user,
    banUniqueId,
    phoneNumber: target.phoneNumber,
    roleId: target.roleId,
    newStatusId: restoreStatusId,
  });

  // Post-unban: a fresh OTP login must succeed and the new token must work.
  try {
    await apiVerifyUserByOTP(target.type);
    const freshTokenProbe = await axios.get(
      backendURL + "/me/account",
      authConfig(usersData[target.type].token),
    );
    if (freshTokenProbe.status === 200) {
      report.pass(
        "AUTHZ ban/session invalidation — OTP + fresh token work after unban",
      );
    } else {
      report.fail(
        "AUTHZ ban/session invalidation — fresh token rejected after unban",
        `status ${freshTokenProbe.status}`,
      );
    }
  } catch (error) {
    report.fail(
      "AUTHZ ban/session invalidation — re-login after unban failed",
      error.response?.data?.error || error.message,
    );
  }

  console.log("── Ban Workflow complete ──\n");
  return { banUniqueId };
};

module.exports = {
  testBanWorkflow,
  testGetBannedUsers,
  testBanUser,
  testUpdateBan,
  testDeactivateBan,
  testUnbanUser,
};
