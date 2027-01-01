"use strict";

// E2E coverage for the fleet last-location and radius search:
//   GET /api/company/fleet?lat=&lng=&radiusKm=
//   lastLocation on every fleet row
//   POST /api/journeyRoutePoints feeds the live fleet location store
//
// Self-contained: provisions its own driver, company fleet vehicle, shipper
// batch, company bid and assignment, then pushes driver GPS route points.
// Run standalone: node E2ETests/Vehicles/FleetLocationSearch.js
// Integrated:     invoked from E2ETests/index.js after FleetMaintenanceReport.

const axios = require("axios");
const { v4: uuidv4 } = require("uuid");
const {
  backendURL,
  usersData,
  usersRoles,
  runId,
  USER_STATUS,
} = require("../constants");
const { authConfig, getUserUniqueIdByPhone } = require("../Utils");
const { ensureUser } = require("../Auth/ensureUser");
const { ensureCoreUsers } = require("../Auth/bootstrap");
const { report } = require("../Reporter");
const { expectSuccess, expectGuardRejection } = require("../Expect");
const {
  initiateCompanyProfileSetupWorkFlow,
} = require("../Company/CompanyProfileManagement");
const {
  COMPANY_BID_ENDPOINTS,
} = require("../../Routes/EndPoints/companyBid.endpoints");
const {
  COMPANY_ASSIGNMENT_ENDPOINTS,
} = require("../../Routes/EndPoints/companyAssignment.endpoints");
const {
  SHIPPER_REQUEST_ENDPOINTS,
} = require("../../Routes/EndPoints/shipperRequest.endpoints");
const { pool } = require("../../Middleware/Database.config");

const FLEET_URL = "/api/company/fleet";
const ROUTE_POINTS_URL = "/api/journeyRoutePoints";
const REGISTER_PATH = "/api/user/vehicles/driverUserUniqueId/";
const DRIVER_KEY = "vrDriverFleetLoc";

if (!usersData[DRIVER_KEY]) {
  usersData[DRIVER_KEY] = {
    fullName: `Fleet Location Driver ${runId}`,
    email: `fleet-location-${runId}@test.com`,
    phoneNumber: `+25192${runId}7`,
    roleId: usersRoles.driverRoleId,
    OTP: 101010,
    token: null,
    accountData: null,
  };
}

const companyAdminToken = () => usersData.companyAdmin?.token;
const adminToken = () =>
  usersData.admin?.token || usersData.supperAdmin?.token;
const superAdminToken = () => usersData.supperAdmin?.token;
const shipperToken = () => usersData.shipper?.token;
const driverToken = () => usersData[DRIVER_KEY]?.token;

const POINT_A = { latitude: 9.03, longitude: 38.74 };
const POINT_B = { latitude: 9.1, longitude: 38.9 };
const FAR_AWAY = { latitude: 15.0, longitude: 45.0 };

const newPlate = () =>
  `FL${String(Date.now()).slice(-7)}${String(Math.floor(Math.random() * 90) + 10)}`;

const near = (actual, expected, tolerance = 1e-6) =>
  actual !== null &&
  actual !== undefined &&
  Math.abs(Number(actual) - expected) < tolerance;

