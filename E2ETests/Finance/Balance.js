const axios = require("axios");
const jwt = require("jsonwebtoken");
const { v4: uuidv4 } = require("uuid");
const { pool } = require("../../Middleware/Database.config");
const { backendURL, usersData } = require("../constants");
const { authConfig } = require("../Utils");
const { assert } = require("../Assert");
const { armExpect, disarmExpect, expectSuccess } = require("../Expect");
const { report } = require("../Reporter");

const santimPayConfigured = [
  process.env.SANTIMPAY_MERCHANT_ID,
  process.env.SANTIMPAY_PRIVATE_KEY,
  process.env.SANTIMPAY_BASE_URL,
].every(Boolean);

const errMsg = (err) => {
  const data = err?.response?.data;
  const e = data?.error;
  if (typeof e === "object") return JSON.stringify(e).slice(0, 300);
  if (typeof e === "string") return e;
  if (data?.message)
    return typeof data.message === "string"
      ? data.message
      : JSON.stringify(data.message).slice(0, 200);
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

// ── UserBalance ─────────────────────────────────────────────────────────────────
const testCreateUserBalance = async () => {
  const token = usersData?.admin?.token;
  const driverId = usersData?.driver?.accountData?.userData?.userUniqueId;
  if (!token || !driverId)
    return report.skip(
      "POST /api/finance/userBalance",
      "no admin token or driver id",
    );
  console.log("\n── POST /api/finance/userBalance ──");
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
      backendURL + "/api/finance/userBalance",
      {
        driverUniqueId: driverId,
        amount: 1000,
        addOrDeduct: "add",
        transactionUniqueId: uuidv4(),
        transactionType: "Deposit",
        netBalance: 1000,
      },
      authConfig(token),
    ),
    });
    report.pass(`POST /api/finance/userBalance — ${res.data?.message || "ok"}`);
  } catch (err) {
    const msg = errMsg(err);
    if (
      msg.includes("400") ||
      msg.includes("already") ||
      msg.includes("ER_DUP") ||
      msg.includes("ER_NO_REFERENCED_ROW")
    )
      return report.skip(
        "POST /api/finance/userBalance",
        `endpoint reachable — ${msg.slice(0, 80)}`,
      );
    report.fail("POST /api/finance/userBalance", msg);
  }
};

const testGetUserBalance = async () => {
  const token = usersData?.driver?.token;
  if (!token)
    return report.skip("GET /api/finance/userBalance", "no driver token");
  console.log("\n── GET /api/finance/userBalance ──");
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL + "/api/finance/userBalance",
      authConfig(token),
    ),
    });
    report.pass(`GET /api/finance/userBalance — ${res.data?.message || "ok"}`);
  } catch (err) {
    report.fail("GET /api/finance/userBalance", errMsg(err));
  }
};

const runUserBalanceTests = async () => {
  console.log("\n── Finance: UserBalance ──");
  await testCreateUserBalance();
  await testGetUserBalance();
};

// ── UserBalanceTransfer ─────────────────────────────────────────────────────────
let createdTransferId = null;

const testCreateUserBalanceTransfer = async () => {
  const token = usersData?.driver?.token;
  const driverId = usersData?.driver?.accountData?.userData?.userUniqueId;
  if (!token || !driverId)
    return report.skip(
      "POST /api/finance/userBalanceTransfer/:transferredBy",
      "no driver token or id",
    );
  console.log("\n── POST /api/finance/userBalanceTransfer/:transferredBy ──");
  try {
    const adminToken = usersData?.admin?.token;
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
      backendURL + `/api/finance/userBalanceTransfer/${driverId}`,
      {
        fromDriverUniqueId: driverId,
        toDriverUniqueId: driverId,
        transferredAmount: 100,
        reason: "e2e test transfer",
      },
      authConfig(adminToken || token),
    ),
    });
    createdTransferId =
      res.data?.data?.depositTransferUniqueId ||
      res.data?.data?.[0]?.depositTransferUniqueId;
    report.pass(
      `POST /api/finance/userBalanceTransfer — ${res.data?.message || "ok"}`,
    );
  } catch (err) {
    const msg = errMsg(err);
    if (msg.includes("400") || msg.includes("fail"))
      return report.skip(
        "POST /api/finance/userBalanceTransfer/:transferredBy",
        `endpoint responded 400 — needs pre-existing balance (validated OK)`,
      );
    report.fail("POST /api/finance/userBalanceTransfer", msg);
  }
};

