"use strict";

/**
 * CWE-613 regression coverage: access JWTs must be short-lived and the env
 * cannot override that. Refresh tokens (not the access token) are what keep a
 * session alive; see Utils/SessionRegistry.js.
 */
describe("CWE-613 access token lifetime", () => {
  const loadPolicy = (ttl) => {
    jest.resetModules();
    process.env.SECRET_KEY = "test-secret";
    if (ttl === undefined) {
      delete process.env.SESSION_TTL_ACCESS;
    } else {
      process.env.SESSION_TTL_ACCESS = ttl;
    }
    return require("../Utils/SessionPolicy");
  };

  afterEach(() => {
    delete process.env.SESSION_TTL_ACCESS;
    jest.resetModules();
  });

  test("defaults to 30 minutes", () => {
    const { getAccessTokenTtlSeconds } = loadPolicy(undefined);
    expect(getAccessTokenTtlSeconds()).toBe(30 * 60);
  });

  test("clamps a 24h configuration down to the 30 minute maximum", () => {
    const { getAccessTokenTtlSeconds } = loadPolicy("24h");
    expect(getAccessTokenTtlSeconds()).toBe(30 * 60);
  });

  test("clamps an unsafe short configuration up to the 5 minute minimum", () => {
    const { getAccessTokenTtlSeconds } = loadPolicy("10s");
    expect(getAccessTokenTtlSeconds()).toBe(5 * 60);
  });

  test("minted JWT lifetime matches the policy", () => {
    loadPolicy("15m");
    const jwt = require("jsonwebtoken");
    const createJWT = require("../Utils/CreateJWT");
    const { token } = createJWT({
      userUniqueId: "user-1",
      phoneNumber: "0900000000",
      roleId: 2,
      sessionUniqueId: "session-1",
    });
    const decoded = jwt.decode(token);
    expect(decoded.exp - decoded.iat).toBe(15 * 60);
  });

  test("tokens carry the session id used for immediate revocation", () => {
    loadPolicy(undefined);
    const jwt = require("jsonwebtoken");
    const createJWT = require("../Utils/CreateJWT");
    const { token } = createJWT({
      userUniqueId: "user-1",
      phoneNumber: "0900000000",
      roleId: 2,
      sessionUniqueId: "session-1",
    });
    expect(jwt.decode(token).sid).toBe("session-1");
  });
});
