// CRUD for Company Delinquency
// Admin records delinquency events against a transport company (e.g., cancelled bid, failed delivery)
// Mirrors user delinquency but operates on companies

const axios = require("axios");
const { backendURL, usersData, listOfDelinquencyTypes } = require("../constants");
const { authConfig, getActiveDelinquencyType } = require("../Utils");
const { assert } = require("../Assert");
const { expectSuccess } = require("../Expect");
const { report } = require("../Reporter");

const BASE_URL = "/api/company/admin/delinquency";
const cache = { data: null };

// ── GET ────────────────────────────────────────────────────────────────────────
const testGetCompanyDelinquencies = async ({ user, filters = {} } = {}) => {
  try {
    const token = user?.token || usersData.admin?.token;
    if (!token) throw new Error("token not found");
    const query = new URLSearchParams(filters).toString();
    const url = query ? `${BASE_URL}?${query}` : BASE_URL;
    const result = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(backendURL + url, authConfig(token)),
    });
    console.log("✅ Company delinquencies fetched:", result.data.data?.length ?? 0);
    cache.data = result.data.data;
    return result.data;
  } catch (error) {
    console.error("❌ testGetCompanyDelinquencies:", error.response?.data?.error || error.message);
    throw error;
  }
};

// ── GET pending (company-side) ─────────────────────────────────────────────────
const testGetPendingCompanyDelinquencies = async ({ user } = {}) => {
  try {
    const token = user?.token || usersData.companyAdmin?.token;
    if (!token) throw new Error("token not found");
    const companyUniqueId = usersData?.companyAdmin?.companies?.[0]?.companyUniqueId;
    if (!companyUniqueId) {
      console.warn("⏩ testGetPendingCompanyDelinquencies skipped — no company available");
      return { skipped: true };
    }
    const result = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      `${backendURL}/api/company/delinquency-response/pending?companyUniqueId=${companyUniqueId}`,
      authConfig(token)
    ),
    });
    console.log("✅ Pending company delinquencies fetched:", result.data.data?.length ?? 0);
    return result.data;
  } catch (error) {
    console.error("❌ testGetPendingCompanyDelinquencies:", error.response?.data?.error || error.message);
    throw error;
  }
};

// ── CREATE ─────────────────────────────────────────────────────────────────────
const testCreateCompanyDelinquency = async ({ user, payload } = {}) => {
  try {
    const token = user?.token || usersData.admin?.token;
    if (!token) throw new Error("token not found");

    const companyUniqueId = payload?.companyUniqueId || usersData?.companyAdmin?.companies?.[0]?.companyUniqueId;
    // The DelinquencyTypes workflow deletes its created type, leaving the cached
    // list's first entry soft-deleted/inactive — prefer an active type from the
    // API (source of truth), falling back to the cached list only if needed.
    let delinquencyTypeUniqueId = null;
    try {
      delinquencyTypeUniqueId = await getActiveDelinquencyType({ token });
    } catch {
      /* ignore */
    }
    delinquencyTypeUniqueId =
      delinquencyTypeUniqueId ||
      payload?.delinquencyTypeUniqueId ||
      listOfDelinquencyTypes?.data?.[0]?.delinquencyTypeUniqueId;

    if (!companyUniqueId || !delinquencyTypeUniqueId) {
      console.warn("⏩ testCreateCompanyDelinquency skipped — company or delinquency type not available");
      return { skipped: true };
    }

    const defaultPayload = {
      companyUniqueId,
      delinquencyTypeUniqueId,
      delinquencyDescription: "E2E test company delinquency — repeated policy violation",
      skipDuplicateCheck: true,
      ...payload,
    };
    const result = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(backendURL + BASE_URL, defaultPayload, authConfig(token)),
    });
    console.log("✅ Company delinquency created:", result.data.companyDelinquencyUniqueId || result.data.data?.companyDelinquencyUniqueId);
    return result.data;
  } catch (error) {
    console.error("❌ testCreateCompanyDelinquency:", error.response?.data?.error || error.message);
    throw error;
  }
};

