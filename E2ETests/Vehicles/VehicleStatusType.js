"use strict";

const axios = require("axios");
const { backendURL, usersData } = require("../constants");
const { authConfig } = require("../Utils");
const { assert } = require("../Assert");
const { expectSuccess } = require("../Expect");

// Bare-mounted routes (no /api/ prefix) — paths come directly from endpoints file
const CREATE_URL = "/vehicleStatusType";
const GET_URL = "/vehicleStatusTypes";
const UPDATE_URL = "/vehicleStatusType";
const DELETE_URL = "/vehicleStatusType";
const cache = { data: null };

// ── GET all ────────────────────────────────────────────────────────────────────
const testGetVehicleStatusTypes = async ({ user } = {}) => {
  try {
    const token = user?.token || usersData.admin?.token;
    if (!token) throw new Error("token not found");

    const result = await expectSuccess({
      label: "vehicle status types fetched",
      run: () => axios.get(backendURL + GET_URL, authConfig(token)),
    });
    assert.Exists(result.data, "vehicle status types response missing");
    cache.data = result.data.data;
    return result.data;
  } catch (error) {
    throw error;
  }
};

// ── CREATE ─────────────────────────────────────────────────────────────────────
const testCreateVehicleStatusType = async ({ user, payload }) => {
  try {
    const token = user?.token || usersData.admin?.token;
    if (!token) throw new Error("token not found");

    const result = await expectSuccess({
      label: "vehicle status type created",
      run: () => axios.post(backendURL + CREATE_URL, payload, authConfig(token)),
    });
    assert.Exists(result.data, "vehicle status type response missing");
    return result.data.data;
  } catch (error) {
    throw error;
  }
};

// ── UPDATE ─────────────────────────────────────────────────────────────────────
const testUpdateVehicleStatusType = async ({ user, uniqueId, payload }) => {
  try {
    const token = user?.token || usersData.admin?.token;
    if (!token) throw new Error("token not found");

    const id = uniqueId || cache.data?.[0]?.vehicleStatusTypeUniqueId;
    if (!id) throw new Error("No ID found to update");

    await expectSuccess({
      label: "vehicle status type updated",
      run: () => axios.put(`${backendURL}${UPDATE_URL}/${id}`, payload, authConfig(token)),
    });
    return { vehicleStatusTypeUniqueId: id };
  } catch (error) {
    throw error;
  }
};

// ── DELETE ─────────────────────────────────────────────────────────────────────
const testDeleteVehicleStatusType = async ({ user, uniqueId }) => {
  try {
    const token = user?.token || usersData.admin?.token;
    if (!token) throw new Error("token not found");

    const id = uniqueId || cache.data?.[0]?.vehicleStatusTypeUniqueId;
    if (!id) throw new Error("No ID found to delete");

    await expectSuccess({
      label: "vehicle status type deleted",
      run: () => axios.delete(`${backendURL}${DELETE_URL}/${id}`, authConfig(token)),
    });
    return { vehicleStatusTypeUniqueId: id };
  } catch (error) {
    throw error;
  }
};

// ── Full workflow ──────────────────────────────────────────────────────────────
const testVehicleStatusTypeWorkflow = async ({ user = usersData.admin } = {}) => {
  console.log("\n── VehicleStatusType Workflow ──");

  await testGetVehicleStatusTypes({ user });

  const createPayload = {
    typeName: "E2ETestStatus" + Date.now(),
    description: "E2E test status type description",
  };

  const created = await testCreateVehicleStatusType({ user, payload: createPayload });
  const uniqueId = created?.vehicleStatusTypeUniqueId;
  if (!uniqueId) {
    console.warn("⚠️  No ID returned — cannot continue workflow");
    return { skipped: true };
  }

  await testGetVehicleStatusTypes({ user });

  const updatePayload = {
    typeName: "E2EUpdatedStatus",
    description: "Updated E2E description",
  };

  await testUpdateVehicleStatusType({ user, uniqueId, payload: updatePayload });
  await testGetVehicleStatusTypes({ user });
  await testDeleteVehicleStatusType({ user, uniqueId });
  await testGetVehicleStatusTypes({ user });

  console.log("── VehicleStatusType Workflow complete ──\n");
  return { uniqueId };
};

module.exports = {
  testVehicleStatusTypeWorkflow,
  testGetVehicleStatusTypes,
  testCreateVehicleStatusType,
  testUpdateVehicleStatusType,
  testDeleteVehicleStatusType,
};
