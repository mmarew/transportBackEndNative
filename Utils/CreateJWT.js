const jwt = require("jsonwebtoken");
const Config = require("./Config");
const { getAccessTokenTtlSeconds } = require("./SessionPolicy");

// Function to create JWT
const createJWT = (userData) => {
  const secretKey = Config.SECRET_KEY;
  // `sessionUniqueId` becomes the `sid` claim checked against UserSessions on
  // every authenticated request. It is optional only so non-login tokens
  // (SMS/email verification links, which are verified by their own purpose
  // check) can still be minted here.
  const { userUniqueId, phoneNumber, roleId, sessionUniqueId } = userData;
  if (!userUniqueId || !phoneNumber || !roleId) {
    const AppError = require("./AppError");
    throw new AppError("All fields are required to create jwt", AppError.BAD_REQUEST);
  }
  // CWE-613: the access token is short-lived for every role (default 30m, see
  // SessionPolicy). The refresh token renews it and lives as long as the
  // UserSessions row, so users do not have to log in again when it expires.
  // Mobile apps keep the token in the response body; web apps get a matching
  // session cookie.
  const token = jwt.sign(
    {
      data: { userUniqueId, phoneNumber, roleId },
      ...(sessionUniqueId ? { sid: sessionUniqueId } : {}),
    },
    secretKey,
    { expiresIn: getAccessTokenTtlSeconds() },
  );

  return { token, message: "success" };
};

module.exports = createJWT;
