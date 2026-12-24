"use strict";

jest.mock("../CRUD/Read/ReadData", () => ({
  getData: jest.fn(),
}));
jest.mock("../CRUD/Update/Data.update", () => ({
  updateData: jest.fn(),
}));
jest.mock("../Utils/SessionRegistry", () => ({
  createSession: jest.fn(),
}));
jest.mock("../Utils/CreateJWT", () =>
  jest.fn(() => ({ token: "jwt-token", message: "success" })),
);
jest.mock("../Utils/UserProfileHistory", () => ({
  recordUserProfileChanges: jest.fn(),
}));

const { getData } = require("../CRUD/Read/ReadData");
const { updateData } = require("../CRUD/Update/Data.update");
const { createSession } = require("../Utils/SessionRegistry");
const createJWT = require("../Utils/CreateJWT");
const { updateUser } = require("../Services/User/manage/update.service");
const { verifyIfOperationIsAllowedByUserDriver } = require("../Middleware/VerifyUsersIdentity");

const DRIVER_ID = "driver-uuid";
const DRIVER_ROLE = 2;
const ADMIN_ROLE = 3;

const storedUser = (overrides = {}) => ({
  userUniqueId: DRIVER_ID,
  fullName: null,
  phoneNumber: "+251911000222",
  email: "251911000222@dynamics.com",
  isPhoneVerified: 1,
  isEmailVerified: 0,
  ...overrides,
});

const setData = ({ user = storedUser(), roleId = DRIVER_ROLE } = {}) => {
  getData.mockImplementation(({ tableName }) => {
    if (tableName === "Users") return Promise.resolve([user]);
    if (tableName === "UserRole") return Promise.resolve([{ roleId }]);
    return Promise.resolve([]);
  });
  updateData.mockResolvedValue({ affectedRows: 1 });
  createSession.mockResolvedValue({ sessionUniqueId: "session-uuid", refreshToken: "refresh" });
  createJWT.mockReturnValue({ token: "jwt-token", message: "success" });
};

beforeEach(() => {
  jest.clearAllMocks();
  setData();
});

describe("driver first-time name insertion via PUT /api/user/updateUser/:userUniqueId", () => {
  test("allows a nameless driver to insert only fullName", async () => {
    const body = {
      userUniqueId: DRIVER_ID,
      userUniqueIdFromToken: DRIVER_ID,
      roleIdFromToken: DRIVER_ROLE,
      roleId: DRIVER_ROLE,
      fullName: "Abebe Kebede",
    };

    const result = await updateUser(body);

    expect(updateData).toHaveBeenCalledWith(
      expect.objectContaining({
        tableName: "Users",
        updateValues: { fullName: "Abebe Kebede" },
        conditions: { userUniqueId: DRIVER_ID },
      }),
    );
    expect(createJWT).toHaveBeenCalledWith(
      expect.objectContaining({ fullName: "Abebe Kebede" }),
    );
    expect(result.message).toBe("User updated");
  });

  test("still blocks a driver who already has a name", async () => {
    setData({ user: storedUser({ fullName: "Existing Driver" }) });

    await expect(
      updateUser({
        userUniqueId: DRIVER_ID,
        userUniqueIdFromToken: DRIVER_ID,
        roleIdFromToken: DRIVER_ROLE,
        roleId: DRIVER_ROLE,
        fullName: "Changed Name",
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(updateData).not.toHaveBeenCalled();
  });

  test("blocks a nameless driver from bundling contact changes with the name", async () => {
    await expect(
      updateUser({
        userUniqueId: DRIVER_ID,
        userUniqueIdFromToken: DRIVER_ID,
        roleIdFromToken: DRIVER_ROLE,
        roleId: DRIVER_ROLE,
        fullName: "Abebe Kebede",
        email: "abebe@example.com",
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(updateData).not.toHaveBeenCalled();
  });

  test("keeps admin self-updates working", async () => {
    setData({ roleId: ADMIN_ROLE });

    await expect(
      updateUser({
        userUniqueId: DRIVER_ID,
        userUniqueIdFromToken: DRIVER_ID,
        roleIdFromToken: ADMIN_ROLE,
        roleId: ADMIN_ROLE,
        fullName: "Admin Name",
      }),
    ).resolves.toMatchObject({ message: "User updated" });
  });
});

describe("verifyIfOperationIsAllowedByUserDriver", () => {
  const runMiddleware = (req) =>
    new Promise((resolve, reject) => {
      verifyIfOperationIsAllowedByUserDriver(req, {}, (err) =>
        err ? reject(err) : resolve(),
      );
    });

  test("permits a nameless driver to fill in fullName on the UUID route", async () => {
    await expect(
      runMiddleware({
        originalUrl: `/api/user/updateUser/${DRIVER_ID}`,
        params: { ownerUserUniqueId: DRIVER_ID },
        user: { userUniqueId: DRIVER_ID, roleId: DRIVER_ROLE, fullName: null },
        body: { fullName: "Abebe Kebede" },
      }),
    ).resolves.toBeUndefined();
  });

  test("rejects a named driver or any extra profile field", async () => {
    setData({ user: storedUser({ fullName: "Already Named" }) });
    await expect(
      runMiddleware({
        originalUrl: `/api/user/updateUser/${DRIVER_ID}`,
        params: { ownerUserUniqueId: DRIVER_ID },
        user: { userUniqueId: DRIVER_ID, roleId: DRIVER_ROLE, fullName: "Already Named" },
        body: { fullName: "Another Name" },
      }),
    ).rejects.toMatchObject({ statusCode: 403 });

    setData();
    await expect(
      runMiddleware({
        originalUrl: `/api/user/updateUser/${DRIVER_ID}`,
        params: { ownerUserUniqueId: DRIVER_ID },
        user: { userUniqueId: DRIVER_ID, roleId: DRIVER_ROLE, fullName: null },
        body: { fullName: "Abebe Kebede", email: "abebe@example.com" },
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
  });
});
