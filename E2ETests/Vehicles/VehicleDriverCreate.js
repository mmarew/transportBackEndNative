"use strict";

// E2E coverage for POST /api/vehicleDriver without the legacy `userUniqueId`:
//   fresh driver -> register vehicle -> free its auto-created link
//   -> POST with driverUserUniqueId only -> guard: userUniqueId alone is rejected
//
// Run standalone: node E2ETests/Vehicles/VehicleDriverCreate.js
// Integrated:    invoked from E2ETests/index.js after the status suite.

const axios = require("axios");
const {
  backendURL,
  usersData,
  usersRoles,
  runId,
} = require("../constants");
const { authConfig, getUserUniqueIdByPhone } = require("../Utils");
const { ensureUser } = require("../Auth/ensureUser");
const { ensureCoreUsers } = require("../Auth/bootstrap");
const { report } = require("../Reporter");
const { expectSuccess, expectGuardRejection } = require("../Expect");

const REGISTER_PATH = "/api/user/vehicles/driverUserUniqueId/self";
const VEHICLE_TYPES_URL = "/api/admin/vehicleTypes";
const VEHICLE_DRIVER_URL = "/api/vehicleDriver";

const DRIVER_KEY = "vrDriverNoUserUniqueId";

if (!usersData[DRIVER_KEY]) {
  usersData[DRIVER_KEY] = {
    fullName: `Vehicle Driver Create ${runId}`,
    email: `vehicle-driver-create+${runId}@test.com`,
    // Distinct from the status suite's +25193<runId>8 fixture, which runs first.
    phoneNumber: `+25191${runId}8`,
    roleId: usersRoles.driverRoleId,
    OTP: 101010,
    token: null,
    accountData: null,
  };
}

const adminToken = () => usersData.admin?.token;
const driverToken = () => usersData[DRIVER_KEY]?.token;

const driverUserUniqueIdByPhone = async () => {
  const userUniqueId = await getUserUniqueIdByPhone({
    token: adminToken(),
    phoneNumber: usersData[DRIVER_KEY].phoneNumber,
    roleId: usersRoles.driverRoleId,
  });
  if (!userUniqueId) {
    throw new Error(`No user found via /api/admin/getUserByFilterDetailed for ${DRIVER_KEY}`);
  }
  usersData[DRIVER_KEY].userUniqueId = userUniqueId;
  return userUniqueId;
};

const getVehicleTypes = async () => {
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
    backendURL + VEHICLE_TYPES_URL,
    authConfig(usersData.supperAdmin?.token || adminToken()),
  ),
    });
  const types = res.data?.data;
  if (!Array.isArray(types) || types.length === 0) {
    throw new Error("No seeded vehicle types available");
  }
  return types;
};

const findLink = async ({ vehicleUniqueId, driverUserUniqueId, statusParam }) => {
  const query = new URLSearchParams({
    vehicleUniqueId,
    driverUserUniqueId,
    limit: "10",
    ...(statusParam || {}),
  }).toString();
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
    `${backendURL}${VEHICLE_DRIVER_URL}?${query}`,
    authConfig(adminToken()),
  ),
    });
  return res.data?.data?.[0] || null;
};

const deleteLink = async (vehicleDriverUniqueId) => {
  await axios.delete(
    `${backendURL}${VEHICLE_DRIVER_URL}/${vehicleDriverUniqueId}`,
    authConfig(adminToken()),
  );
};

