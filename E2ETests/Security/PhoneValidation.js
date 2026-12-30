"use strict";

// CWE-20 regression coverage for the shared phone-number contract. These cases
// intentionally stop at the validator: each payload is malformed, so a 400 must
// be returned before any controller/service/database work happens.

const axios = require("axios");
const FormData = require("form-data");
const { v4: uuidv4 } = require("uuid");
const { backendURL, usersData } = require("../constants");
const { authConfig } = require("../Utils");
const { assert } = require("../Assert");
const { expectSuccess } = require("../Expect");
const { report } = require("../Reporter");

const INVALID_PHONE = "+2519-ASFDASFSAD";

const assertRejected = async ({ label, method, path, token, data, form }) => {
  try {
    const config = token ? authConfig(token) : { headers: {} };
    if (form) {
      Object.assign(config.headers, form.getHeaders());
    }
    await axios.request({
      method,
      url: backendURL + path,
      data: form || data,
      ...config,
    });
    report.fail(
      label,
      new Error("expected HTTP 400 for a malformed phone number, got success"),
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
        new Error(
          `expected HTTP 400 for a malformed phone number, got ${response.status}`,
        ),
      );
      return;
    }

    const body = JSON.stringify(response.data || {});
    const leaked = [
      "stack",
      "/app/",
      "MulterConfig",
      "make-middleware",
      "busboy",
      "node_modules",
    ].filter((marker) => body.includes(marker));
    if (leaked.length > 0) {
      report.fail(
        label,
        new Error(`validation response leaked internals: ${leaked.join(", ")}`),
      );
      return;
    }

    if (!/phone/i.test(body)) {
      report.fail(
        label,
        new Error(`expected a phone validation message, got: ${body}`),
      );
      return;
    }

    report.pass(label);
  }
};

const runPhoneValidationTests = async () => {
  console.log("\n── Phone validation (CWE-20) ──");

  const adminToken = usersData?.supperAdmin?.token;
  const driverToken = usersData?.driver?.token;
  // The delivery route only requires an authenticated caller; fall back to the
  // admin token so this validator probe does not depend on shipper setup order.
  const deliveryToken = usersData?.shipper?.token || adminToken;

  // Public registration.
  await assertRejected({
    label: "PV-01 public createUser rejects malformed phone",
    method: "post",
    path: "/api/user/createUser",
    data: {
      phoneNumber: INVALID_PHONE,
      roleId: 1,
      fullName: "PV Invalid",
    },
  });

  // OTP login.
  await assertRejected({
    label: "PV-02 login rejects malformed phone",
    method: "post",
    path: "/api/user/loginUser",
    data: { phoneNumber: INVALID_PHONE },
  });

  // Company contact phone (write path).
  if (!adminToken) {
    report.skip("PV-03 company create rejects malformed companyPhone", "no admin token");
  } else {
    await assertRejected({
      label: "PV-03 company create rejects malformed companyPhone",
      method: "post",
      path: "/api/company/companies",
      token: adminToken,
      data: {
        companyName: `PV Invalid Company ${Date.now()}`,
        companyPhone: INVALID_PHONE,
      },
    });
  }

  // On-behalf shipper creation: the controller passes shipperPhoneNumber to
  // createUser(), so the validator must stop a malformed value first.
  if (!adminToken) {
    report.skip(
      "PV-07 on-behalf shipper request rejects malformed shipperPhoneNumber",
      "no admin token",
    );
  } else {
    const day = 24 * 60 * 60 * 1000; // ms per day
    const twoDays = day + day;
    await assertRejected({
      label: "PV-07 on-behalf shipper request rejects malformed shipperPhoneNumber",
      method: "post",
      path: "/api/shipperRequest/createRequest",
      token: adminToken,
      data: {
        shipperRequestBatchUniqueId: uuidv4(),
        numberOfVehicles: 1,
        shippingDate: new Date(Date.now() + day).toISOString(),
        deliveryDate: new Date(Date.now() + twoDays).toISOString(),
        shippingCost: 1000,
        shippableItemQtyInQuintal: 1,
        shippableItemName: "PV Invalid Shipper",
        shipperPhoneNumber: INVALID_PHONE,
        originLocation: { latitude: 9, longitude: 38.7, description: "PV Origin" },
        destination: { latitude: 9.1, longitude: 38.8, description: "PV Destination" },
        vehicle: { vehicleTypeUniqueId: uuidv4() },
      },
    });
  }

  // Street pickup: the schema previously accepted any body shape.
  if (!driverToken) {
    report.skip("PV-04 takeFromStreet rejects malformed phoneNumber", "no driver token");
  } else {
    await assertRejected({
      label: "PV-04 takeFromStreet rejects malformed phoneNumber",
      method: "post",
      path: "/api/driver/takeFromStreet",
      token: driverToken,
      data: { phoneNumber: INVALID_PHONE },
    });
  }

  // Driver queue check-in: shipperPhoneNumber can create a shipper account.
  if (!driverToken) {
    report.skip(
      "PV-05 queue check-in rejects malformed shipperPhoneNumber",
      "no driver token",
    );
  } else {
    await assertRejected({
      label: "PV-05 queue check-in rejects malformed shipperPhoneNumber",
      method: "post",
      path: "/api/queue/driver/checkin",
      token: driverToken,
      data: {
        queueOrganizationUniqueId: uuidv4(),
        vehicleDriverUniqueId: uuidv4(),
        shipperPhoneNumber: INVALID_PHONE,
      },
    });
  }

  // Delivery confirmation: receiverPhoneNumber can create a receiver account.
  if (!deliveryToken) {
    report.skip(
      "PV-06 delivery confirmation rejects malformed receiverPhoneNumber",
      "no authenticated token",
    );
  } else {
    const form = new FormData();
    form.append("journeyUniqueId", uuidv4());
    form.append("receiverPhoneNumber", INVALID_PHONE);
    form.append("receiverFullName", "PV Invalid Receiver");
    await assertRejected({
      label: "PV-06 delivery confirmation rejects malformed receiverPhoneNumber",
      method: "post",
      path: "/api/deliveryConfirmations",
      token: deliveryToken,
      form,
    });
  }

  console.log("\n✅ Phone validation tests complete\n");
};

module.exports = { runPhoneValidationTests };
