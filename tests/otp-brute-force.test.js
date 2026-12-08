"use strict";

const { DOMAIN } = require("../Utils/Constants");

jest.mock("../CRUD/Read/ReadData", () => ({
  getData: jest.fn(),
  performJoinSelect: jest.fn(),
}));
jest.mock("../CRUD/Update/Data.update", () => ({
  updateData: jest.fn(),
}));
jest.mock("../Middleware/Database.config", () => ({
  pool: { query: jest.fn() },
}));
jest.mock("../Utils/TransactionContext", () => {
  const executor = { query: jest.fn() };
  return {
    transactionStorage: { getStore: jest.fn(() => executor) },
    __executor: executor,
  };
});
jest.mock("../Utils/VerifyPassword", () => jest.fn());
jest.mock("../Utils/CreateJWT", () => jest.fn(() => ({ token: "jwt-token" })));
jest.mock("../Utils/SessionRegistry", () => ({
  createSession: jest.fn(async () => ({ sessionUniqueId: "session-1" })),
  clientMetaFromRequest: jest.fn(() => ({
    ipAddress: "127.0.0.1",
    userAgent: "otp-brute-force-test",
  })),
}));
jest.mock("../Utils/logger", () => ({
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  application: { securityEvent: jest.fn() },
}));
jest.mock("../Utils/Config", () => ({
  REDIS: { URL: "" },
  TEST_OTP_ENABLED: false,
  TEST: { OTP: "101010" },
}));
jest.mock("../Utils/Notifications", () => ({
  sendSocketIONotificationToAdmin: jest.fn(),
}));
jest.mock("../Services/RoleDocumentRequirements", () => ({
  driversDocumentVehicleRequirement: jest.fn(),
}));

const { getData, performJoinSelect } = require("../CRUD/Read/ReadData");
const verifyPassword = require("../Utils/VerifyPassword");
const createJWT = require("../Utils/CreateJWT");
const {
  createSession,
  clientMetaFromRequest,
} = require("../Utils/SessionRegistry");
const logger = require("../Utils/logger");
const {
  driversDocumentVehicleRequirement,
} = require("../Services/RoleDocumentRequirements");
const {
  transactionStorage,
  __executor: executor,
} = require("../Utils/TransactionContext");
const { verifyUserByOTP } = require("../Services/User/auth/otp.service");

const PHONE = "+251911000111";
const OTP = "123456";

const userRow = {
  userId: 42,
  userUniqueId: "user-42",
  fullName: "Test Driver",
  phoneNumber: PHONE,
  email: "driver@example.com",
  isPhoneVerified: 1,
  isEmailVerified: 0,
  userCreatedAt: "2026-01-01 00:00:00",
  roleId: 2,
};

const req = () => ({
  body: { phoneNumber: PHONE, OTP, roleId: 2 },
  ip: "127.0.0.1",
  headers: { "user-agent": "otp-brute-force-test" },
});

const credentialRow = (overrides = {}) => ({
  sharedOTP: "stored-hash",
  phoneVerificationOTP: "stored-hash",
  emailVerificationOTP: null,
  loginOtpExpiresAt: "2099-01-01 00:00:00",
  loginOtpAttempts: 0,
  loginOtpLockedUntil: null,
  loginOtpLockoutLevel: 0,
  ...overrides,
});

const setCredential = (overrides = {}) => {
  executor.query.mockImplementation(async (sql) => {
    if (sql.includes("FOR UPDATE")) return [[credentialRow(overrides)]];
    return [{ affectedRows: 1 }];
  });
};

const updateCallsMatching = (fragment) =>
  executor.query.mock.calls.filter(([sql]) => sql.includes(fragment));

beforeEach(() => {
  jest.clearAllMocks();
  transactionStorage.getStore.mockReturnValue(executor);
  createJWT.mockReturnValue({ token: "jwt-token" });
  createSession.mockResolvedValue({ sessionUniqueId: "session-1" });
  clientMetaFromRequest.mockReturnValue({
    ipAddress: "127.0.0.1",
    userAgent: "otp-brute-force-test",
  });
  performJoinSelect.mockResolvedValue([userRow]);
  getData.mockResolvedValue([{ roleId: 2 }]);
  driversDocumentVehicleRequirement.mockResolvedValue({
    message: "ok",
    attachedDocumentsByStatus: {},
    unAttachedDocumentTypes: [],
  });
  verifyPassword.mockResolvedValue(undefined);
  setCredential();
});

