"use strict";

// CWE-20 regression coverage for the shared write-input contract (names, email,
// geolocation, money/quantity, and wallet field ownership). Like the phone
// suite, each payload is intentionally malformed so the request must be rejected
// by the validator with a 400 before any controller, service or database work.

const axios = require("axios");
const { v4: uuidv4 } = require("uuid");
const { backendURL, usersData } = require("../constants");
const { authConfig } = require("../Utils");
const { assert } = require("../Assert");
const { expectSuccess } = require("../Expect");
const { report } = require("../Reporter");

const VALID_PHONE = "+251911000000";
const DAY_MS = 24 * 60 * 60 * 1000;

const internalsLeaked = (body) =>
  ["stack", "/app/", "MulterConfig", "make-middleware", "busboy", "node_modules"]
    .filter((marker) => body.includes(marker));

const assertRejected = async ({
  label,
  method,
  path,
  token,
  data,
  expectPattern,
}) => {
  try {
    const config = token ? authConfig(token) : { headers: {} };
    await axios.request({
      method,
      url: backendURL + path,
      data,
      ...config,
    });
    report.fail(
      label,
      new Error("expected HTTP 400 for malformed input, got success"),
    );
  } catch (error) {
    const response = error.response;
    if (!response) {
      report.fail(label, error);
      return;
    }
    if (response.status !== 400) {
      report.fail(
        label,
        new Error(`expected HTTP 400 for malformed input, got ${response.status}`),
      );
      return;
    }

    const body = JSON.stringify(response.data || {});
    const leaked = internalsLeaked(body);
    if (leaked.length > 0) {
      report.fail(
        label,
        new Error(`validation response leaked internals: ${leaked.join(", ")}`),
      );
      return;
    }

    if (expectPattern && !expectPattern.test(body)) {
      report.fail(
        label,
        new Error(
          `expected response to match ${expectPattern}, got: ${body.slice(0, 200)}`,
        ),
      );
      return;
    }

    report.pass(label);
  }
};

const shipperRequestPayload = (overrides = {}) => ({
  shipperRequestBatchUniqueId: uuidv4(),
  numberOfVehicles: 1,
  shippingDate: new Date(Date.now() + DAY_MS).toISOString(),
  deliveryDate: new Date(Date.now() + 2 * DAY_MS).toISOString(),
  shippingCost: 1000,
  shippableItemQtyInQuintal: 1,
  shippableItemName: "IV Cargo",
  originLocation: { latitude: 9, longitude: 38.7, description: "IV Origin" },
  destination: { latitude: 9.1, longitude: 38.8, description: "IV Destination" },
  vehicle: { vehicleTypeUniqueId: uuidv4() },
  ...overrides,
});