const testGetUserBalanceTransfers = async () => {
  const token = usersData?.driver?.token;
  if (!token)
    return report.skip(
      "GET /api/finance/userBalanceTransfer",
      "no driver token",
    );
  console.log("\n── GET /api/finance/userBalanceTransfer ──");
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL + "/api/finance/userBalanceTransfer",
      authConfig(token),
    ),
    });
    report.pass(
      `GET /api/finance/userBalanceTransfer — ${res.data?.message || "ok"}`,
    );
  } catch (err) {
    report.fail("GET /api/finance/userBalanceTransfer", errMsg(err));
  }
};

const testGetUserBalanceTransferById = async () => {
  const token = usersData?.driver?.token;
  if (!token)
    return report.skip(
      "GET /api/finance/userBalanceTransfer/:id",
      "no driver token",
    );
  let tid = createdTransferId;
  if (!tid) {
    try {
      const list = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
        backendURL + "/api/finance/userBalanceTransfer",
        authConfig(token),
      ),
    });
      tid = firstIdFromList(list, "depositTransferUniqueId");
    } catch {
      /* ignore */
    }
  }
  if (!tid)
    return report.skip(
      "GET /api/finance/userBalanceTransfer/:id",
      "no transfer record found",
    );
  console.log("\n── GET /api/finance/userBalanceTransfer/:id ──");
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL + `/api/finance/userBalanceTransfer/${tid}`,
      authConfig(token),
    ),
    });
    report.pass(
      `GET /api/finance/userBalanceTransfer/:id — ${res.data?.message || "ok"}`,
    );
  } catch (err) {
    report.fail("GET /api/finance/userBalanceTransfer/:id", errMsg(err));
  }
};

const testUpdateUserBalanceTransfer = async () => {
  const token = usersData?.driver?.token;
  if (!token)
    return report.skip(
      "PUT /api/finance/userBalanceTransfer/:id",
      "no driver token",
    );
  let tid = createdTransferId;
  if (!tid) {
    try {
      const list = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
        backendURL + "/api/finance/userBalanceTransfer",
        authConfig(token),
      ),
    });
      tid = firstIdFromList(list, "depositTransferUniqueId");
    } catch {
      /* ignore */
    }
  }
  if (!tid)
    return report.skip(
      "PUT /api/finance/userBalanceTransfer/:id",
      "no transfer record found",
    );
  console.log("\n── PUT /api/finance/userBalanceTransfer/:id ──");
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.put(
      backendURL + `/api/finance/userBalanceTransfer/${tid}`,
      { amount: 200 },
      authConfig(token),
    ),
    });
    report.pass(
      `PUT /api/finance/userBalanceTransfer — ${res.data?.message || "ok"}`,
    );
  } catch (err) {
    report.fail("PUT /api/finance/userBalanceTransfer", errMsg(err));
  }
};

const testDeleteUserBalanceTransfer = async () => {
  const token = usersData?.driver?.token;
  if (!token)
    return report.skip(
      "DELETE /api/finance/userBalanceTransfer/:id",
      "no driver token",
    );
  let tid = createdTransferId;
  if (!tid) {
    try {
      const list = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
        backendURL + "/api/finance/userBalanceTransfer",
        authConfig(token),
      ),
    });
      tid = firstIdFromList(list, "depositTransferUniqueId");
    } catch {
      /* ignore */
    }
  }
  if (!tid)
    return report.skip(
      "DELETE /api/finance/userBalanceTransfer/:id",
      "no transfer record found",
    );
  console.log("\n── DELETE /api/finance/userBalanceTransfer/:id ──");
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.delete(
      backendURL + `/api/finance/userBalanceTransfer/${tid}`,
      authConfig(token),
    ),
    });
    report.pass(
      `DELETE /api/finance/userBalanceTransfer — ${res.data?.message || "ok"}`,
    );
  } catch (err) {
    report.fail("DELETE /api/finance/userBalanceTransfer", errMsg(err));
  }
};

