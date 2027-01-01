"use strict";

/**
 * CWE-613 regression coverage: admin access JWTs must be short-lived and the
 * env cannot override that. Every role is clamped to a 15-30 minute access-token
 * lifetime. Refresh tokens keep the session alive; see Utils/SessionRegistry.js.
 */
describe("CWE-613 access token lifetime", () => {
  const ADMIN_ROLE_ID = 3;
  const SHIPPER_ROLE_ID = 1;
  const DRIVER_ROLE_ID = 2;
  const COMPANY_ADMIN_ROLE_ID = 4;

  const loadPolicy = ({ adminTtl, driverShipperTtl, otherTtl } = {}) => {
    jest.resetModules();
    process.env.SECRET_KEY = "test-secret";
    if (adminTtl === undefined) {
      delete process.env.SESSION_TTL_ACCESS;
    } else {
      process.env.SESSION_TTL_ACCESS = adminTtl;
    }
    if (driverShipperTtl === undefined) {
      delete process.env.SESSION_TTL_ACCESS_DRIVER_SHIPPER;
    } else {
      process.env.SESSION_TTL_ACCESS_DRIVER_SHIPPER = driverShipperTtl;
    }
    if (otherTtl === undefined) {
      delete process.env.SESSION_TTL_ACCESS_OTHERS;
    } else {
      process.env.SESSION_TTL_ACCESS_OTHERS = otherTtl;
    }
    return require("../Utils/SessionPolicy");
  };

  afterEach(() => {
    delete process.env.SESSION_TTL_ACCESS;
    delete process.env.SESSION_TTL_ACCESS_DRIVER_SHIPPER;
    delete process.env.SESSION_TTL_ACCESS_OTHERS;
    jest.resetModules();
  });

  test("admin defaults to 30 minutes", () => {
    const { getAccessTokenTtlSeconds } = loadPolicy();
    expect(getAccessTokenTtlSeconds(ADMIN_ROLE_ID)).toBe(30 * 60);
  });

  test("admin clamps a 24h configuration down to the 30 minute maximum", () => {
    const { getAccessTokenTtlSeconds } = loadPolicy({ adminTtl: "24h" });
    expect(getAccessTokenTtlSeconds(ADMIN_ROLE_ID)).toBe(30 * 60);
  });

  test("admin clamps an unsafe short configuration up to the 15 minute minimum", () => {
    const { getAccessTokenTtlSeconds } = loadPolicy({ adminTtl: "10s" });
    expect(getAccessTokenTtlSeconds(ADMIN_ROLE_ID)).toBe(15 * 60);
  });

  test("driver and shipper access tokens are clamped to 30 minutes", () => {
    const { getAccessTokenTtlSeconds } = loadPolicy();
    expect(getAccessTokenTtlSeconds(DRIVER_ROLE_ID)).toBe(30 * 60);
    expect(getAccessTokenTtlSeconds(SHIPPER_ROLE_ID)).toBe(30 * 60);
  });

  test("other roles keep short access tokens", () => {
    const { getAccessTokenTtlSeconds } = loadPolicy();
    expect(getAccessTokenTtlSeconds(COMPANY_ADMIN_ROLE_ID)).toBe(30 * 60);
  });

  test("unsafe one-year role configuration is clamped to 30 minutes", () => {
    const { getAccessTokenTtlSeconds } = loadPolicy({
      driverShipperTtl: "365d",
      otherTtl: "365d",
    });
    expect(getAccessTokenTtlSeconds(DRIVER_ROLE_ID)).toBe(30 * 60);
    expect(getAccessTokenTtlSeconds(COMPANY_ADMIN_ROLE_ID)).toBe(30 * 60);
  });

  test("minted admin JWT lifetime matches the policy", () => {
    loadPolicy({ adminTtl: "15m" });
    const jwt = require("jsonwebtoken");
    const createJWT = require("../Utils/CreateJWT");
    const { token } = createJWT({
      userUniqueId: "user-1",
      phoneNumber: "0900000000",
      roleId: ADMIN_ROLE_ID,
      sessionUniqueId: "session-1",
    });
    const decoded = jwt.decode(token);
    expect(decoded.exp - decoded.iat).toBe(15 * 60);
  });

  test("minted driver JWT is short-lived", () => {
    loadPolicy();
    const jwt = require("jsonwebtoken");
    const createJWT = require("../Utils/CreateJWT");
    const { token } = createJWT({
      userUniqueId: "user-1",
      phoneNumber: "0900000000",
      roleId: DRIVER_ROLE_ID,
      sessionUniqueId: "session-1",
    });
    const decoded = jwt.decode(token);
    expect(decoded.exp - decoded.iat).toBe(30 * 60);
  });

  test("tokens carry the session id used for immediate revocation", () => {
    loadPolicy();
    const jwt = require("jsonwebtoken");
    const createJWT = require("../Utils/CreateJWT");
    const { token } = createJWT({
      userUniqueId: "user-1",
      phoneNumber: "0900000000",
      roleId: ADMIN_ROLE_ID,
      sessionUniqueId: "session-1",
    });
    expect(jwt.decode(token).sid).toBe("session-1");
  });
});