const runInputValidationTests = async () => {
  console.log("\n── Write input validation (CWE-20) ──");

  const adminToken = usersData?.supperAdmin?.token;
  const driverToken = usersData?.driver?.token;

  // ── Names / email ─────────────────────────────────────────────────────────
  await assertRejected({
    label: "IV-01 createUser rejects overlong fullName",
    method: "post",
    path: "/api/user/createUser",
    data: {
      phoneNumber: VALID_PHONE,
      roleId: 1,
      fullName: "N".repeat(300),
    },
    expectPattern: /fullName/i,
  });

  await assertRejected({
    label: "IV-02 createUser rejects control characters in fullName",
    method: "post",
    path: "/api/user/createUser",
    data: {
      phoneNumber: VALID_PHONE,
      roleId: 1,
      fullName: "Bad\u0000Name",
    },
    expectPattern: /fullName/i,
  });

  await assertRejected({
    label: "IV-03 createUser rejects malformed email",
    method: "post",
    path: "/api/user/createUser",
    data: {
      phoneNumber: VALID_PHONE,
      roleId: 1,
      fullName: "IV Email",
      email: "not-an-email",
    },
    expectPattern: /email/i,
  });

  // ── Geolocation / money / dates (shipper request) ─────────────────────────
  if (!adminToken) {
    report.skip("IV-04 shipper request rejects latitude 91", "no admin token");
    report.skip("IV-05 shipper request rejects reversed dates", "no admin token");
    report.skip("IV-06 shipper request rejects negative cost", "no admin token");
    report.skip("IV-07 shipper request rejects oversized quantity", "no admin token");
  } else {
    await assertRejected({
      label: "IV-04 shipper request rejects latitude 91",
      method: "post",
      path: "/api/shipperRequest/createRequest",
      token: adminToken,
      data: shipperRequestPayload({
        originLocation: { latitude: 91, longitude: 38.7, description: "IV Origin" },
      }),
      expectPattern: /latitude/i,
    });

    await assertRejected({
      label: "IV-05 shipper request rejects reversed dates",
      method: "post",
      path: "/api/shipperRequest/createRequest",
      token: adminToken,
      data: shipperRequestPayload({
        shippingDate: new Date(Date.now() + 3 * DAY_MS).toISOString(),
        deliveryDate: new Date(Date.now() + DAY_MS).toISOString(),
      }),
      expectPattern: /deliveryDate/i,
    });

    await assertRejected({
      label: "IV-06 shipper request rejects negative cost",
      method: "post",
      path: "/api/shipperRequest/createRequest",
      token: adminToken,
      data: shipperRequestPayload({ shippingCost: -100 }),
      expectPattern: /shippingCost/i,
    });

    await assertRejected({
      label: "IV-07 shipper request rejects oversized quantity",
      method: "post",
      path: "/api/shipperRequest/createRequest",
      token: adminToken,
      data: shipperRequestPayload({ shippableItemQtyInQuintal: 1e14 }),
      expectPattern: /shippableItemQtyInQuintal/i,
    });
  }

  // ── Driver current location ───────────────────────────────────────────────
  if (!driverToken) {
    report.skip("IV-08 driver request rejects latitude 91", "no driver token");
  } else {
    await assertRejected({
      label: "IV-08 driver request rejects latitude 91",
      method: "post",
      path: "/api/driver/request",
      token: driverToken,
      data: { currentLocation: { latitude: 91, longitude: 38.7 } },
      expectPattern: /latitude/i,
    });
  }

  // ── Bounded master-data strings ───────────────────────────────────────────
  if (!adminToken) {
    report.skip("IV-09 vehicle create rejects overlong licensePlate", "no admin token");
    report.skip(
      "IV-10 financial account rejects overlong institutionName",
      "no admin token",
    );
  } else {
    await assertRejected({
      label: "IV-09 vehicle create rejects overlong licensePlate",
      method: "post",
      path: `/api/user/vehicles/driverUserUniqueId/${uuidv4()}`,
      token: adminToken,
      data: {
        vehicleTypeUniqueId: uuidv4(),
        licensePlate: "P".repeat(60),
        color: "White",
      },
      expectPattern: /licensePlate/i,
    });

    await assertRejected({
      label: "IV-10 financial account rejects overlong institutionName",
      method: "post",
      path: "/api/finance/financialInstitutionAccount",
      token: adminToken,
      data: {
        institutionName: "I".repeat(120),
        accountNumber: "1234567890",
        accountHolderName: "IV Holder",
      },
      expectPattern: /institutionName/i,
    });
  }

  // ── Wallet field ownership (mass assignment guard) ────────────────────────
  if (!adminToken) {
    report.skip(
      "IV-11 userBalance rejects client-supplied netBalance",
      "no admin token",
    );
  } else {
    await assertRejected({
      label: "IV-11 userBalance rejects client-supplied netBalance",
      method: "post",
      path: "/api/finance/userBalance",
      token: adminToken,
      data: {
        driverUniqueId: uuidv4(),
        // Deliberately no amount/addOrDeduct: the old schema let a caller write
        // netBalance directly. The new contract requires the movement inputs.
        netBalance: 999999,
        userUniqueId: uuidv4(),
      },
      expectPattern: /amount|addOrDeduct/i,
    });
  }

  console.log("\n✅ Write input validation tests complete\n");
};

module.exports = { runInputValidationTests };