describe("verifyUserByOTP brute-force protection (CWE-307)", () => {
  test("uses a short OTP TTL", () => {
    expect(DOMAIN.LOGIN_OTP_TTL_MINUTES).toBe(10);
  });

  test("locks the account at the failed-attempt cap with an atomic update", async () => {
    setCredential({ loginOtpAttempts: DOMAIN.LOGIN_OTP_MAX_ATTEMPTS - 1 });
    verifyPassword.mockRejectedValue(new Error("mismatch"));

    const result = await verifyUserByOTP(req());

    expect(result).toMatchObject({
      __otpFailure: true,
      statusCode: 429,
      retryAfterSeconds: expect.any(Number),
    });

    const lockCalls = updateCallsMatching("loginOtpLockedUntil = ?");
    expect(lockCalls).toHaveLength(1);
    expect(lockCalls[0][1][0]).toBe(DOMAIN.LOGIN_OTP_MAX_ATTEMPTS);
    expect(lockCalls[0][1][1]).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(lockCalls[0][1][2]).toBe(1);
    expect(logger.application.securityEvent).toHaveBeenCalledWith(
      "otp_verification_lockout",
      expect.objectContaining({ lockoutLevel: 1 }),
    );
  });

  test("rejects an active lockout before doing any bcrypt work", async () => {
    setCredential({ loginOtpLockedUntil: "2099-01-01 00:00:00" });

    await expect(verifyUserByOTP(req())).rejects.toMatchObject({
      statusCode: 429,
    });

    expect(verifyPassword).not.toHaveBeenCalled();
    expect(logger.application.securityEvent).toHaveBeenCalledWith(
      "otp_verification_blocked_locked",
      expect.objectContaining({ ipAddress: "127.0.0.1" }),
    );
  });

  test("burns the OTP hashes and clears abuse counters after success", async () => {
    setCredential({
      loginOtpAttempts: 2,
      loginOtpLockedUntil: "2020-01-01 00:00:00",
      loginOtpLockoutLevel: 2,
    });

    const result = await verifyUserByOTP(req());

    expect(result.token).toBe("jwt-token");
    const consumeCalls = updateCallsMatching("sharedOTP = ?");
    expect(consumeCalls).toHaveLength(1);
    expect(consumeCalls[0][1][0]).not.toBe("stored-hash");
    expect(consumeCalls[0][1][1]).toMatch(
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/,
    );
    expect(consumeCalls[0][1][2]).toBe("user-42");
    expect(logger.application.securityEvent).toHaveBeenCalledWith(
      "otp_verification_succeeded",
      expect.anything(),
    );
  });

  test("serializes verification with a row lock", async () => {
    await verifyUserByOTP(req());

    const lockQuery = executor.query.mock.calls.find(([sql]) =>
      sql.includes("FOR UPDATE"),
    );
    expect(lockQuery).toBeTruthy();
    expect(lockQuery[1]).toEqual(["user-42"]);
  });
});

describe("verifyUserByOTP identity non-disclosure (CWE-204)", () => {
  test("unknown identity gets the same generic 401 as a wrong OTP", async () => {
    verifyPassword.mockRejectedValue(new Error("mismatch"));
    const wrongOtp = await verifyUserByOTP(req());

    performJoinSelect.mockResolvedValue([]);
    let unknown;
    try {
      await verifyUserByOTP(req());
    } catch (error) {
      unknown = error;
    }

    expect(wrongOtp).toMatchObject({ __otpFailure: true, statusCode: 401 });
    expect(unknown).toMatchObject({
      statusCode: 401,
      message: wrongOtp.message,
    });
  });

  test("deleted accounts are indistinguishable from a wrong OTP", async () => {
    performJoinSelect.mockResolvedValue([{ ...userRow, isDeleted: 1 }]);

    await expect(verifyUserByOTP(req())).rejects.toMatchObject({
      statusCode: 401,
      message: "Invalid OTP. Please check the OTP and try again.",
    });
  });

  test("missing credential row is indistinguishable from a wrong OTP", async () => {
    executor.query.mockResolvedValue([[]]);

    await expect(verifyUserByOTP(req())).rejects.toMatchObject({
      statusCode: 401,
      message: "Invalid OTP. Please check the OTP and try again.",
    });
  });

  test("expired OTP is indistinguishable from a wrong OTP", async () => {
    setCredential({ loginOtpExpiresAt: "2020-01-01 00:00:00" });

    await expect(verifyUserByOTP(req())).rejects.toMatchObject({
      statusCode: 401,
      message: "Invalid OTP. Please check the OTP and try again.",
    });
  });

  test("role mismatch is indistinguishable from a wrong OTP", async () => {
    getData.mockResolvedValue([{ roleId: 1 }]);

    await expect(verifyUserByOTP(req())).rejects.toMatchObject({
      statusCode: 401,
      message: "Invalid OTP. Please check the OTP and try again.",
    });
  });

  test("account without a role is indistinguishable from a wrong OTP", async () => {
    getData.mockResolvedValue([]);

    await expect(verifyUserByOTP(req())).rejects.toMatchObject({
      statusCode: 401,
      message: "Invalid OTP. Please check the OTP and try again.",
    });
  });

  test("multi-role account without a roleId is indistinguishable from a wrong OTP", async () => {
    getData.mockResolvedValue([{ roleId: 2 }, { roleId: 1 }]);

    await expect(
      verifyUserByOTP({
        body: { phoneNumber: PHONE, OTP },
        ip: "127.0.0.1",
        headers: { "user-agent": "otp-brute-force-test" },
      }),
    ).rejects.toMatchObject({
      statusCode: 401,
      message: "Invalid OTP. Please check the OTP and try again.",
    });
  });
});
