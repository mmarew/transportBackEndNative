const axios = require("axios");
const { assert } = require("../Assert");
const { expectSuccess } = require("../Expect");
const { AUTH_ENDPOINTS } = require("../../Routes/EndPoints/auth.endpoints");
const { usersData, backendURL } = require("../constants");

const testVerifyUserByOTP = async ({ userType = "admin" }) => {
  try {
    const userData = usersData[userType];
    if (!userData) throw new Error(`User data for ${userType} is missing in usersData.`);

    const payload = {
      phoneNumber: userData.phoneNumber,
      OTP: userData.OTP,
      roleId: userData.roleId,
    };

    const url = backendURL + AUTH_ENDPOINTS.VERIFY_USER_BY_OTP;
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(url, payload),
    });
    usersData[userType].token = res.data.token;
  } catch (error) {
    console.error("❌ Failed to verify user:", error.response?.data?.error?.details || error.response?.data || error.message);
    throw error;
  }
};

module.exports = { testVerifyUserByOTP };
