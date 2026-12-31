"use strict";

// E2E coverage for the fleet maintenance, report, and location endpoints:
//   POST/GET/PATCH/DELETE /api/company/fleet/:companyVehicleUniqueId/maintenance
//   GET /api/company/fleet?maintenanceDue=true
//   GET /api/company/fleet/report
//   GET /api/company/fleet/:companyVehicleUniqueId/location
//
// Self-contained: provisions its own driver, company, and fleet vehicle.
// Run standalone: node E2ETests/Vehicles/FleetMaintenanceReport.js
// Integrated:     invoked from E2ETests/index.js after FleetDriverReplace.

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

const FLEET_URL = "/api/company/fleet";
const REGISTER_PATH = "/api/user/vehicles/driverUserUniqueId/";
// Use the vrDriver prefix so ensureUser provisions it as a dynamic throwaway user.
const DRIVER_KEY = "vrDriverFmr";

if (!usersData[DRIVER_KEY]) {
  usersData[DRIVER_KEY] = {
    fullName: `Fleet Maintenance Driver ${runId}`,
    email: `fleet-maintenance-${runId}@test.com`,
    phoneNumber: `+25193${runId}1`,
    roleId: usersRoles.driverRoleId,
    OTP: 101010,
    token: null,
    accountData: null,
  };
}

const companyAdminToken = () => usersData.companyAdmin?.token;
const adminToken = () =>
  usersData.admin?.token || usersData.supperAdmin?.token;
const driverToken = () => usersData[DRIVER_KEY]?.token;

const today = () => new Date().toISOString().slice(0, 10);

const newPlate = () =>
  `FM${String(Date.now()).slice(-7)}${String(Math.floor(Math.random() * 90) + 10)}`;

