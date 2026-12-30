// CRUD for RoleDocumentRequirements
// Defines which documents are required for each role (driver license for roleId 2, etc.)

const axios = require("axios");
const { backendURL, usersData } = require("../constants");
const { authConfig } = require("../Utils");
const { assert } = require("../Assert");
const { expectSuccess } = require("../Expect");

const BASE_URL = "/api/RoleDocumentRequirements";
const cache = { data: null };

// ── GET ────────────────────────────────────────────────────────────────────────
const testGetRoleDocumentRequirements = async ({ user, roleId } = {}) => {
  try {
    const token = user?.token || usersData.admin?.token;
    if (!token) throw new Error("token not found");
    const query = roleId ? `?roleId=${roleId}` : "";
    const result = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(backendURL + BASE_URL + query, authConfig(token)),
    });
    console.log("✅ RoleDocumentRequirements fetched:", result.data.data?.length ?? 0);
    cache.data = result.data.data;
    return result.data;
  } catch (error) {
    console.error("❌ testGetRoleDocumentRequirements:", error.response?.data?.error || error.message);
    throw error;
  }
};

// ── CREATE ─────────────────────────────────────────────────────────────────────
const testCreateRoleDocumentRequirement = async ({ user, payload } = {}) => {
  try {
    const token = user?.token || usersData.admin?.token;
    if (!token) throw new Error("token not found");
    // Use a non-seeded combination to avoid "Mapping already exists" (seed only covers
    // driver/vehicle/shipper/company/companyAdmin/dispatcher requirements).
    // roleId 3 (admin) + documentTypeId 4 (Profile Photo) is not seeded.
    const defaultPayload = {
      roleId: 3,
      documentTypeId: 4,
      isDocumentMandatory: false,
      isExpirationDateRequired: false,
      isFileNumberRequired: false,
      ...payload,
    };
    const result = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(backendURL + BASE_URL, defaultPayload, authConfig(token)),
    });
    console.log("✅ RoleDocumentRequirement created:", result.data.roleDocumentRequirementUniqueId || result.data.data?.roleDocumentRequirementUniqueId);
    return result.data;
  } catch (error) {
    console.error("❌ testCreateRoleDocumentRequirement:", error.response?.data?.error || error.response?.data || error.message);
    throw error;
  }
};

// ── UPDATE ─────────────────────────────────────────────────────────────────────
const testUpdateRoleDocumentRequirement = async ({ user, roleDocumentRequirementUniqueId, payload } = {}) => {
  try {
    const token = user?.token || usersData.admin?.token;
    if (!token) throw new Error("token not found");
    const id = roleDocumentRequirementUniqueId || cache.data?.[0]?.roleDocumentRequirementUniqueId;
    if (!id) throw new Error("No roleDocumentRequirementUniqueId found to update");
    const defaultPayload = { isDocumentMandatory: false, ...payload };
    const result = await expectSuccess({
      label: "request succeeded",
      run: () => axios.put(`${backendURL}${BASE_URL}/${id}`, defaultPayload, authConfig(token)),
    });
    console.log("✅ RoleDocumentRequirement updated:", id);
    return result.data;
  } catch (error) {
    console.error("❌ testUpdateRoleDocumentRequirement:", error.response?.data?.error || error.message);
    throw error;
  }
};

// ── DELETE ─────────────────────────────────────────────────────────────────────
const testDeleteRoleDocumentRequirement = async ({ user, roleDocumentRequirementUniqueId } = {}) => {
  try {
    const token = user?.token || usersData.admin?.token;
    if (!token) throw new Error("token not found");
    const id = roleDocumentRequirementUniqueId || cache.data?.[0]?.roleDocumentRequirementUniqueId;
    if (!id) throw new Error("No roleDocumentRequirementUniqueId found to delete");
    const result = await expectSuccess({
      label: "request succeeded",
      run: () => axios.delete(`${backendURL}${BASE_URL}/${id}`, authConfig(token)),
    });
    console.log("✅ RoleDocumentRequirement deleted:", id);
    return result.data;
  } catch (error) {
    console.error("❌ testDeleteRoleDocumentRequirement:", error.response?.data?.error || error.message);
    throw error;
  }
};

// ── Full workflow ──────────────────────────────────────────────────────────────
const testRoleDocumentRequirementsWorkflow = async ({ user = usersData.admin } = {}) => {
  console.log("\n── RoleDocumentRequirements Workflow ──");

  // GET all (no filter)
  await testGetRoleDocumentRequirements({ user });
  // GET filtered by driver role
  await testGetRoleDocumentRequirements({ user, roleId: 2 });

  const created = await testCreateRoleDocumentRequirement({ user });
  const roleDocumentRequirementUniqueId = created?.roleDocumentRequirementUniqueId || created?.data?.roleDocumentRequirementUniqueId;
  if (!roleDocumentRequirementUniqueId) {
    console.warn("⚠️  No ID returned — cannot continue workflow");
    return { skipped: true };
  }

  await testGetRoleDocumentRequirements({ user });
  await testUpdateRoleDocumentRequirement({ user, roleDocumentRequirementUniqueId });
  await testGetRoleDocumentRequirements({ user });
  await testDeleteRoleDocumentRequirement({ user, roleDocumentRequirementUniqueId });
  await testGetRoleDocumentRequirements({ user });

  console.log("── RoleDocumentRequirements Workflow complete ──\n");
  return { roleDocumentRequirementUniqueId };
};

module.exports = {
  testRoleDocumentRequirementsWorkflow,
  testGetRoleDocumentRequirements,
  testCreateRoleDocumentRequirement,
  testUpdateRoleDocumentRequirement,
  testDeleteRoleDocumentRequirement,
};
