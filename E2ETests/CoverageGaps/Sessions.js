"use strict";

const { expectSuccess } = require("../Expect");
// Coverage-gap tests for server-side session management:
//   GET    /api/user/sessions
//   DELETE /api/user/sessions/:sessionUniqueId
//   DELETE /api/user/sessions?keepCurrent=true
//   POST   /api/user/logout
//   DELETE /api/admin/users/:userUniqueId/sessions
//
// A throwaway user is provisioned for this suite so the canonical E2E tokens
// are never revoked. Each OTP verification mints an independent session, which
// gives the suite two real devices to list and revoke.

const {
  axios,
  backendURL,
  usersData,
  authConfig,
  report,
  errMsg,
  statusOf,
  getUserIdByPhone,
  adminToken,
  pool,
} = require("./helpers");
const { runId } = require("../constants");
const {
  apiCreateUser,
  apiVerifyUserByOTP,
} = require("../Auth/authApi");

const USER_KEY = "coverageSessionUser";

const provisionThrowaway = async () => {
  if (!usersData[USER_KEY]) {
    usersData[USER_KEY] = {
      fullName: "Coverage Session User",
      email: `coverage-session+${runId}@test.com`,
      phoneNumber: `+25195${runId}77`,
      roleId: 1,
      OTP: 101010,
      token: null,
    };
  }
  await apiCreateUser(USER_KEY);
  const first = await apiVerifyUserByOTP(USER_KEY);
  const userUniqueId = await getUserIdByPhone(usersData[USER_KEY].phoneNumber);
  const second = await apiVerifyUserByOTP(USER_KEY);
  return {
    userUniqueId,
    tokenA: first.token,
    tokenB: second.token,
  };
};

const listSessions = async (token, label) => {
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
    backendURL + "/api/user/sessions",
    authConfig(token),
  ),
    });
  const data = res?.data?.data;
  if (!Array.isArray(data?.sessions)) {
    throw new Error(`${label}: sessions payload missing`);
  }
  return data;
};

const expectUnauthorized = async (token, label) => {
  try {
    await axios.get(backendURL + "/api/user/sessions", authConfig(token));
    report.fail(label, "expected 401, request succeeded");
  } catch (err) {
    if (statusOf(err) === 401) {
      report.guard(label, 401);
    } else {
      report.fail(label, `expected 401, got ${statusOf(err)} (${errMsg(err)})`);
    }
  }
};

