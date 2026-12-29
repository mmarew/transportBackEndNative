const axios = require("axios");
const AppError = require("./AppError");
const Config = require("./Config");
const logger = require("./logger");
const { HTTP_STATUS } = require("./Constants");

const sendSms = async (
  receiverPhoneNumber,
  otp = null,
  customMessage = null,
) => {
  // DEV/TEST: when TEST_OTP_ENABLED is on the fixed test OTP (101010) is
  // already known to the developer, so do NOT spend SMS credits. Production
  // (TEST_OTP_ENABLED off) always dispatches the real gateway call.
  if (Config.TEST_OTP_ENABLED) {
    logger.info("[DEV] SMS dispatch skipped (TEST_OTP_ENABLED)", {
      receiverPhoneNumber,
    });
    return {
      message: "success",
      data: "OTP sent successfully (test mode, no SMS)",
    };
  }

  try {
    // Get configuration from centralized Config
    const {
      TOKEN: token,
      BASE_URL: baseUrl,
      SENDER: sender,
      FROM: from,
      CALLBACK: callback,
      OTP_TEMPLATE: otpTemplate,
    } = Config.SMS;
    // Never log Config.SMS: it contains the API bearer token.
    logger.info("SMS dispatch requested", {
      baseUrl,
      sender,
      receiverPhoneNumber,
    });
    // Validate required fields
    if (!token) {
      throw new AppError(
        "SMS_TOKEN is not configured",
        AppError.INTERNAL_SERVER_ERROR,
      );
    }

    if (!baseUrl) {
      throw new AppError(
        "AFRO_BASE_URL is not configured",
        AppError.INTERNAL_SERVER_ERROR,
      );
    }

    if (!sender) {
      throw new AppError(
        "SMS_SENDER is not configured",
        AppError.INTERNAL_SERVER_ERROR,
      );
    }

    if (!receiverPhoneNumber) {
      throw new AppError(
        "Receiver Phone Number is required",
        AppError.BAD_REQUEST,
      );
    }

    // Determine the message to send and track if it's OTP
    let message = "";
    let isOtpMessage = false;

    // If custom message is provided, use it directly
    if (customMessage) {
      message = customMessage;
      isOtpMessage = false;
    }
    // If OTP is provided, use OTP template
    else if (otp !== null && otp !== undefined) {
      isOtpMessage = true;
      if (!otpTemplate) {
        throw new AppError(
          "OTP_TEMPLATE is not configured",
          AppError.INTERNAL_SERVER_ERROR,
        );
      }

      const otpString = String(otp);

      // Check if template contains #OTP# placeholder
      if (otpTemplate.includes("#OTP#")) {
        message = otpTemplate.replace(/#OTP#/g, otpString);
      } else {
        message = otpTemplate.trim() + " " + otpString;
      }
    } else {
      throw new AppError(
        "Either OTP or custom message is required",
        AppError.BAD_REQUEST,
      );
    }

    const postfields = {
      sender: sender,
      to: receiverPhoneNumber,
      message: message,
    };

    // Add optional fields only if they have valid values (not empty, not 'null', not 'undefined')
    if (from && from !== "null" && from !== "undefined" && from.trim() !== "") {
      postfields.from = from;
    }

    if (
      callback &&
      callback !== "null" &&
      callback !== "undefined" &&
      callback.trim() !== ""
    ) {
      postfields.callback = callback;
    }
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    };
    // Never log `postfields.message`: it contains the plaintext OTP.
    logger.info("SMS dispatch to gateway", {
      baseUrl,
      sender,
      receiverPhoneNumber,
    });
    let apiResponse = null;
    try {
      apiResponse = await axios.post(baseUrl, postfields, {
        headers,
        timeout: 30000,
      });
    } catch (error) {
      if (!error.response) {
        logger.warn("SMS gateway transport error", {
          message: error.message,
          receiverPhoneNumber,
        });
      }
    }
    logger.info("SMS API response", {
      status: apiResponse?.status,
      acknowledge: apiResponse?.data?.acknowledge,
      receiverPhoneNumber,
    });
    const { status, data } = apiResponse;

    if (status === HTTP_STATUS.OK) {
      if (data && data.acknowledge === "success") {
        const successMessage = isOtpMessage
          ? "OTP sent successfully"
          : "SMS sent successfully";
        return { message: "success", data: successMessage };
      } else {
        throw new AppError(
          "SMS API returned error: " + data?.response?.errors?.[0],
          AppError.BAD_GATEWAY,
        );
      }
    } else {
      throw new AppError(`SMS API HTTP Error: ${status}`, AppError.BAD_GATEWAY);
    }
  } catch (error) {
    // External SMS gateway failures (unverified beta contacts, network,
    // provider errors) are environmental, not code faults — warn level.
    logger.warn("SMS API Request Error Details:", {
      message: error.message,
      response: error.response?.data,
      receiverPhoneNumber,
    });
    if (error instanceof AppError) {
      throw error;
    }
    // Handle axios specific errors
    if (error.response) {
      throw new AppError(
        `SMS API Error: ${error.response.status} - ${JSON.stringify(error.response.data)}`,
        AppError.BAD_GATEWAY,
      );
    } else if (error.request) {
      throw new AppError(
        "SMS API: No response received from server",
        AppError.SERVICE_UNAVAILABLE,
      );
    } else {
      throw new AppError(
        "SMS API request error: " + error.message,
        AppError.INTERNAL_SERVER_ERROR,
      );
    }
  }
};

module.exports = {
  sendSms,
};