const getVehicleTypes = async () => {
  const res = await expectSuccess({
    label: "FLS setup: load vehicle types",
    run: () =>
      axios.get(
        backendURL + "/api/admin/vehicleTypes",
        authConfig(superAdminToken() || adminToken()),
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
    label: "FLS setup: register fleet vehicle",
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

const activateDriver = async (driverUserUniqueId) => {
  await expectSuccess({
    label: "FLS setup: activate test driver",
    run: () =>
      axios.put(
        `${backendURL}/api/admin/userRoleStatus/${driverUserUniqueId}`,
        {
          roleId: usersRoles.driverRoleId,
          newStatusId: USER_STATUS.ACTIVE,
          phoneNumber: usersData[DRIVER_KEY].phoneNumber,
          userRoleStatusDescription: "Activated for fleet location E2E",
        },
        authConfig(superAdminToken()),
      ),
  });
};

const createCompanyTargetBatch = async ({ vehicleTypeUniqueId }) => {
  const shippingDate = new Date();
  shippingDate.setDate(shippingDate.getDate() + 1);
  const deliveryDate = new Date();
  deliveryDate.setDate(deliveryDate.getDate() + 3);
  const shipperRequestBatchUniqueId = uuidv4();

  const res = await expectSuccess({
    label: "FLS setup: shipper creates company_target batch",
    allowed: [200, 201],
    run: () =>
      axios.post(
        backendURL + SHIPPER_REQUEST_ENDPOINTS.CREATE_REQUEST,
        {
          shipperRequestBatchUniqueId,
          numberOfVehicles: 1,
          requestMode: "company_target",
          originLocation: { ...POINT_A, description: "Addis Ababa" },
          destination: { ...POINT_B, description: "Adama" },
          shippingCost: 5000,
          shippableItemQtyInQuintal: 100,
          shippableItemName: "Fleet location cargo",
          shippingDate: shippingDate.toISOString(),
          deliveryDate: deliveryDate.toISOString(),
          vehicle: { vehicleTypeUniqueId },
        },
        authConfig(shipperToken()),
      ),
  });
  return { shipperRequestBatchUniqueId, res };
};

const getFleetList = async ({ companyUniqueId, params = {} } = {}) => {
  const query = new URLSearchParams({
    companyUniqueId,
    ...Object.fromEntries(
      Object.entries(params).map(([key, value]) => [key, String(value)]),
    ),
  }).toString();
  const res = await expectSuccess({
    label: `FLS: GET fleet list (${Object.keys(params).join(",") || "no filters"})`,
    run: () =>
      axios.get(`${backendURL}${FLEET_URL}?${query}`, authConfig(companyAdminToken())),
  });
  return res.data;
};

const postRoutePoint = async ({ journeyDecisionUniqueId, latitude, longitude }) => {
  const res = await expectSuccess({
    label: `FLS: driver posts route point (${latitude}, ${longitude})`,
    allowed: [200, 201],
    run: () =>
      axios.post(
        `${backendURL}${ROUTE_POINTS_URL}?userUniqueId=self`,
        { journeyDecisionUniqueId, latitude, longitude },
        authConfig(driverToken()),
      ),
  });
  return res.data?.data;
};

const runFleetLocationSearchTests = async ({ reset = true } = {}) => {
  if (reset) report.reset();

  console.log("\n═══════════════════════════════════════════════════");
  console.log("  FLEET LOCATION / RADIUS SEARCH E2E —", new Date().toISOString());
  console.log("═══════════════════════════════════════════════════\n");

  await ensureCoreUsers({ fetchAccount: false });
  await ensureUser({ userType: DRIVER_KEY, options: { fetchAccount: false } });

  await initiateCompanyProfileSetupWorkFlow({ userType: "companyAdmin" });
  const companyUniqueId = usersData?.companyAdmin?.companies?.[0]?.companyUniqueId;
  if (!companyUniqueId) {
    report.skip("FleetLocationSearch suite", "No company for companyAdmin");
    return;
  }

  const vehicleTypes = await getVehicleTypes();
  const vehicleTypeUniqueId = vehicleTypes[0].vehicleTypeUniqueId;
  const driverUserUniqueId = await getUserUniqueIdByPhone({
    token: adminToken(),
    phoneNumber: usersData[DRIVER_KEY].phoneNumber,
    roleId: usersRoles.driverRoleId,
  });
  if (!driverUserUniqueId) {
    throw new Error("No driver found for fleet location test");
  }
  await activateDriver(driverUserUniqueId);

  const vehicleUniqueId = await registerVehicleForDriver({
    driverUserUniqueId,
    vehicleTypeUniqueId,
    companyUniqueId,
  });

  let batchUniqueId = null;
  let assignmentUniqueId = null;
  let journeyDecisionUniqueId = null;

  try {
    // Guard: lat and lng must be sent together.
    await expectGuardRejection({
      label: "FLS-01 rejects lat without lng",
      allowed: [400],
      urlIncludes: "/api/company/fleet",
      run: () =>
        axios.get(
          `${backendURL}${FLEET_URL}?companyUniqueId=${companyUniqueId}&lat=${POINT_A.latitude}`,
          authConfig(companyAdminToken()),
        ),
    });
    await expectGuardRejection({
      label: "FLS-02 rejects lng without lat",
      allowed: [400],
      urlIncludes: "/api/company/fleet",
      run: () =>
        axios.get(
          `${backendURL}${FLEET_URL}?companyUniqueId=${companyUniqueId}&lng=${POINT_A.longitude}`,
          authConfig(companyAdminToken()),
        ),
    });
    await expectGuardRejection({
      label: "FLS-03 rejects radiusKm above the 200 km maximum",
      allowed: [400],
      urlIncludes: "/api/company/fleet",
      run: () =>
        axios.get(
          `${backendURL}${FLEET_URL}?companyUniqueId=${companyUniqueId}&lat=${POINT_A.latitude}&lng=${POINT_A.longitude}&radiusKm=500`,
          authConfig(companyAdminToken()),
        ),
    });
    await expectGuardRejection({
      label: "FLS-04 rejects an out-of-range latitude",
      allowed: [400],
      urlIncludes: "/api/company/fleet",
      run: () =>
        axios.get(
          `${backendURL}${FLEET_URL}?companyUniqueId=${companyUniqueId}&lat=120&lng=${POINT_A.longitude}`,
          authConfig(companyAdminToken()),
        ),
    });
    await expectGuardRejection({
      label: "FLS-05 rejects an unauthenticated fleet search",
      allowed: [401],
      urlIncludes: "/api/company/fleet",
      run: () =>
        axios.get(
          `${backendURL}${FLEET_URL}?companyUniqueId=${companyUniqueId}&lat=${POINT_A.latitude}&lng=${POINT_A.longitude}`,
        ),
    });

    // New vehicle has no location yet.
    const before = await getFleetList({ companyUniqueId });
    const beforeRow = (before.data || []).find(
      (row) => row.vehicleUniqueId === vehicleUniqueId,
    );
    if (!beforeRow) {
      throw new Error("New fleet vehicle missing from the fleet list");
    }
    if (beforeRow.lastLocation !== null && beforeRow.lastLocation !== undefined) {
      throw new Error(
        `New vehicle should have no location, got ${JSON.stringify(beforeRow.lastLocation)}`,
      );
    }
    report.pass("FLS-06 new fleet vehicle has lastLocation null");

    // Build a live company assignment so a driver GPS write maps to this truck.
    const { shipperRequestBatchUniqueId } = await createCompanyTargetBatch({
      vehicleTypeUniqueId,
    });
    batchUniqueId = shipperRequestBatchUniqueId;

    const bidRes = await expectSuccess({
      label: "FLS setup: company submits a bid",
      allowed: [200, 201],
      run: () =>
        axios.post(
          backendURL + COMPANY_BID_ENDPOINTS.CREATE_BID,
          {
            shipperRequestBatchUniqueId: batchUniqueId,
            companyUniqueId,
            proposedCostPerVehicle: "90000",
          },
          authConfig(companyAdminToken()),
        ),
    });
    const bidId = bidRes.data?.data?.companyBidRequestUniqueId;
    if (!bidId) {
      throw new Error("Company bid response missing companyBidRequestUniqueId");
    }

    await expectSuccess({
      label: "FLS setup: shipper accepts the company bid",
      run: () =>
        axios.patch(
          backendURL +
            COMPANY_BID_ENDPOINTS.UPDATE_BID_STATUS.replace(
              ":companyBidRequestUniqueId",
              bidId,
            ),
          { bidStatus: "accepted_by_shipper" },
          authConfig(shipperToken()),
        ),
    });

    const assignmentRes = await expectSuccess({
      label: "FLS setup: company assigns the driver and fleet truck",
      allowed: [200, 201],
      run: () =>
        axios.post(
          backendURL + COMPANY_ASSIGNMENT_ENDPOINTS.CREATE_ASSIGNMENT,
          {
            companyBidRequestUniqueId: bidId,
            vehicleUniqueId,
            driverUserUniqueId,
          },
          authConfig(companyAdminToken()),
        ),
    });
    assignmentUniqueId = assignmentRes.data?.data?.assignmentUniqueId;
    journeyDecisionUniqueId = assignmentRes.data?.data?.journeyDecisionUniqueId;
    if (!assignmentUniqueId || !journeyDecisionUniqueId) {
      throw new Error(
        "Assignment response missing assignmentUniqueId or journeyDecisionUniqueId",
      );
    }

    // GPS fix A from the driver.
    await postRoutePoint({ journeyDecisionUniqueId, ...POINT_A });

    // Fleet list shows the latest location for the vehicle.
    const listAfter = await getFleetList({ companyUniqueId });
    const rowAfter = (listAfter.data || []).find(
      (row) => row.vehicleUniqueId === vehicleUniqueId,
    );
    if (!rowAfter?.lastLocation) {
      throw new Error("Fleet row has no lastLocation after a GPS write");
    }
    if (
      !near(rowAfter.lastLocation.latitude, POINT_A.latitude, 1e-4) ||
      !near(rowAfter.lastLocation.longitude, POINT_A.longitude, 1e-4)
    ) {
      throw new Error(
        `Fleet lastLocation is wrong: ${JSON.stringify(rowAfter.lastLocation)}`,
      );
    }
    if (rowAfter.lastLocation.stale === true) {
      throw new Error("Fresh GPS fix was marked stale");
    }
    if (rowAfter.distanceKm !== undefined && rowAfter.distanceKm !== null) {
      throw new Error("Fleet row must not include distanceKm without a radius search");
    }
    report.pass("FLS-07 fleet list shows the fresh driver location");

    // Radius search around A includes the truck, nearest first.
    const nearA = await getFleetList({
      companyUniqueId,
      params: { lat: POINT_A.latitude, lng: POINT_A.longitude, radiusKm: 5 },
    });
    const nearARow = (nearA.data || []).find(
      (row) => row.vehicleUniqueId === vehicleUniqueId,
    );
    if (!nearARow) {
      throw new Error("Radius search around A did not return the truck");
    }
    if (typeof nearARow.distanceKm !== "number" || nearARow.distanceKm > 0.1) {
      throw new Error(
        `Expected distanceKm near 0, got ${nearARow.distanceKm}`,
      );
    }
    for (let i = 1; i < (nearA.data || []).length; i += 1) {
      if (nearA.data[i].distanceKm < nearA.data[i - 1].distanceKm) {
        throw new Error("Radius search results are not sorted nearest first");
      }
    }
    report.pass("FLS-08 radius search around A returns the truck with distanceKm");

    // Radius search far from the truck excludes it.
    const far = await getFleetList({
      companyUniqueId,
      params: { lat: FAR_AWAY.latitude, lng: FAR_AWAY.longitude, radiusKm: 5 },
    });
    if ((far.data || []).some((row) => row.vehicleUniqueId === vehicleUniqueId)) {
      throw new Error("Radius search far away should not return the truck");
    }
    report.pass("FLS-09 radius search far away excludes the truck");

    // Pagination still works with a radius search.
    const paged = await getFleetList({
      companyUniqueId,
      params: {
        lat: POINT_A.latitude,
        lng: POINT_A.longitude,
        radiusKm: 200,
        limit: 1,
        page: 1,
      },
    });
    if ((paged.data || []).length > 1) {
      throw new Error("Radius search ignored the limit parameter");
    }
    if (
      !paged.pagination ||
      paged.pagination.totalItems < (paged.data || []).length ||
      paged.pagination.limit !== 1
    ) {
      throw new Error(
        `Unexpected radius pagination: ${JSON.stringify(paged.pagination)}`,
      );
    }
    report.pass("FLS-10 radius search pagination reports filtered totals");

    // Driver moves to B: the fleet location follows the latest fix.
    await postRoutePoint({ journeyDecisionUniqueId, ...POINT_B });

    const nearB = await getFleetList({
      companyUniqueId,
      params: { lat: POINT_B.latitude, lng: POINT_B.longitude, radiusKm: 1 },
    });
    const nearBRow = (nearB.data || []).find(
      (row) => row.vehicleUniqueId === vehicleUniqueId,
    );
    if (!nearBRow) {
      throw new Error("Radius search around B did not return the truck");
    }
    if (
      !near(nearBRow.lastLocation?.latitude, POINT_B.latitude, 1e-4) ||
      !near(nearBRow.lastLocation?.longitude, POINT_B.longitude, 1e-4)
    ) {
      throw new Error(
        `Fleet location did not move to B: ${JSON.stringify(nearBRow.lastLocation)}`,
      );
    }
    report.pass("FLS-11 latest GPS fix replaces the earlier fleet location");

    const stillNearA = await getFleetList({
      companyUniqueId,
      params: { lat: POINT_A.latitude, lng: POINT_A.longitude, radiusKm: 1 },
    });
    if (
      (stillNearA.data || []).some(
        (row) => row.vehicleUniqueId === vehicleUniqueId,
      )
    ) {
      throw new Error("Truck still appears near A after moving to B");
    }
    report.pass("FLS-12 truck no longer appears near A after moving to B");
  } catch (error) {
    report.fail(
      "FleetLocationSearch suite",
      error?.response?.data || error,
    );
  } finally {
    // Clean up the assignment, batch and route points this suite created.
    if (assignmentUniqueId) {
      try {
        await pool.query(
          `UPDATE CompanyBidVehicleAssignment
              SET assignmentStatus = 'cancelled_by_company', assignmentDeletedAt = NOW()
            WHERE assignmentUniqueId = ?`,
          [assignmentUniqueId],
        );
      } catch (error) {
        console.log(`  ⚠ FLS cleanup (assignment) skipped: ${error.message}`);
      }
    }
    if (batchUniqueId) {
      try {
        await pool.query(
          `UPDATE ShipperRequest SET shipperRequestDeletedAt = NOW()
            WHERE shipperRequestBatchUniqueId = ?`,
          [batchUniqueId],
        );
        await pool.query(
          `UPDATE ShipperRequestBatch SET batchDeletedAt = NOW() WHERE batchUniqueId = ?`,
          [batchUniqueId],
        );
      } catch (error) {
        console.log(`  ⚠ FLS cleanup (batch) skipped: ${error.message}`);
      }
    }
    if (journeyDecisionUniqueId) {
      try {
        await pool.query(
          `DELETE FROM JourneyRoutePoints WHERE journeyDecisionUniqueId = ?`,
          [journeyDecisionUniqueId],
        );
      } catch (error) {
        console.log(`  ⚠ FLS cleanup (route points) skipped: ${error.message}`);
      }
    }
  }

  console.log("\n── Fleet Location / Radius Search E2E complete ──\n");
};

module.exports = { runFleetLocationSearchTests };

if (require.main === module) {
  runFleetLocationSearchTests({ reset: true })
    .then(() => {
      const ok = report.summary();
      process.exit(ok ? 0 : 1);
      return ok;
    })
    .catch((error) => {
      console.error(
        "FleetLocationSearch setup error:",
        error?.response?.data || error?.message || error,
      );
      report.fail("FleetLocationSearch suite", error);
      report.summary();
      process.exit(1);
    });
}
