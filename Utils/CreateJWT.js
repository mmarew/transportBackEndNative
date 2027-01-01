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
  // CWE-613: access tokens are limited to 15-30 minutes for every role.
  // Refresh tokens renew the session while the server-side UserSessions row
  // remains live, and mobile/web clients receive them via their supported flow.
  const token = jwt.sign(
    {
      data: { userUniqueId, phoneNumber, roleId },
      ...(sessionUniqueId ? { sid: sessionUniqueId } : {}),
    },
    secretKey,
    { expiresIn: getAccessTokenTtlSeconds(roleId) },
  );

  return { token, message: "success" };
};

module.exports = createJWT;