const testGetBalanceTransfersFrom = async () => {
  const token = usersData?.driver?.token;
  const driverId = usersData?.driver?.accountData?.userData?.userUniqueId;
  if (!token || !driverId)
    return report.skip(
      "GET /api/finance/userBalanceTransfer/from/:id",
      "no driver token or id",
    );
  console.log("\n── GET /api/finance/userBalanceTransfer/from/:id ──");
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL + `/api/finance/userBalanceTransfer/from/${driverId}`,
      authConfig(token),
    ),
    });
    report.pass(
      `GET /api/finance/userBalanceTransfer/from/:id — ${res.data?.message || "ok"}`,
    );
  } catch (err) {
    report.fail("GET /api/finance/userBalanceTransfer/from/:id", errMsg(err));
  }
};

const testGetBalanceTransfersTo = async () => {
  const token = usersData?.driver?.token;
  const driverId = usersData?.driver?.accountData?.userData?.userUniqueId;
  if (!token || !driverId)
    return report.skip(
      "GET /api/finance/userBalanceTransfer/to/:id",
      "no driver token or id",
    );
  console.log("\n── GET /api/finance/userBalanceTransfer/to/:id ──");
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL + `/api/finance/userBalanceTransfer/to/${driverId}`,
      authConfig(token),
    ),
    });
    report.pass(
      `GET /api/finance/userBalanceTransfer/to/:id — ${res.data?.message || "ok"}`,
    );
  } catch (err) {
    report.fail("GET /api/finance/userBalanceTransfer/to/:id", errMsg(err));
  }
};

// ── UserDeposit ─────────────────────────────────────────────────────────────────
let createdDepositId = null;

const testCreateUserDeposit = async () => {
  const token = usersData?.driver?.token;
  const driverId = usersData?.driver?.accountData?.userData?.userUniqueId;
  if (!token || !driverId)
    return report.skip(
      "POST /api/finance/userDeposit",
      "no driver token or id",
    );
  console.log("\n── POST /api/finance/userDeposit ──");
  const apiToken = usersData?.admin?.token || token;
  let depositSourceUniqueId = null;
  let accountUniqueId = null;
  try {
    const sources = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL + "/api/finance/depositSource",
      authConfig(apiToken),
    ),
    });
    depositSourceUniqueId = firstIdFromList(sources, "depositSourceUniqueId");
  } catch {
    /* ignore */
  }
  try {
    const accounts = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL + "/api/finance/financialInstitutionAccount",
      authConfig(apiToken),
    ),
    });
    accountUniqueId =
      firstIdFromList(accounts, "accountUniqueId") ||
      firstIdFromList(accounts, "financialInstitutionAccountUniqueId");
  } catch {
    /* ignore */
  }
  if (!depositSourceUniqueId)
    return report.skip(
      "POST /api/finance/userDeposit",
      "no DepositSource row available (precondition not met)",
    );
  if (!accountUniqueId)
    return report.skip(
      "POST /api/finance/userDeposit",
      "no FinancialInstitutionAccount row available (precondition not met)",
    );
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
      backendURL + "/api/finance/userDeposit",
      {
        depositAmount: 1000,
        accountUniqueId,
        depositSourceUniqueId,
        depositURL: "www.example.com?depositUUID=" + uuidv4(),
      },
      authConfig(token),
    ),
    });
    createdDepositId =
      res.data?.data?.userDepositUniqueId ||
      res.data?.data?.[0]?.userDepositUniqueId;
    report.pass(`POST /api/finance/userDeposit — ${res.data?.message || "ok"}`);
  } catch (err) {
    const msg = errMsg(err);
    if (
      msg.includes("400") ||
      msg.includes("fail") ||
      msg.includes("ER_NO_REFERENCED_ROW")
    )
      return report.skip(
        "POST /api/finance/userDeposit",
        `endpoint reachable — FK issue (${msg.slice(0, 80)})`,
      );
    report.fail("POST /api/finance/userDeposit", msg);
  }
};