const runVehicleDriverCreateTests = async ({ reset = true } = {}) => {
  if (reset) report.reset();

  console.log("\n═══════════════════════════════════════════════════");
  console.log("  VEHICLE DRIVER CREATE E2E —", new Date().toISOString());
  console.log("═══════════════════════════════════════════════════\n");

  await ensureCoreUsers({ fetchAccount: false });
  await ensureUser({
    userType: DRIVER_KEY,
    options: { fetchAccount: false },
  });

  let vehicleUniqueId = null;
  let createdLinkId = null;

  try {
    const vehicleTypes = await getVehicleTypes();
    const plate = `VR${Date.now().toString().slice(-7)}01`;

    const registered = await expectSuccess({
      label: "VD-01 register a fresh vehicle for the test driver",
      run: () =>
        axios.post(
          backendURL + REGISTER_PATH,
          {
            vehicleTypeUniqueId: vehicleTypes[0].vehicleTypeUniqueId,
            licensePlate: plate,
            color: "White",
            isDriverOwnerOfVehicle: true,
          },
          authConfig(driverToken()),
        ),
    });
    vehicleUniqueId = registered.data?.data?.vehicleUniqueId;
    if (!vehicleUniqueId) {
      throw new Error("Vehicle registration response missing vehicleUniqueId");
    }

    const driverUserUniqueId = await driverUserUniqueIdByPhone();

    const originalLink = await findLink({ vehicleUniqueId, driverUserUniqueId });
    if (originalLink) {
      await deleteLink(originalLink.vehicleDriverUniqueId);
    }

    const payload = {
      vehicleUniqueId,
      driverUserUniqueId,
      driverLinkStatus: "active",
    };
    if ("userUniqueId" in payload) {
      throw new Error("Test payload must not include userUniqueId");
    }

    const created = await expectSuccess({
      label: "VD-02 POST /api/vehicleDriver works without userUniqueId",
      run: () =>
        axios.post(
          backendURL + VEHICLE_DRIVER_URL,
          payload,
          authConfig(adminToken()),
        ),
    });
    createdLinkId = created.data?.data?.vehicleDriverUniqueId;
    if (!createdLinkId) {
      throw new Error("Create response missing vehicleDriverUniqueId");
    }
    if (created.data?.data?.driverLinkStatus !== "active") {
      throw new Error("Create response missing canonical driverLinkStatus");
    }
    if (created.data?.data?.assignmentStatus !== "active") {
      throw new Error("Create response missing legacy assignmentStatus alias");
    }

    const createdLink = await findLink({ vehicleUniqueId, driverUserUniqueId });
    if (!createdLink?.assignmentStartDate) {
      throw new Error("assignmentStartDate was not defaulted by the server");
    }

    const canonicalLink = await findLink({
      vehicleUniqueId,
      driverUserUniqueId,
      statusParam: { driverLinkStatus: "active" },
    });
    if (canonicalLink?.driverLinkStatus !== "active") {
      throw new Error("Canonical driverLinkStatus was not returned");
    }
    if (canonicalLink?.assignmentStatus !== "active") {
      throw new Error("Legacy assignmentStatus alias was not returned");
    }
    report.pass("VD-04 GET filters by canonical driverLinkStatus");

    const legacyLink = await findLink({
      vehicleUniqueId,
      driverUserUniqueId,
      statusParam: { assignmentStatus: "active" },
    });
    if (!legacyLink) {
      throw new Error("Legacy assignmentStatus query did not find the link");
    }
    report.pass("VD-05 GET filters by legacy assignmentStatus");

    await expectSuccess({
      label: "VD-06 legacy assignmentStatus updates driverLinkStatus",
      run: () =>
        axios.put(
          `${backendURL}${VEHICLE_DRIVER_URL}/${createdLinkId}`,
          { assignmentStatus: "inactive" },
          authConfig(adminToken()),
        ),
    });
    const afterLegacyUpdate = await findLink({
      vehicleUniqueId,
      driverUserUniqueId,
    });
    if (
      afterLegacyUpdate?.driverLinkStatus !== "inactive" ||
      afterLegacyUpdate?.assignmentStatus !== "inactive"
    ) {
      throw new Error(
        "Legacy assignmentStatus did not update the canonical driverLinkStatus",
      );
    }

    await expectSuccess({
      label: "VD-07 canonical driverLinkStatus restores active link",
      run: () =>
        axios.put(
          `${backendURL}${VEHICLE_DRIVER_URL}/${createdLinkId}`,
          { driverLinkStatus: "active" },
          authConfig(adminToken()),
        ),
    });

    await expectGuardRejection({
      label: "VD-08 conflicting canonical and legacy statuses are rejected",
      allowed: [400],
      urlIncludes: VEHICLE_DRIVER_URL,
      run: () =>
        axios.put(
          `${backendURL}${VEHICLE_DRIVER_URL}/${createdLinkId}`,
          { driverLinkStatus: "active", assignmentStatus: "inactive" },
          authConfig(adminToken()),
        ),
    });

    await expectGuardRejection({
      label: "VD-09 userUniqueId alone is rejected",
      allowed: [400],
      urlIncludes: VEHICLE_DRIVER_URL,
      run: () =>
        axios.post(
          backendURL + VEHICLE_DRIVER_URL,
          {
            vehicleUniqueId,
            userUniqueId: driverUserUniqueId,
            assignmentStartDate: new Date().toISOString(),
          },
          authConfig(adminToken()),
        ),
    });
  } catch (error) {
    report.fail("VehicleDriverCreate suite", error);
  } finally {
    if (createdLinkId) {
      try {
        await deleteLink(createdLinkId);
      } catch (error) {
        report.fail("VD-10 cleanup created vehicle-driver link", error);
      }
    }
  }

  console.log("\n── Vehicle Driver Create E2E complete ──\n");
};

module.exports = { runVehicleDriverCreateTests };

if (require.main === module) {
  runVehicleDriverCreateTests({ reset: true })
    .then(() => {
      const ok = report.summary();
      process.exit(ok ? 0 : 1);
    })
    .catch((error) => {
      console.error(
        "VehicleDriverCreate setup error:",
        error?.response?.data || error?.message || error,
      );
      report.fail("VehicleDriverCreate suite", error);
      report.summary();
      process.exit(1);
    });
}
