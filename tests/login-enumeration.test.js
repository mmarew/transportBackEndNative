"use strict";

const bcrypt = require("bcryptjs");

jest.mock("../CRUD/Read/ReadData", () => ({
  getData: jest.fn(),
  performJoinSelect: jest.fn(),
}));
jest.mock("../CRUD/Update/Data.update", () => ({
  updateData: jest.fn(),
}));
jest.mock("../CRUD/Create/CreateData", () => ({
  insertData: jest.fn(),
}));
jest.mock("../Services/User/User.registry.service", () => ({
  handleUserRoleStatus: jest.fn(),
}));

const { performJoinSelect, getData } = require("../CRUD/Read/ReadData");
const { updateData } = require("../CRUD/Update/Data.update");
const { insertData } = require("../CRUD/Create/CreateData");
const registryService = require("../Services/User/User.registry.service");
const { loginUser } = require("../Services/User/auth/login.service");

const PHONE = "+251911000111";
const OTHER_PHONE = "+251911000999";
const ROLE_ID = 2;

const accountRow = (overrides = {}) => ({
  userId: 42,
  userUniqueId: "user-42",
  fullName: "Test Driver",
  phoneNumber: PHONE,
  email: "driver@example.com",
  isPhoneVerified: 1,
  isEmailVerified: 1,
  userCreatedAt: "2026-01-01 00:00:00",
  roleId: ROLE_ID,
  statusId: 1,
  ...overrides,
});

const setKnownAccount = (rows = [accountRow()]) => {
  performJoinSelect.mockResolvedValue(rows);
  getData.mockResolvedValue([
    {
      credentialUniqueId: "credential-42",
      emailVerificationToken: null,
      emailVerificationExpiresAt: null,
    },
  ]);
  registryService.handleUserRoleStatus.mockResolvedValue(undefined);
  updateData.mockResolvedValue(undefined);
  insertData.mockResolvedValue(undefined);
};

const GENERIC_LOGIN_PUBLIC_RESPONSE = {
  message:
    "If an account exists for the supplied identity, a verification code has been sent.",
  messageDetail: "Verification code request received.",
};

const publicResponseOf = (response) => {
  const { deliveryData, deferredOTP, ...publicResponse } = response || {};
  void deliveryData;
  void deferredOTP;
  return publicResponse;
};

beforeEach(() => {
  jest.clearAllMocks();
  setKnownAccount();
});

describe("loginUser response equivalence (CWE-204)", () => {
  test("unknown phone, deleted account and wrong role all return the generic response", async () => {
    const registered = await loginUser(PHONE, ROLE_ID);
    const registeredPublic = publicResponseOf(registered);

    expect(registeredPublic).toEqual(GENERIC_LOGIN_PUBLIC_RESPONSE);
    expect(registered.deferredOTP).toBeTruthy();
    expect(registered.deliveryData.fullName).toBe("Test Driver");

    performJoinSelect.mockResolvedValue([]);
    expect(publicResponseOf(await loginUser(OTHER_PHONE, ROLE_ID))).toEqual(
      registeredPublic,
    );

    setKnownAccount([accountRow({ isDeleted: 1 })]);
    expect(publicResponseOf(await loginUser(PHONE, ROLE_ID))).toEqual(
      registeredPublic,
    );

    setKnownAccount([accountRow({ roleId: 99 })]);
    expect(publicResponseOf(await loginUser(PHONE, ROLE_ID))).toEqual(
      registeredPublic,
    );
  });

  test("role is never used as a database filter and no error reveals account state", async () => {
    performJoinSelect.mockResolvedValue([]);

    const response = await loginUser(OTHER_PHONE, ROLE_ID);

    expect(publicResponseOf(response)).toEqual(GENERIC_LOGIN_PUBLIC_RESPONSE);
    expect(performJoinSelect.mock.calls[0][0].conditions).not.toHaveProperty(
      "UserRole.roleId",
    );
  });

  test("unknown identities still perform the same bcrypt work", async () => {
    const hashSpy = jest.spyOn(bcrypt, "hash");
    performJoinSelect.mockResolvedValue([]);

    await loginUser(OTHER_PHONE, ROLE_ID);

    expect(hashSpy).toHaveBeenCalledTimes(1);
    hashSpy.mockRestore();
  });

  test("email-only login also uses the same generic response", async () => {
    performJoinSelect.mockResolvedValue([]);

    const response = await loginUser(null, ROLE_ID, "missing@example.com");

    expect(publicResponseOf(response)).toEqual(GENERIC_LOGIN_PUBLIC_RESPONSE);
  });
});
