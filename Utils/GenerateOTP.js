const crypto = require("crypto");

const generateOTP = () => {
  const Config = require("./Config");
  // Security: a fixed test OTP is ONLY acceptable when the build explicitly
  // opted in (USE_TEST_OTP=true outside production) AND supplied TEST_OTP.
  // Production MUST issue a cryptographically random 6-digit code so the OTP
  // can never be guessed from a static default embedded in source.
  if (Config.TEST_OTP_ENABLED && Config.TEST.OTP) {
    return String(Config.TEST.OTP);
  }
  return String(crypto.randomInt(0, 1000000)).padStart(6, "0");
};

module.exports = generateOTP;