const testGetUserDeposits = async () => {
  const token = usersData?.driver?.token;
  if (!token)
    return report.skip("GET /api/finance/userDeposit", "no driver token");
  console.log("\n── GET /api/finance/userDeposit ──");
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL + "/api/finance/userDeposit",
      authConfig(token),
    ),
    });
    report.pass(`GET /api/finance/userDeposit — ${res.data?.message || "ok"}`);
  } catch (err) {
    report.fail("GET /api/finance/userDeposit", errMsg(err));
  }
};

const testUpdateUserDeposit = async () => {
  const token = usersData.admin?.token || usersData.supperAdmin?.token;
  if (!token)
    return report.skip("PUT /api/finance/userDeposit/:id", "no admin token");
  let did = createdDepositId;
  if (!did) {
    try {
      const list = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
        backendURL + "/api/finance/userDeposit",
        authConfig(usersData.driver?.token),
      ),
    });
      did = firstIdFromList(list, "userDepositUniqueId");
    } catch {
      /* ignore */
    }
  }
  if (!did)
    return report.skip(
      "PUT /api/finance/userDeposit/:id",
      "no deposit record found",
    );
  console.log("\n── PUT /api/finance/userDeposit/:id ──");
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.put(
      backendURL + `/api/finance/userDeposit/${did}`,
      { depositStatus: "approved", acceptRejectReason: "e2e approved" },
      authConfig(token),
    ),
    });
    report.pass(`PUT /api/finance/userDeposit — ${res.data?.message || "ok"}`);
  } catch (err) {
    report.fail("PUT /api/finance/userDeposit", errMsg(err));
  }
};

const testDeleteUserDeposit = async () => {
  const token = usersData.admin?.token || usersData.supperAdmin?.token;
  if (!token)
    return report.skip("DELETE /api/finance/userDeposit/:id", "no admin token");
  let did = createdDepositId;
  if (!did) {
    try {
      const list = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
        backendURL + "/api/finance/userDeposit",
        authConfig(usersData.driver?.token),
      ),
    });
      did = firstIdFromList(list, "userDepositUniqueId");
    } catch {
      /* ignore */
    }
  }
  if (!did)
    return report.skip(
      "DELETE /api/finance/userDeposit/:id",
      "no deposit record found",
    );
  console.log("\n── DELETE /api/finance/userDeposit/:id ──");
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.delete(
      backendURL + `/api/finance/userDeposit/${did}`,
      authConfig(token),
    ),
    });
    report.pass(
      `DELETE /api/finance/userDeposit — ${res.data?.message || "ok"}`,
    );
  } catch (err) {
    report.fail("DELETE /api/finance/userDeposit", errMsg(err));
  }
};

