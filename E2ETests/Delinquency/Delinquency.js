// CRUD for UserDelinquency

const axios = require("axios");
const { assert } = require("../Assert");
const { expectSuccess } = require("../Expect");
const { backendURL, usersData, listOfDelinquencyTypes } = require("../constants");
const { getActiveDelinquencyType } = require("../Utils");
const { report } = require("../Reporter");
const delinquencies = { data: null };

const url = "/api/admin/userDelinquency/";

// Regression for INSA "Broken Function-Level Authorization — Single-Role
// Shipper Reads Full User-Delinquency List" (CWE-862). Every route on the
// /api/admin/userDelinquency router must reject a roleId 1 (shipper) token.
// The router-level guard also means a future route cannot be mounted
// unprotected, so this probes the whole group, not just the list.
const testDelinquencyAuthorization = async () => {
  const label = "AUTHZ /api/admin/userDelinquency";
  const shipperToken = usersData?.shipper?.token;
  const adminToken = usersData?.admin?.token;
  const companyAdminToken = usersData?.companyAdmin?.token;

  if (!shipperToken || !adminToken) {
    return report.skip(label, "shipper/admin token missing");
  }

  const probe = (method, path, token, data) =>
    axios.request({
      method,
      url: backendURL + path,
      headers: { Authorization: "Bearer " + token },
      data,
      validateStatus: () => true,
    });

  const deniedRoutes = [
    ["GET list", "get", url],
    ["POST create", "post", url, {}],
    ["PUT update", "put", url + "not-a-real-id", {}],
    ["DELETE", "delete", url + "not-a-real-id"],
    [
      "GET check-automatic-ban",
      "get",
      url + "check-automatic-ban/not-a-real-id/2",
    ],
  ];

  const leaked = [];
  for (const [name, method, path, data] of deniedRoutes) {
    const res = await probe(method, path, shipperToken, data);
    if (res.status !== 401 && res.status !== 403) {
      leaked.push(`${name}=${res.status}`);
    }
  }
  if (leaked.length === 0) {
    report.pass(`${label} — shipper (roleId 1) blocked on all ${deniedRoutes.length} routes`);
  } else {
    report.fail(label, `shipper not blocked: ${leaked.join(", ")}`);
  }

  const adminRes = await probe("get", url, adminToken);
  if (adminRes.status === 200) {
    report.pass(`${label} — admin (roleId 3) still allowed`);
  } else {
    report.fail(`${label} — admin (roleId 3) unexpectedly got ${adminRes.status}`);
  }

  if (companyAdminToken) {
    const companyRes = await probe("get", url, companyAdminToken);
    if (companyRes.status === 401 || companyRes.status === 403) {
      report.pass(
        `${label} — company admin (roleId 7) blocked (platform-wide data)`,
      );
    } else {
      report.fail(
        `${label} — company admin (roleId 7) unexpectedly got ${companyRes.status}`,
      );
    }
  } else {
    report.skip(
      `${label} — company admin (roleId 7) blocked (platform-wide data)`,
      "no company admin token",
    );
  }
};

const testGetDelinquency = async ({ user = usersData.admin } = {}) => {
  try {
    const token = user?.token;
    if (!token) throw new Error("token not found");
    const result = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(backendURL + url, {
      headers: { Authorization: "Bearer " + token },
    }),
    });
    console.log("✅ Delinquencies fetched:", result.data.data?.length ?? 0);
    delinquencies.data = result.data.data;
    return result.data;
  } catch (error) {
    console.error("❌ testGetDelinquency:", error.response?.data?.error || error.message);
    throw error;
  }
};

const testCreateDelinquency = async ({
  user = usersData.admin,
  delinquencyTypeIndex = 0,
  skipDuplicateCheck = false,
}) => {
  try {
    const userDriver = usersData.driver.accountData;
    // The DelinquencyTypes workflow deletes its created type, leaving the cached
    // list's first entry soft-deleted/inactive — prefer an active type from the
    // DB (source of truth), falling back to the cached list only if needed.
    const delinquencyType = listOfDelinquencyTypes.data?.[delinquencyTypeIndex];
    const token = user?.token;
    if (!token) throw new Error("token not found");
    let delinquencyTypeUniqueId = null;
    try {
      delinquencyTypeUniqueId = await getActiveDelinquencyType({ token });
    } catch {
      /* ignore */
    }
    delinquencyTypeUniqueId =
      delinquencyTypeUniqueId || delinquencyType?.delinquencyTypeUniqueId;

    const payload = {
      userUniqueId: userDriver.userData.userUniqueId,
      delinquencyTypeUniqueId,
      delinquencyDescription: "user has made some mistakes mistakes",
      roleId: 2,
      skipDuplicateCheck,
    };
    const result = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(backendURL + url, payload, {
      headers: { Authorization: "Bearer " + token },
    }),
    });
    console.log("✅ Delinquency created:", result.data.userDelinquencyUniqueId);
    return result.data;
  } catch (error) {
    console.error("❌ testCreateDelinquency:", error.response?.data?.error || error.message);
    throw error;
  }
};

const testUpdateDelinquency = async ({ user = usersData.admin } = {}) => {
  try {
    const token = user?.token;
    if (!token) throw new Error("token not found");
    const delinquency = delinquencies.data?.[0];
    const userDelinquencyUniqueId = delinquency?.userDelinquencyUniqueId;
    if (!userDelinquencyUniqueId) throw new Error("No delinquency ID found to update");

    const result = await expectSuccess({
      label: "request succeeded",
      run: () => axios.put(
      backendURL + url + userDelinquencyUniqueId,
      { delinquencyDescription: "Updated description — additional context provided." },
      { headers: { Authorization: "Bearer " + token } },
    ),
    });
    console.log("✅ Delinquency updated:", result.data.data);
    return result.data.data;
  } catch (error) {
    console.error("❌ testUpdateDelinquency:", error.response?.data?.error || error.message);
    throw error;
  }
};

const testDeleteDelinquency = async ({ user = usersData.admin } = {}) => {
  try {
    const token = user?.token;
    if (!token) throw new Error("token not found");
    const delinquency = delinquencies.data?.[0];
    const userDelinquencyUniqueId = delinquency?.userDelinquencyUniqueId;
    if (!userDelinquencyUniqueId) throw new Error("No delinquency ID found to delete");

    const result = await expectSuccess({
      label: "request succeeded",
      run: () => axios.delete(backendURL + url + userDelinquencyUniqueId, {
      headers: { Authorization: "Bearer " + token },
    }),
    });
    console.log("✅ Delinquency deleted:", result.data.data);
    return result.data.data;
  } catch (error) {
    console.error("❌ testDeleteDelinquency:", error.response?.data?.error || error.message);
    throw error;
  }
};

const testDelinquencyWorkflow = async ({ user = usersData.admin } = {}) => {
  console.log("\n── Delinquency Workflow ──");
  await testGetDelinquency({ user });
  await testCreateDelinquency({ user });
  await testGetDelinquency({ user });
  await testUpdateDelinquency({ user });
  await testGetDelinquency({ user });
  await testDeleteDelinquency({ user });
  await testGetDelinquency({ user });
  console.log("── Delinquency Workflow complete ──\n");
};

module.exports = {
  testDelinquencyWorkflow,
  testDelinquencyAuthorization,
  testGetDelinquency,
  testCreateDelinquency,
  testUpdateDelinquency,
  testDeleteDelinquency,
};
