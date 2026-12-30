const axios = require("axios");
const { backendURL, shipperRequestStatusData } = require("../constants");
const { authConfig } = require("../Utils");
const { assert } = require("../Assert");
const { expectSuccess } = require("../Expect");

const getStatusCounts = async (token) => {
  const config = {
    ...authConfig(token),
  };

  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL + "/api/shipperRequest/statusCounts?page=1&pageSize=10",
      config,
    ),
    });

    // Store in constants for future steps
    shipperRequestStatusData.data = res.data;

    return res.data;
  } catch (error) {
    console.log("❌ Failed to fetch shipper request status counts.");
    if (error.response) {
      console.log(
        "Server responded with:",
        error.response.data.error?.details || error.response.data,
      );
    } else {
      console.log("Raw Error:", error.message);
    }
  }
};

// Backward-compatible alias for older E2E imports.
const verifyShipperStatus = getStatusCounts;

module.exports = {
  getStatusCounts,
  verifyShipperStatus,
};