const getVehicleTypes = async () => {
  const res = await expectSuccess({
    label: "FMR setup: load vehicle types",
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

const registerVehicleForDriver = async ({
  driverUserUniqueId,
  vehicleTypeUniqueId,
  companyUniqueId,
}) => {
  const res = await expectSuccess({
    label: "FMR setup: register fleet vehicle",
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
    label: "FMR setup: read company fleet row",
    run: () =>
      axios.get(
        `${backendURL}${FLEET_URL}?companyUniqueId=${companyUniqueId}&vehicleUniqueId=${vehicleUniqueId}`,
        authConfig(companyAdminToken()),
      ),
  });
  return res.data?.data?.[0] || null;
};

const runFleetMaintenanceReportTests = async ({ reset = true } = {}) => {
  if (reset) report.reset();

  console.log("\n═══════════════════════════════════════════════════");
  console.log("  FLEET MAINTENANCE / REPORT / LOCATION E2E —", new Date().toISOString());
  console.log("═══════════════════════════════════════════════════\n");

  await ensureCoreUsers({ fetchAccount: false });
  await ensureUser({ userType: DRIVER_KEY, options: { fetchAccount: false } });

  await getCompanies({ userType: "companyAdmin" });
  const company = await createCompanies({ userType: "companyAdmin" });
  const companyUniqueId =
    company?.data?.companyUniqueId || company?.companyUniqueId;
  if (!companyUniqueId) {
    report.skip("FleetMaintenanceReport suite", "No company for companyAdmin");
    return;
  }

  const vehicleTypes = await getVehicleTypes();
  const driverUserUniqueId = await getUserUniqueIdByPhone({
    token: adminToken(),
    phoneNumber: usersData[DRIVER_KEY].phoneNumber,
    roleId: usersRoles.driverRoleId,
  });
  if (!driverUserUniqueId) {
    throw new Error("No driver found for fleet maintenance test");
  }

  const vehicleUniqueId = await registerVehicleForDriver({
    driverUserUniqueId,
    vehicleTypeUniqueId: vehicleTypes[0].vehicleTypeUniqueId,
    companyUniqueId,
  });
  const fleet = await getFleetRow({ companyUniqueId, vehicleUniqueId });
  if (!fleet?.companyVehicleUniqueId) {
    throw new Error("Fleet row for maintenance test was not created");
  }

  const fleetId = fleet.companyVehicleUniqueId;
  const maintenanceUrl = `${backendURL}${FLEET_URL}/${fleetId}/maintenance`;
  const locationUrl = `${backendURL}${FLEET_URL}/${fleetId}/location`;
  const reportUrl = `${backendURL}${FLEET_URL}/report`;
  const listUrl = `${backendURL}${FLEET_URL}?companyUniqueId=${companyUniqueId}`;

  try {
    // Guard: no token.
    await expectGuardRejection({
      label: "FMR-01 rejects maintenance request with no token",
      allowed: [401],
      urlIncludes: `/fleet/${fleetId}/maintenance`,
      run: () => axios.get(maintenanceUrl),
    });

    // Guard: driver token is not a fleet manager.
    await expectGuardRejection({
      label: "FMR-02 rejects maintenance write by a driver token",
      allowed: [403],
      urlIncludes: `/fleet/${fleetId}/maintenance`,
      run: () =>
        axios.post(
          maintenanceUrl,
          { maintenanceType: "service", maintenanceDate: today() },
          authConfig(driverToken()),
        ),
    });

    // Guard: invalid body.
    await expectGuardRejection({
      label: "FMR-03 rejects maintenance with an invalid type",
      allowed: [400],
      urlIncludes: `/fleet/${fleetId}/maintenance`,
      run: () =>
        axios.post(
          maintenanceUrl,
          { maintenanceType: "not-a-type", maintenanceDate: today() },
          authConfig(companyAdminToken()),
        ),
    });

    // Guard: unknown fleet row.
    await expectGuardRejection({
      label: "FMR-04 rejects maintenance for an unknown fleet row",
      allowed: [404],
      urlIncludes: "/maintenance",
      run: () =>
        axios.get(
          `${backendURL}${FLEET_URL}/${uuidv4()}/maintenance`,
          authConfig(companyAdminToken()),
        ),
    });

    // Empty history first.
    const emptyList = await expectSuccess({
      label: "FMR-05 lists empty maintenance history",
      run: () => axios.get(maintenanceUrl, authConfig(companyAdminToken())),
    });
    if (!Array.isArray(emptyList.data?.data) || emptyList.data.data.length !== 0) {
      throw new Error("New fleet vehicle should have an empty maintenance list");
    }

    // Create a due maintenance record.
    const created = await expectSuccess({
      label: "FMR-06 company admin adds a due maintenance record",
      allowed: [200, 201],
      run: () =>
        axios.post(
          maintenanceUrl,
          {
            maintenanceType: "repair",
            maintenanceDate: today(),
            odometerKm: 12500,
            cost: 500,
            vendor: "Test Garage",
            notes: "E2E record",
            nextDueDate: "2020-01-01",
          },
          authConfig(companyAdminToken()),
        ),
    });
    const record = created.data?.data;
    if (!record?.maintenanceUniqueId) {
      throw new Error("Create maintenance response missing maintenanceUniqueId");
    }
    if (Number(record.cost) !== 500) {
      throw new Error(`Expected maintenance cost 500, got ${record.cost}`);
    }

    // List contains it.
    const list = await expectSuccess({
      label: "FMR-07 maintenance history returns the new record",
      run: () => axios.get(maintenanceUrl, authConfig(companyAdminToken())),
    });
    if (!list.data?.data?.some((r) => r.maintenanceUniqueId === record.maintenanceUniqueId)) {
      throw new Error("Maintenance list does not include the created record");
    }

    // Fleet list marks the vehicle service-due and maintenanceDue filter finds it.
    const fleetAfter = await getFleetRow({ companyUniqueId, vehicleUniqueId });
    if (fleetAfter?.serviceDue !== true) {
      throw new Error("Fleet row should be serviceDue after a past nextDueDate");
    }
    const dueList = await expectSuccess({
      label: "FMR-08 maintenanceDue filter returns the due vehicle",
      run: () =>
        axios.get(`${listUrl}&maintenanceDue=true`, authConfig(companyAdminToken())),
    });
    if (!dueList.data?.data?.some((v) => v.companyVehicleUniqueId === fleetId)) {
      throw new Error("maintenanceDue filter did not include the due vehicle");
    }

    // Report includes the maintenance cost.
    const reportRes = await expectSuccess({
      label: "FMR-09 fleet report includes maintenance cost",
      run: () =>
        axios.get(
          `${reportUrl}?companyUniqueId=${companyUniqueId}&fromDate=${today()}&toDate=${today()}`,
          authConfig(companyAdminToken()),
        ),
    });
    const reportVehicle = reportRes.data?.data?.vehicles?.find(
      (v) => v.vehicleUniqueId === vehicleUniqueId,
    );
    if (!reportVehicle) {
      throw new Error("Fleet report does not include the test vehicle");
    }
    if (Number(reportVehicle.maintenanceCost) < 500) {
      throw new Error(
        `Expected report maintenanceCost >= 500, got ${reportVehicle.maintenanceCost}`,
      );
    }

    // Location returns no data for a brand-new vehicle.
    const locationRes = await expectSuccess({
      label: "FMR-10 location endpoint returns no live fix for a new vehicle",
      run: () => axios.get(locationUrl, authConfig(companyAdminToken())),
    });
    if (locationRes.data?.data !== null) {
      throw new Error("Expected null location data for a vehicle with no GPS");
    }

    // Update the record.
    const updated = await expectSuccess({
      label: "FMR-11 company admin updates maintenance cost and notes",
      run: () =>
        axios.patch(
          `${maintenanceUrl}/${record.maintenanceUniqueId}`,
          { cost: 750, notes: "Updated E2E record" },
          authConfig(companyAdminToken()),
        ),
    });
    if (Number(updated.data?.data?.cost) !== 750) {
      throw new Error("Updated maintenance cost was not saved");
    }

    // Delete the record (soft delete).
    await expectSuccess({
      label: "FMR-12 company admin removes the maintenance record",
      run: () =>
        axios.delete(
          `${maintenanceUrl}/${record.maintenanceUniqueId}`,
          authConfig(companyAdminToken()),
        ),
    });
    const afterDeleteList = await expectSuccess({
      label: "FMR-13 maintenance history is empty after delete",
      run: () => axios.get(maintenanceUrl, authConfig(companyAdminToken())),
    });
    if (
      afterDeleteList.data?.data?.some(
        (r) => r.maintenanceUniqueId === record.maintenanceUniqueId,
      )
    ) {
      throw new Error("Deleted maintenance record still appears in the list");
    }
    const fleetCleared = await getFleetRow({ companyUniqueId, vehicleUniqueId });
    if (fleetCleared?.serviceDue === true) {
      throw new Error("Fleet row should not be serviceDue after deleting the due record");
    }
  } catch (error) {
    report.fail("FleetMaintenanceReport suite", error);
  }

  console.log("\n── Fleet Maintenance / Report / Location E2E complete ──\n");
};

module.exports = { runFleetMaintenanceReportTests };

if (require.main === module) {
  runFleetMaintenanceReportTests({ reset: true })
    .then(() => {
      const ok = report.summary();
      process.exit(ok ? 0 : 1);
      return ok;
    })
    .catch((error) => {
      console.error(
        "FleetMaintenanceReport setup error:",
        error?.response?.data || error?.message || error,
      );
      report.fail("FleetMaintenanceReport suite", error);
      report.summary();
      process.exit(1);
    });
}