// ── DELETE ─────────────────────────────────────────────────────────────────────
const testDeleteCompanyDelinquency = async ({ user, companyDelinquencyUniqueId } = {}) => {
  try {
    const token = user?.token || usersData.admin?.token;
    if (!token) throw new Error("token not found");
    const id = companyDelinquencyUniqueId || cache.data?.[0]?.companyDelinquencyUniqueId;
    if (!id) throw new Error("No companyDelinquencyUniqueId found to delete");
    const result = await expectSuccess({
      label: "request succeeded",
      run: () => axios.delete(`${backendURL}${BASE_URL}/${id}`, authConfig(token)),
    });
    console.log("✅ Company delinquency deleted:", id);
    return result.data;
  } catch (error) {
    console.error("❌ testDeleteCompanyDelinquency:", error.response?.data?.error || error.message);
    throw error;
  }
};

// ── GET delinquency responses (company-side) ───────────────────────────────────
const testGetCompanyDelinquencyResponses = async ({ user } = {}) => {
  try {
    const token = user?.token || usersData.companyAdmin?.token;
    if (!token) throw new Error("token not found");
    const result = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      `${backendURL}/api/company/delinquency-response/response`,
      authConfig(token)
    ),
    });
    console.log("✅ Company delinquency responses fetched:", result.data.data?.length ?? 0);
    return result.data;
  } catch (error) {
    console.error("❌ testGetCompanyDelinquencyResponses:", error.response?.data?.error || error.message);
    throw error;
  }
};

// ── CREATE delinquency response (company-side dispute) ────────────────────────
const testCreateCompanyDelinquencyResponse = async ({ user, companyDelinquencyUniqueId } = {}) => {
  try {
    const token = user?.token || usersData.companyAdmin?.token;
    if (!token) throw new Error("token not found");

    const id = companyDelinquencyUniqueId || cache.data?.[0]?.companyDelinquencyUniqueId;
    if (!id) {
      console.warn("⏩ testCreateCompanyDelinquencyResponse skipped — no companyDelinquencyUniqueId");
      return { skipped: true };
    }

    const payload = {
      companyDelinquencyUniqueId: id,
      companyDelinquencyResponse: "E2E test dispute: This delinquency is unwarranted. Evidence provided.",
    };
    const result = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
      `${backendURL}/api/company/delinquency-response/response`,
      payload,
      authConfig(token)
    ),
    });
    console.log("✅ Company delinquency response created");
    return result.data;
  } catch (error) {
    console.error("❌ testCreateCompanyDelinquencyResponse:", error.response?.data?.error || error.message);
    throw error;
  }
};