const runSessionCoverageTests = async () => {
  console.log("\n── Coverage gap: server-side sessions ──");
  let ctx;
  try {
    ctx = await provisionThrowaway();
  } catch (err) {
    report.fail("Provision throwaway session user", errMsg(err));
    return;
  }
  const { userUniqueId, tokenA, tokenB } = ctx;
  if (!userUniqueId || !tokenA || !tokenB) {
    report.fail(
      "Provision throwaway session user",
      "missing user id or one of the two session tokens",
    );
    return;
  }
  report.pass(`Throwaway session user provisioned (${userUniqueId})`);

  // 1) List active devices — both verifications must appear, one marked current.
  let sessions;
  try {
    const data = await listSessions(tokenB, "GET /api/user/sessions");
    sessions = data.sessions;
    const current = sessions.filter((s) => s.current);
    if (sessions.length >= 2 && current.length === 1) {
      report.pass(
        `GET /api/user/sessions — ${sessions.length} session(s), current=${data.currentSessionUniqueId}`,
      );
    } else {
      report.fail(
        "GET /api/user/sessions",
        `expected >=2 sessions and exactly one current, got ${sessions.length}/${current.length}`,
      );
    }
  } catch (err) {
    report.fail("GET /api/user/sessions", errMsg(err));
  }

  // 2) Revoke a non-current device; that token must now be rejected.
  const other = (sessions || []).find((s) => !s.current);
  if (other) {
    try {
      const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.delete(
        backendURL + `/api/user/sessions/${other.sessionUniqueId}`,
        authConfig(tokenB),
      ),
    });
      if (res.status === 200) {
        report.pass(
          `DELETE /api/user/sessions/:sessionUniqueId — revoked ${other.sessionUniqueId}`,
        );
      } else {
        report.fail(
          "DELETE /api/user/sessions/:sessionUniqueId",
          `expected 200, got ${res.status}`,
        );
      }
      await expectUnauthorized(
        tokenA,
        "Revoked non-current session token is refused",
      );
    } catch (err) {
      report.fail(
        "DELETE /api/user/sessions/:sessionUniqueId",
        `${statusOf(err)} ${errMsg(err)}`,
      );
    }
  } else {
    report.skip(
      "DELETE /api/user/sessions/:sessionUniqueId",
      "no non-current session found",
    );
  }

  // 3) Revoke all but the current session. Mint a third device first so the
  // sweep has something to revoke (step 2 already removed the only other one).
  let tokenC = null;
  try {
    tokenC = (await apiVerifyUserByOTP(USER_KEY)).token;
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.delete(
      backendURL + "/api/user/sessions?keepCurrent=true",
      authConfig(tokenB),
    ),
    });
    const data = res?.data?.data;
    if (
      res.status === 200 &&
      data?.keptCurrent === true &&
      Number(data?.revokedCount) >= 1
    ) {
      report.pass(
        `DELETE /api/user/sessions?keepCurrent=true — revoked ${data.revokedCount}`,
      );
    } else {
      report.fail(
        "DELETE /api/user/sessions?keepCurrent=true",
        `unexpected payload: ${JSON.stringify(data).slice(0, 160)}`,
      );
    }
    if (tokenC) {
      await expectUnauthorized(
        tokenC,
        "Revoked-by-sweep session token is refused",
      );
    }
    // The kept session must still work.
    await listSessions(tokenB, "Kept-current session still works");
    report.pass("Kept-current session still works");
  } catch (err) {
    report.fail(
      "DELETE /api/user/sessions?keepCurrent=true",
      `${statusOf(err)} ${errMsg(err)}`,
    );
  }

  // 4) Admin force-sign-out for the throwaway user; the kept token dies.
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.delete(
      backendURL + `/api/admin/users/${userUniqueId}/sessions`,
      authConfig(adminToken()),
    ),
    });
    const data = res?.data?.data;
    if (res.status === 200 && data?.userUniqueId === userUniqueId) {
      report.pass(
        `DELETE /api/admin/users/:userUniqueId/sessions — revoked ${data.revokedCount}`,
      );
    } else {
      report.fail(
        "DELETE /api/admin/users/:userUniqueId/sessions",
        `unexpected payload: ${JSON.stringify(data).slice(0, 160)}`,
      );
    }
    await expectUnauthorized(
      tokenB,
      "Admin-revoked session token is refused",
    );
  } catch (err) {
    report.fail(
      "DELETE /api/admin/users/:userUniqueId/sessions",
      `${statusOf(err)} ${errMsg(err)}`,
    );
  }

  // 5) Logout is idempotent and revokes the current session.
  try {
    const verified = await apiVerifyUserByOTP(USER_KEY);
    const tokenC = verified.token;
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
      backendURL + "/api/user/logout",
      {},
      authConfig(tokenC),
    ),
    });
    if (res.status === 200) {
      report.pass("POST /api/user/logout — 200");
    } else {
      report.fail("POST /api/user/logout", `expected 200, got ${res.status}`);
    }
    await expectUnauthorized(tokenC, "Logged-out session token is refused");
  } catch (err) {
    report.fail("POST /api/user/logout", `${statusOf(err)} ${errMsg(err)}`);
  }

  // 6) Logout with a garbage token still succeeds (idempotent).
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
      backendURL + "/api/user/logout",
      {},
      authConfig("not-a-real-token"),
    ),
    });
    if (res.status === 200) {
      report.pass("POST /api/user/logout — invalid token still 200");
    } else {
      report.fail(
        "POST /api/user/logout — invalid token",
        `expected 200, got ${res.status}`,
      );
    }
  } catch (err) {
    report.fail(
      "POST /api/user/logout — invalid token",
      `${statusOf(err)} ${errMsg(err)}`,
    );
  }

  // Best-effort cleanup: soft-delete the throwaway account so it does not
  // linger in the local test DB.
  try {
    await pool.query(
      `UPDATE Users SET isDeleted = 1, userDeletedAt = NOW()
        WHERE userUniqueId = ?`,
      [userUniqueId],
    );
  } catch {
    /* cleanup is best-effort */
  }
};

module.exports = { runSessionCoverageTests };
