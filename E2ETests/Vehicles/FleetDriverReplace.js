"use strict";

// E2E coverage for POST /api/company/fleet/:companyVehicleUniqueId/replace-driver
//
// Self-contained: provisions its own drivers and company fleet vehicles.
// Run standalone: node E2ETests/Vehicles/FleetDriverReplace.js
// Integrated:     invoked from E2ETests/index.js after the VehicleDriverCreate suite.

const axios = require("axios");
const { v4: uuidv4 } = require("uuid");
const { backendURL, usersData, usersRoles, runId } = require("../constants");
const { authConfig, getUserUniqueIdByPhone } = require("../Utils");
const { ensureUser } = require("../Auth/ensureUser");
const { ensureCoreUsers } = require("../Auth/bootstrap");
const { report } = require("../Reporter");
const { expectSuccess, expectGuardRejection } = require("../Expect");
const {
  getCompanies,
  createCompanies,
} = require("../Company/CompanyProfileManagement");
const { pool } = require("../../Middleware/Database.config");

const REGISTER_PATH = "/api/user/vehicles/driverUserUniqueId/";
const FLEET_URL = "/api/company/fleet";
const VEHICLE_DRIVER_URL = "/api/vehicleDriver";

const DRIVER_KEYS = ["fdrDriverA", "fdrDriverB"];

DRIVER_KEYS.forEach((key, index) => {
  if (!usersData[key]) {
    usersData[key] = {
      fullName: `Fleet Driver Replace ${index + 1} ${runId}`,
      email: `fleet-driver-replace-${index + 1}+${runId}@test.com`,
      phoneNumber: `+25195${runId}${index + 1}`,
      roleId: usersRoles.driverRoleId,
      OTP: 101010,
      token: null,
      accountData: null,
    };
  }
});

const companyAdminToken = () => usersData.companyAdmin?.token;
const adminToken = () =>
  usersData.admin?.token || usersData.supperAdmin?.token;
const driverToken = (key) => usersData[key]?.token;

let plateCounter = 0;
const newPlate = () => {
  plateCounter += 1;
  return `FR${String(Date.now()).slice(-7)}${String(plateCounter).padStart(2, "0")}`;
};

const driverUidByPhone = async (key) => {
  const userUniqueId = await getUserUniqueIdByPhone({
    token: adminToken(),
    phoneNumber: usersData[key].phoneNumber,
    roleId: usersRoles.driverRoleId,
  });
  if (!userUniqueId) {
    throw new Error(`No driver found for ${key}`);
  }
  usersData[key].userUniqueId = userUniqueId;
  return userUniqueId;
};

const getVehicleTypes = async () => {
  const res = await expectSuccess({
    label: "FDR setup: load vehicle types",
    run: () =>
      axios.get(
        backendURL + "/api/admin/vehicleTypes",
        authConfig(usersData.supperAdmin?.token || adminToken()),
      ),
  });
  const types = res.data?.data;
  if (!Array.isArray(types) || types.length === 0) {
    throw new Error("No seeded vehicle types available");
  }
  return types;
};

const registerVehicleForDriver = async ({ driverUserUniqueId, vehicleTypeUniqueId, companyUniqueId }) => {
  const res = await expectSuccess({
    label: `FDR setup: register vehicle for ${driverUserUniqueId.slice(0, 8)}`,
    run: () =>
      axios.post(
        backendURL + REGISTER_PATH + encodeURIComponent(driverUserUniqueId),
        {
          vehicleTypeUniqueId,
          licensePlate: newPlate(),
          color: "White",
          isDriverOwnerOfVehicle: false,
          companyUniqueId,
        },
        authConfig(companyAdminToken()),
      ),
  });
  const vehicleUniqueId = res.data?.data?.vehicleUniqueId;
  if (!vehicleUniqueId) {
    throw new Error("Vehicle registration response missing vehicleUniqueId");
  }
  return vehicleUniqueId;
};

const getFleetRow = async ({ companyUniqueId, vehicleUniqueId }) => {
  const res = await expectSuccess({
    label: "FDR setup: read company fleet row",
    run: () =>
      axios.get(
        `${backendURL}${FLEET_URL}?companyUniqueId=${companyUniqueId}&vehicleUniqueId=${vehicleUniqueId}`,
        authConfig(companyAdminToken()),
      ),
  });
  return res.data?.data?.[0] || null;
};

const getDriverLinks = async (vehicleUniqueId) => {
  const res = await expectSuccess({
    label: "FDR setup: read vehicle driver links",
    run: () =>
      axios.get(
        `${backendURL}${VEHICLE_DRIVER_URL}?vehicleUniqueId=${vehicleUniqueId}&limit=20`,
        authConfig(adminToken()),
      ),
  });
  return res.data?.data || [];
};