// ── Company-scope isolation (own company only) ────────────────────────────────
// Security regression: a non-member (shipper) must not be able to read or
// answer another company's delinquency data, while platform admins keep full
// access. The response list is scoped rather than rejected, so the assertion
// there is "no rows leak", not "403".
const testCompanyDelinquencyIsolation = async ({
  companyUniqueId,
  companyDelinquencyUniqueId,
} = {}) => {
  const label = "AUTHZ company delinquency scope";
  const outsiderToken = usersData?.shipper?.token;
  const adminToken = usersData?.admin?.token;
  const companyToken = usersData?.companyAdmin?.token;

  if (!companyUniqueId) {
    report.skip(label, "no companyUniqueId available");
    return;
  }
  if (!outsiderToken || !adminToken || !companyToken) {
    report.skip(label, "shipper/admin/companyAdmin token missing");
    return;
  }

  const probe = (method, path, token, data) =>
    axios.request({
      method,
      url: backendURL + path,
      headers: { Authorization: "Bearer " + token },
      data,
      validateStatus: () => true,
    });

  const pendingPath = `/api/company/delinquency-response/pending?companyUniqueId=${companyUniqueId}`;

  // Non-member cannot read the company's pending delinquencies.
  const outsiderPending = await probe("get", pendingPath, outsiderToken);
  if ([401, 403].includes(outsiderPending.status)) {
    report.guard(`${label} — shipper cannot read pending list`, outsiderPending.status);
  } else {
    report.fail(
      `${label} — shipper pending list unexpectedly returned ${outsiderPending.status}`,
    );
  }

  // Non-member cannot answer a delinquency that belongs to the company.
  if (companyDelinquencyUniqueId) {
    const outsiderResponse = await probe(
      "post",
      "/api/company/delinquency-response/response",
      outsiderToken,
      {
        companyDelinquencyUniqueId,
        companyDelinquencyResponse: "Unauthorized cross-company dispute attempt.",
      },
    );
    if ([401, 403].includes(outsiderResponse.status)) {
      report.guard(
        `${label} — shipper cannot submit a dispute`,
        outsiderResponse.status,
      );
    } else {
      report.fail(
        `${label} — shipper dispute unexpectedly returned ${outsiderResponse.status}`,
      );
    }
  }

  // Response list is filtered to the caller's memberships: 200 with zero rows.
  const outsiderResponses = await probe(
    "get",
    companyDelinquencyUniqueId
      ? `/api/company/delinquency-response/response?companyDelinquencyUniqueId=${companyDelinquencyUniqueId}`
      : "/api/company/delinquency-response/response",
    outsiderToken,
  );
  const leakedRows =
    outsiderResponses.status === 200 &&
    Array.isArray(outsiderResponses.data?.data) &&
    outsiderResponses.data.data.length > 0;
  if (outsiderResponses.status === 200 && !leakedRows) {
    report.pass(`${label} — shipper response list is empty (no cross-company leak)`);
  } else {
    report.fail(
      `${label} — shipper response list leaked data or returned ${outsiderResponses.status}`,
    );
  }

  // Profile history is company-scoped too.
  const outsiderHistory = await probe(
    "get",
    `/api/company/companies/${companyUniqueId}/profileHistory`,
    outsiderToken,
  );
  if ([401, 403].includes(outsiderHistory.status)) {
    report.guard(
      `${label} — shipper cannot read company profile history`,
      outsiderHistory.status,
    );
  } else {
    report.fail(
      `${label} — shipper profile history unexpectedly returned ${outsiderHistory.status}`,
    );
  }

  // Platform admin still sees everything.
  const adminPending = await probe("get", pendingPath, adminToken);
  if (adminPending.status === 200) {
    report.pass(`${label} — platform admin can read the pending list`);
  } else {
    report.fail(
      `${label} — platform admin pending list returned ${adminPending.status}`,
    );
  }

  const adminHistory = await probe(
    "get",
    `/api/company/companies/${companyUniqueId}/profileHistory`,
    adminToken,
  );
  if (adminHistory.status === 200) {
    report.pass(`${label} — platform admin can read company profile history`);
  } else {
    report.fail(
      `${label} — platform admin profile history returned ${adminHistory.status}`,
    );
  }

  const ownPending = await probe("get", pendingPath, companyToken);
  if (ownPending.status === 200) {
    report.pass(`${label} — company admin still reads its own pending list`);
  } else {
    report.fail(
      `${label} — company admin own pending list returned ${ownPending.status}`,
    );
  }
};

// ── Full workflow ──────────────────────────────────────────────────────────────
const testCompanyDelinquencyWorkflow = async ({ user = usersData.admin } = {}) => {
  console.log("\n── Company Delinquency Workflow ──");

  // GET all
  await testGetCompanyDelinquencies({ user });

  // GET pending (company-side view)
  await testGetPendingCompanyDelinquencies({ user: usersData.companyAdmin });

  // CREATE
  const created = await testCreateCompanyDelinquency({ user });
  if (created?.skipped) {
    console.log("⏩ Skipped — run company setup flow first");
    return { skipped: true };
  }

  const companyDelinquencyUniqueId = created?.companyDelinquencyUniqueId || created?.data?.companyDelinquencyUniqueId;
  if (!companyDelinquencyUniqueId) {
    console.warn("⚠️  No ID returned — cannot continue workflow");
    return { skipped: true };
  }

  // GET after create
  await testGetCompanyDelinquencies({ user });

  // Company submits dispute response
  await testCreateCompanyDelinquencyResponse({ user: usersData.companyAdmin, companyDelinquencyUniqueId });

  // GET responses
  await testGetCompanyDelinquencyResponses({ user: usersData.companyAdmin });

  // Own-company scope: outsiders cannot read or answer this company's data.
  await testCompanyDelinquencyIsolation({
    companyUniqueId:
      created?.companyUniqueId ||
      usersData?.companyAdmin?.companies?.[0]?.companyUniqueId,
    companyDelinquencyUniqueId,
  });

  // DELETE
  await testDeleteCompanyDelinquency({ user, companyDelinquencyUniqueId });

  // GET after delete
  await testGetCompanyDelinquencies({ user });

  console.log("── Company Delinquency Workflow complete ──\n");
  return { companyDelinquencyUniqueId };
};

module.exports = {
  testCompanyDelinquencyWorkflow,
  testGetCompanyDelinquencies,
  testGetPendingCompanyDelinquencies,
  testCreateCompanyDelinquency,
  testDeleteCompanyDelinquency,
  testCreateCompanyDelinquencyResponse,
  testGetCompanyDelinquencyResponses,
  testCompanyDelinquencyIsolation,
};
