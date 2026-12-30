"use strict";

// CWE-204 regression: /api/user/verifyUserByOTP must not reveal whether an
// account exists or which roles it holds.
//
// INSA observed two different 401 bodies from this endpoint ("user not found in
// this role" vs "Invalid OTP..."). Every pre-session rejection now returns the
// same status and message; the role is resolved only after the OTP is proven.

const axios = require("axios");
const { assert } = require("../Assert");
const { armExpect, disarmExpect } = require("../Expect");
const { backendURL, usersData, usersRoles } = require("../constants");
const { report } = require("../Reporter");

const GENERIC_OTP_FAILURE =
  "Invalid OTP. Please check the OTP and try again.";
const OTP_PATH = "/api/user/verifyUserByOTP";
const WRONG_OTP = "000000";

const errorMessage = (res) => {
  const value = res?.data?.error;
  if (typeof value === "string") return value;
  if (value === undefined) return "";
  return JSON.stringify(value);
};

/**
 * POST the OTP endpoint and return the response (success or error) without
 * throwing. The 401 paths are declared so the harness labels them as probes.
 */
const postOtp = async (payload, ip) => {
  const probe = armExpect([401], `POST ${OTP_PATH} → 401`, {
    urlIncludes: OTP_PATH,
  });
  try {
    return await axios.post(backendURL + OTP_PATH, payload, {
      headers: { "Content-Type": "application/json", "X-Forwarded-For": ip },
    });
  } catch (error) {
    if (!error.response) throw error;
    return error.response;
  } finally {
    disarmExpect(probe);
  }
};

const runOtpEnumerationTests = async () => {
  console.log(
    "\n── /api/user/verifyUserByOTP — uniform failures (CWE-204) ──",
  );

  const shipper = usersData?.shipper;
  if (!shipper?.phoneNumber) {
    report.skip(
      "OTP verification enumeration",
      "no shipper phone number available",
    );
    return;
  }

  // A well-formed phone number that is not registered for this run.
  const unknownPhone = `+2519${String(Date.now()).slice(-8)}`;

  try {
    // Sequential on purpose: each probe arms a single expectation, and running
    // them concurrently would leave one 401 to be logged as undeclared.
    const unknown = await postOtp(
      {
        phoneNumber: unknownPhone,
        OTP: WRONG_OTP,
        roleId: shipper.roleId,
      },
      "198.51.100.201",
    );
    const known = await postOtp(
      {
        phoneNumber: shipper.phoneNumber,
        OTP: WRONG_OTP,
        roleId: shipper.roleId,
      },
      "198.51.100.202",
    );

    const sameStatus = unknown.status === 401 && known.status === 401;
    const sameMessage =
      errorMessage(unknown) === errorMessage(known) &&
      errorMessage(known) === GENERIC_OTP_FAILURE;

    if (!sameStatus || !sameMessage) {
      throw new Error(
        `responses differ: unknown=${unknown.status} "${errorMessage(
          unknown,
        )}" | known=${known.status} "${errorMessage(known)}"`,
      );
    }

    report.pass(
      "unknown identity and known account return the same generic OTP failure",
    );
  } catch (error) {
    report.fail(
      "unknown identity and known account return the same generic OTP failure",
      error,
    );
  }

  // The role-mismatch path is only reachable with a correct OTP. The E2E
  // environment uses the fixed test OTP, so use it to prove a role the account
  // does not hold is still reported as the same generic failure.
  if (String(shipper.OTP) !== "101010") {
    report.skip(
      "role mismatch hides account/role association",
      "test OTP not enabled in this environment",
    );
    return;
  }

  const wrongRole =
    shipper.roleId === usersRoles.driverRoleId
      ? usersRoles.shipperRoleId
      : usersRoles.driverRoleId;

  try {
    const res = await postOtp(
      {
        phoneNumber: shipper.phoneNumber,
        OTP: shipper.OTP,
        roleId: wrongRole,
      },
      "198.51.100.203",
    );

    if (res.status !== 401 || errorMessage(res) !== GENERIC_OTP_FAILURE) {
      throw new Error(
        `expected generic 401, got ${res.status} "${errorMessage(res)}"`,
      );
    }

    report.pass("role mismatch does not reveal role/account association");
  } catch (error) {
    report.fail(
      "role mismatch does not reveal role/account association",
      error,
    );
  }
};

module.exports = { runOtpEnumerationTests };