const runFleetDriverReplaceTests = async ({ reset = true } = {}) => {
  if (reset) report.reset();

  console.log("\n═══════════════════════════════════════════════════");
  console.log("  FLEET DRIVER REPLACE E2E —", new Date().toISOString());
  console.log("═══════════════════════════════════════════════════\n");

  await ensureCoreUsers({ fetchAccount: false });
  for (const key of DRIVER_KEYS) {
    await ensureUser({ userType: key, options: { fetchAccount: false } });
  }

  await getCompanies({ userType: "companyAdmin" });
  const company = await createCompanies({ userType: "companyAdmin" });
  const companyUniqueId =
    company?.data?.companyUniqueId || company?.companyUniqueId;
  if (!companyUniqueId) {
    report.skip("FleetDriverReplace suite", "No company for companyAdmin");
    return;
  }

  const vehicleTypes = await getVehicleTypes();
  const driverA = await driverUidByPhone(DRIVER_KEYS[0]);
  const driverB = await driverUidByPhone(DRIVER_KEYS[1]);

  // Vehicles for both drivers, both in the company's active fleet.
  const vehicleA = await registerVehicleForDriver({
    driverUserUniqueId: driverA,
    vehicleTypeUniqueId: vehicleTypes[0].vehicleTypeUniqueId,
    companyUniqueId,
  });
  const vehicleB = await registerVehicleForDriver({
    driverUserUniqueId: driverB,
    vehicleTypeUniqueId: vehicleTypes[0].vehicleTypeUniqueId,
    companyUniqueId,
  });
  const fleetA = await getFleetRow({ companyUniqueId, vehicleUniqueId: vehicleA });
  if (!fleetA?.companyVehicleUniqueId) {
    throw new Error("Fleet row for vehicle A was not created");
  }
  const replaceUrl = (fleetId) =>
    `${backendURL}${FLEET_URL}/${fleetId}/replace-driver`;

  try {
    // Guard: driver B already holds an active fleet link on vehicle B.
    await expectGuardRejection({
      label: "FDR-01 rejects a driver who already has another active fleet link",
      allowed: [409],
      urlIncludes: "/replace-driver",
      run: () =>
        axios.post(
          replaceUrl(fleetA.companyVehicleUniqueId),
          { driverUserUniqueId: driverB },
          authConfig(companyAdminToken()),
        ),
    });

    // Free driver B by removing the active link on vehicle B.
    const bLinks = await getDriverLinks(vehicleB);
    const bActive = bLinks.find((l) => l.driverLinkStatus === "active");
    if (!bActive) {
      throw new Error("Driver B does not have an active link on vehicle B");
    }
    await expectSuccess({
      label: "FDR setup: free driver B from vehicle B",
      run: () =>
        axios.delete(
          `${backendURL}${VEHICLE_DRIVER_URL}/${bActive.vehicleDriverUniqueId}`,
          authConfig(adminToken()),
        ),
    });

    // Success: replace driver A with driver B on vehicle A.
    const replaced = await expectSuccess({
      label: "FDR-02 company admin replaces the fleet driver",
      run: () =>
        axios.post(
          replaceUrl(fleetA.companyVehicleUniqueId),
          {
            driverUserUniqueId: driverB,
            assignmentStartDate: new Date().toISOString().slice(0, 10),
          },
          authConfig(companyAdminToken()),
        ),
    });
    const data = replaced.data?.data || {};
    if (data.driverUserUniqueId !== driverB) {
      throw new Error("Replace response has the wrong driverUserUniqueId");
    }
    if (data.driverLinkStatus !== "active") {
      throw new Error("Replace response driverLinkStatus is not active");
    }
    if (!data.vehicleDriverUniqueId) {
      throw new Error("Replace response missing vehicleDriverUniqueId");
    }
    if (data.previousDriverUserUniqueId !== driverA) {
      throw new Error("Replace response has the wrong previousDriverUserUniqueId");
    }

    // DB check: old link inactive with an end date, new link active.
    const [linksA] = await pool.query(
      `SELECT vehicleDriverUniqueId, driverUserUniqueId, driverLinkStatus, assignmentEndDate
         FROM VehicleDriver
        WHERE vehicleUniqueId = ? AND vehicleDriverDeletedAt IS NULL
        ORDER BY vehicleDriverCreatedAt ASC`,
      [vehicleA],
    );
    const oldLink = linksA.find((l) => l.driverUserUniqueId === driverA);
    const newLink = linksA.find(
      (l) => l.vehicleDriverUniqueId === data.vehicleDriverUniqueId,
    );
    if (!oldLink || oldLink.driverLinkStatus !== "inactive" || !oldLink.assignmentEndDate) {
      throw new Error("Old driver link was not closed as inactive with an end date");
    }
    if (!newLink || newLink.driverLinkStatus !== "active" || newLink.driverUserUniqueId !== driverB) {
      throw new Error("New driver link was not created as active for driver B");
    }
    report.pass("FDR-03 old link inactive, new link active");

    // Fleet list shows the new driver.
    const fleetAfter = await getFleetRow({ companyUniqueId, vehicleUniqueId: vehicleA });
    if (fleetAfter?.driverUserUniqueId !== driverB) {
      throw new Error("Fleet list does not show the new driver");
    }
    report.pass("FDR-04 fleet list shows the new driver");

    // Guard: same driver again -> 400.
    await expectGuardRejection({
      label: "FDR-05 rejects the driver who is already linked",
      allowed: [400],
      urlIncludes: "/replace-driver",
      run: () =>
        axios.post(
          replaceUrl(fleetA.companyVehicleUniqueId),
          { driverUserUniqueId: driverB },
          authConfig(companyAdminToken()),
        ),
    });

    // Guard: bad body -> 400.
    await expectGuardRejection({
      label: "FDR-06 rejects an invalid driverUserUniqueId",
      allowed: [400],
      urlIncludes: "/replace-driver",
      run: () =>
        axios.post(
          replaceUrl(fleetA.companyVehicleUniqueId),
          { driverUserUniqueId: "not-a-uuid" },
          authConfig(companyAdminToken()),
        ),
    });

    // Guard: unknown fleet row -> 404.
    await expectGuardRejection({
      label: "FDR-07 rejects an unknown companyVehicleUniqueId",
      allowed: [404],
      urlIncludes: "/replace-driver",
      run: () =>
        axios.post(
          replaceUrl(uuidv4()),
          { driverUserUniqueId: driverA },
          authConfig(companyAdminToken()),
        ),
    });

    // Guard: inactive fleet vehicle -> 409.
    await expectSuccess({
      label: "FDR setup: mark vehicle A inactive",
      run: () =>
        axios.patch(
          `${backendURL}${FLEET_URL}/${fleetA.companyVehicleUniqueId}`,
          { fleetAvailabilityStatus: "inactive" },
          authConfig(companyAdminToken()),
        ),
    });
    await expectGuardRejection({
      label: "FDR-08 rejects an inactive fleet vehicle",
      allowed: [409],
      urlIncludes: "/replace-driver",
      run: () =>
        axios.post(
          replaceUrl(fleetA.companyVehicleUniqueId),
          { driverUserUniqueId: driverA },
          authConfig(companyAdminToken()),
        ),
    });
    await expectSuccess({
      label: "FDR setup: reactivate vehicle A",
      run: () =>
        axios.patch(
          `${backendURL}${FLEET_URL}/${fleetA.companyVehicleUniqueId}`,
          { fleetAvailabilityStatus: "active" },
          authConfig(companyAdminToken()),
        ),
    });

    // Guard: driver token -> 403, no token -> 401.
    await expectGuardRejection({
      label: "FDR-09 rejects a driver token",
      allowed: [403],
      urlIncludes: "/replace-driver",
      run: () =>
        axios.post(
          replaceUrl(fleetA.companyVehicleUniqueId),
          { driverUserUniqueId: driverA },
          authConfig(driverToken(DRIVER_KEYS[0])),
        ),
    });
    await expectGuardRejection({
      label: "FDR-10 rejects a request with no token",
      allowed: [401],
      urlIncludes: "/replace-driver",
      run: () =>
        axios.post(replaceUrl(fleetA.companyVehicleUniqueId), {
          driverUserUniqueId: driverA,
        }),
    });

    // Platform admin can also replace.
    await expectSuccess({
      label: "FDR-11 platform admin replaces the fleet driver",
      run: () =>
        axios.post(
          replaceUrl(fleetA.companyVehicleUniqueId),
          { driverUserUniqueId: driverA },
          authConfig(adminToken()),
        ),
    });
  } catch (error) {
    report.fail("FleetDriverReplace suite", error);
  }

  console.log("\n── Fleet Driver Replace E2E complete ──\n");
};

module.exports = { runFleetDriverReplaceTests };

if (require.main === module) {
  runFleetDriverReplaceTests({ reset: true })
    .then(() => {
      const ok = report.summary();
      process.exit(ok ? 0 : 1);
      return ok;
    })
    .catch((error) => {
      console.error(
        "FleetDriverReplace setup error:",
        error?.response?.data || error?.message || error,
      );
      report.fail("FleetDriverReplace suite", error);
      report.summary();
      process.exit(1);
    });
}