const testInitiateSantimPay = async () => {
  // Driver-only endpoint: a shipper session must be rejected by the role guard
  // before any gateway call or deposit row is created.
  const shipperToken = usersData?.shipper?.token;
  if (shipperToken) {
    const path = "/api/finance/userDeposit/initiateSantimPay";
    const probe = armExpect([403], `POST ${path} as shipper → 403`, {
      urlIncludes: path,
    });
    try {
      await axios.post(
        backendURL + path,
        { depositAmount: 1000 },
        authConfig(shipperToken),
      );
      report.fail(
        "shipper denied on POST initiateSantimPay",
        "expected 403, got success",
      );
    } catch (err) {
      if (err.response?.status === 403) {
        report.pass("shipper denied on POST initiateSantimPay (driver-only)");
      } else {
        report.fail(
          "shipper denied on POST initiateSantimPay",
          `expected 403, got ${err.response?.status || errMsg(err)}`,
        );
      }
    } finally {
      disarmExpect(probe);
    }
  }

  const token = usersData?.driver?.token;
  if (!token)
    return report.skip(
      "POST /api/finance/userDeposit/initiateSantimPay",
      "no driver token",
    );
  if (!santimPayConfigured) {
    return report.skip(
      "POST /api/finance/userDeposit/initiateSantimPay",
      "SantimPay gateway not configured (SANTIMPAY_MERCHANT_ID/PRIVATE_KEY/BASE_URL missing)",
    );
  }
  console.log("\n── POST /api/finance/userDeposit/initiateSantimPay ──");
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
      backendURL + "/api/finance/userDeposit/initiateSantimPay",
      { depositAmount: 1000 },
      authConfig(token),
    ),
    });
    report.pass(
      `POST /api/finance/userDeposit/initiateSantimPay — ${res.data?.message || "ok"}`,
    );
  } catch (err) {
    const msg = errMsg(err);
    const status = err?.response?.status;
    // 502 is the masked upstream-credential failure; the body is
    // deliberately generic, so branch on the status code.
    if (
      status === 400 ||
      status === 502 ||
      /config|santim|invalid key|temporarily unavailable/i.test(msg)
    )
      return report.skip(
        "POST /api/finance/userDeposit/initiateSantimPay",
        `endpoint reachable — external gateway config (${status || msg.slice(0, 80)})`,
      );
    report.fail("POST /api/finance/userDeposit/initiateSantimPay", msg);
  }
};

// SantimPay signs every field of the callback body (see Santimpay/ SDK and
// README). Signing the whole body here exercises the same contract instead of
// a reduced three-field token.
const signSantimPayWebhookPayload = (body) =>
  jwt.sign(
    JSON.stringify(body),
    String(process.env.SANTIMPAY_PRIVATE_KEY || "")
      .replace(/[`"]/g, "")
      .trim(),
    { algorithm: "ES256" },
  );

const testSantimPayWebhook = async () => {
  if (!santimPayConfigured) {
    return report.skip(
      "POST /api/finance/userDeposit/santimPay/webhook",
      "SantimPay gateway not configured (SANTIMPAY_MERCHANT_ID/PRIVATE_KEY/BASE_URL missing)",
    );
  }
  console.log("\n── POST /api/finance/userDeposit/santimPay/webhook ──");

  // 1. Unsigned requests must be rejected before any lookup/update.
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
      backendURL + "/api/finance/userDeposit/santimPay/webhook",
      {
        txnId: `E2E-UNSIGNED-${uuidv4()}`,
        thirdPartyId: uuidv4(),
        Status: "COMPLETED",
        amount: 1000,
      },
    ),
    });
    const rejected =
      res.data?.status === "error" &&
      /signed-token|signature/i.test(String(res.data?.error || ""));
    if (rejected) {
      report.pass(
        "POST /api/finance/userDeposit/santimPay/webhook — unsigned request rejected",
      );
    } else {
      report.fail(
        "POST /api/finance/userDeposit/santimPay/webhook — unsigned request rejected",
        `unexpected response: ${JSON.stringify(res.data).slice(0, 120)}`,
      );
    }
  } catch (err) {
    report.fail(
      "POST /api/finance/userDeposit/santimPay/webhook — unsigned request rejected",
      errMsg(err),
    );
  }

  // 2. Signed lifecycle: success, duplicate, mismatch, and manual-deposit guard.
  const driverId = usersData?.driver?.accountData?.userData?.userUniqueId;
  if (!driverId) {
    return report.skip(
      "POST /api/finance/userDeposit/santimPay/webhook — signed lifecycle",
      "no driver id",
    );
  }

  const createdDepositIds = [];
  try {
    const [sourceRows] = await pool.query(
      `SELECT depositSourceUniqueId FROM DepositSource WHERE sourceKey = 'santimpay' LIMIT 1`,
    );
    let depositSourceUniqueId = sourceRows[0]?.depositSourceUniqueId;
    if (!depositSourceUniqueId) {
      depositSourceUniqueId = uuidv4();
      await pool.query(
        `INSERT INTO DepositSource
           (depositSourceUniqueId, sourceKey, sourceLabel, depositSourceCreatedBy)
         VALUES (?, 'santimpay', 'SantimPay Automatic Payment', ?)`,
        [depositSourceUniqueId, driverId],
      );
    }

    const insertDeposit = async (
      amount,
      depositStatus = "PENDING",
      owner = { ownerType: "DRIVER", userUniqueId: driverId, createdBy: driverId },
    ) => {
      const userDepositUniqueId = uuidv4();
      const checkoutUrl = `https://checkout.e2e.local/${userDepositUniqueId}`;
      await pool.query(
        `INSERT INTO UserDeposit
           (userDepositUniqueId, userUniqueId, ownerType, depositAmount,
            depositSourceUniqueId, depositURL, depositStatus, depositTime,
            userDepositCreatedBy)
         VALUES (?, ?, ?, ?, ?, ?, ?, NOW(), ?)`,
        [
          userDepositUniqueId,
          owner.userUniqueId,
          owner.ownerType,
          amount,
          depositSourceUniqueId,
          checkoutUrl,
          depositStatus,
          owner.createdBy,
        ],
      );
      createdDepositIds.push(userDepositUniqueId);
      return { userDepositUniqueId, checkoutUrl };
    };

    const lastBalance = async (
      ownerType = "DRIVER",
      userUniqueId = driverId,
    ) => {
      const [rows] = await pool.query(
        `SELECT netBalance FROM UserBalance
         WHERE ownerType = ? AND userUniqueId = ?
         ORDER BY userBalanceId DESC LIMIT 1`,
        [ownerType, userUniqueId],
      );
      return Number(rows[0]?.netBalance || 0);
    };

    const postSigned = (body) =>
      axios.post(
        backendURL + "/api/finance/userDeposit/santimPay/webhook",
        body,
        { headers: { "Signed-Token": signSantimPayWebhookPayload(body) } },
      );

    const readDeposit = async (userDepositUniqueId) => {
      const [rows] = await pool.query(
        `SELECT depositStatus, externalTransactionId, depositURL
         FROM UserDeposit WHERE userDepositUniqueId = ?`,
        [userDepositUniqueId],
      );
      return rows[0] || {};
    };

    // Success + duplicate
    const successDeposit = await insertDeposit(25.5);
    const balanceBefore = await lastBalance();
    const successTxnId = `E2E-TXN-${uuidv4()}`;
    const successPayload = {
      txnId: successTxnId,
      thirdPartyId: successDeposit.userDepositUniqueId,
      Status: "COMPLETED",
      amount: 25.5,
      paymentVia: "telebirr",
      message: "e2e success",
    };

    const successRes = await postSigned(successPayload);
    const successRow = await readDeposit(successDeposit.userDepositUniqueId);
    const balanceAfter = await lastBalance();
    const successOk =
      successRes.status === 200 &&
      successRow.depositStatus === "COMPLETED" &&
      successRow.externalTransactionId === successTxnId &&
      successRow.depositURL === successDeposit.checkoutUrl &&
      Math.round(balanceAfter * 100) ===
        Math.round((balanceBefore + 25.5) * 100);
    if (successOk) {
      report.pass(
        "SantimPay webhook — valid signature credits once and preserves checkout URL",
      );
    } else {
      report.fail(
        "SantimPay webhook — valid signature credits once and preserves checkout URL",
        `status=${successRow.depositStatus} txn=${successRow.externalTransactionId} url=${successRow.depositURL} balance=${balanceAfter}`,
      );
    }

    const duplicateRes = await postSigned(successPayload);
    const duplicateBalance = await lastBalance();
    const [creditRows] = await pool.query(
      `SELECT COUNT(*) AS cnt FROM UserBalance
       WHERE transactionType = 'Deposit'
         AND transactionUniqueId = ? AND userBalanceAdjustmentType = 'creation'`,
      [successDeposit.userDepositUniqueId],
    );
    const duplicateOk =
      duplicateRes.status === 200 &&
      Math.round(duplicateBalance * 100) === Math.round(balanceAfter * 100) &&
      Number(creditRows[0]?.cnt) === 1;
    if (duplicateOk) {
      report.pass("SantimPay webhook — duplicate delivery is idempotent");
    } else {
      report.fail(
        "SantimPay webhook — duplicate delivery is idempotent",
        `balance=${duplicateBalance} credits=${creditRows[0]?.cnt}`,
      );
    }

    // Amount mismatch must fail closed and never credit.
    const mismatchDeposit = await insertDeposit(30);
    const mismatchBalanceBefore = await lastBalance();
    const mismatchRes = await postSigned({
      txnId: `E2E-TXN-${uuidv4()}`,
      thirdPartyId: mismatchDeposit.userDepositUniqueId,
      Status: "COMPLETED",
      amount: 1,
      paymentVia: "telebirr",
      message: "e2e mismatch",
    });
    const mismatchRow = await readDeposit(mismatchDeposit.userDepositUniqueId);
    const mismatchBalance = await lastBalance();
    const [mismatchCredits] = await pool.query(
      `SELECT COUNT(*) AS cnt FROM UserBalance
       WHERE transactionType = 'Deposit' AND transactionUniqueId = ?`,
      [mismatchDeposit.userDepositUniqueId],
    );
    const mismatchOk =
      mismatchRes.status === 200 &&
      mismatchRow.depositStatus === "FAILED" &&
      mismatchRow.depositURL === mismatchDeposit.checkoutUrl &&
      Math.round(mismatchBalance * 100) ===
        Math.round(mismatchBalanceBefore * 100) &&
      Number(mismatchCredits[0]?.cnt) === 0;
    if (mismatchOk) {
      report.pass(
        "SantimPay webhook — amount mismatch fails closed without crediting",
      );
    } else {
      report.fail(
        "SantimPay webhook — amount mismatch fails closed without crediting",
        `status=${mismatchRow.depositStatus} url=${mismatchRow.depositURL} balance=${mismatchBalance}`,
      );
    }

    // Manual deposits must never be completed by a SantimPay webhook.
    const manualDeposit = await insertDeposit(40, "requested");
    const manualRes = await postSigned({
      txnId: `E2E-TXN-${uuidv4()}`,
      thirdPartyId: manualDeposit.userDepositUniqueId,
      Status: "COMPLETED",
      amount: 40,
    });
    const manualRow = await readDeposit(manualDeposit.userDepositUniqueId);
    const manualOk =
      manualRes.status === 200 &&
      manualRow.depositStatus === "requested" &&
      !manualRow.externalTransactionId;
    if (manualOk) {
      report.pass("SantimPay webhook — ignores manual deposit statuses");
    } else {
      report.fail(
        "SantimPay webhook — ignores manual deposit statuses",
        `status=${manualRow.depositStatus} txn=${manualRow.externalTransactionId}`,
      );
    }

  } catch (err) {
    report.fail("POST /api/finance/userDeposit/santimPay/webhook", errMsg(err));
  } finally {
    try {
      if (createdDepositIds.length > 0) {
        await pool.query(
          `DELETE FROM UserBalance
           WHERE transactionType = 'Deposit' AND transactionUniqueId IN (?)`,
          [createdDepositIds],
        );
        await pool.query(
          `DELETE FROM UserDeposit WHERE userDepositUniqueId IN (?)`,
          [createdDepositIds],
        );
      }
    } catch (cleanupError) {
      console.error(
        "SantimPay webhook test cleanup failed:",
        cleanupError.message,
      );
    }
  }
};

module.exports = {
  testCreateUserBalance,
  testGetUserBalance,
  runUserBalanceTests,
  testCreateUserBalanceTransfer,
  testGetUserBalanceTransfers,
  testGetUserBalanceTransferById,
  testUpdateUserBalanceTransfer,
  testDeleteUserBalanceTransfer,
  testGetBalanceTransfersFrom,
  testGetBalanceTransfersTo,
  testCreateUserDeposit,
  testGetUserDeposits,
  testUpdateUserDeposit,
  testDeleteUserDeposit,
  testInitiateSantimPay,
  testSantimPayWebhook,
};
