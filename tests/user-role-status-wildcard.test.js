"use strict";

// CWE-20/CWE-200 regression coverage for the wildcard search finding on
// GET /api/admin/userRoleStatusCurrent. `search=*` must not turn into a LIKE
// '%%%' query that returns every user role status record.

jest.mock("../Services/UserRoleStatus.service", () => ({
  getUserRoleStatusCurrent: jest.fn(),
}));

jest.mock("../Utils/ServerResponder", () => jest.fn());

const service = require("../Services/UserRoleStatus.service");
const ServerResponder = require("../Utils/ServerResponder");
const {
  getUserRoleStatusQuery,
} = require("../Validations/UserRoleStatus.schema");
const {
  getUserRoleStatusCurrent,
} = require("../Controllers/UserRoleStatus.controller");

const validateQuery = (query) =>
  getUserRoleStatusQuery.validate(query, {
    abortEarly: false,
    allowUnknown: true,
    stripUnknown: true,
  });

const runController = async ({ query, user }) => {
  const req = { query, user };
  const res = {};
  const next = jest.fn();
  await getUserRoleStatusCurrent(req, res, next);
  return { req, res, next };
};

describe("user role status wildcard search", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    service.getUserRoleStatusCurrent.mockResolvedValue({ data: [] });
  });

  test.each(["*", "%", "_", "ab*", "a%b", "a_b"])(
    "query schema rejects wildcard %p",
    (search) => {
      const { error } = validateQuery({ search });
      expect(error).toBeDefined();
      expect(error.message).toMatch(/wildcard/i);
    },
  );

  test.each(["roleName", "statusName"])(
    "query schema rejects wildcards in %s",
    (field) => {
      const { error } = validateQuery({ [field]: "%" });
      expect(error).toBeDefined();
    },
  );

  test("query schema accepts a literal search term", () => {
    const { error, value } = validateQuery({ search: "Abebe Kebede" });
    expect(error).toBeUndefined();
    expect(value.search).toBe("Abebe Kebede");
  });

  test("query schema rejects a limit above the maximum page size", () => {
    const { error } = validateQuery({ limit: 100000 });
    expect(error).toBeDefined();
  });

  test("query schema defaults pagination to a bounded page", () => {
    const { value } = validateQuery({});
    expect(value.limit).toBe(10);
    expect(value.page).toBe(1);
  });

  test("controller rejects a wildcard search before hitting the service", async () => {
    const { next } = await runController({
      query: { search: "*" },
      user: { roleId: 3, userUniqueId: "admin-1" },
    });

    expect(service.getUserRoleStatusCurrent).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0][0]).toMatchObject({
      statusCode: 400,
      message: expect.stringMatching(/wildcard/i),
    });
  });

  test("controller rejects wildcards in roleName and statusName", async () => {
    for (const field of ["roleName", "statusName"]) {
      jest.clearAllMocks();
      const { next } = await runController({
        query: { [field]: "%" },
        user: { roleId: 6, userUniqueId: "super-1" },
      });
      expect(service.getUserRoleStatusCurrent).not.toHaveBeenCalled();
      expect(next.mock.calls[0][0].statusCode).toBe(400);
    }
  });

  test("controller still refuses non-admins who are not asking for self", async () => {
    const { next } = await runController({
      query: { search: "someone" },
      user: { roleId: 2, userUniqueId: "driver-1" },
    });

    expect(service.getUserRoleStatusCurrent).not.toHaveBeenCalled();
    expect(next.mock.calls[0][0].statusCode).toBe(401);
  });

  test("controller passes a safe admin search to the service", async () => {
    const { next } = await runController({
      query: { search: "Abebe" },
      user: { roleId: 3, userUniqueId: "admin-1" },
    });

    expect(next).not.toHaveBeenCalled();
    expect(service.getUserRoleStatusCurrent).toHaveBeenCalledWith({
      data: { search: "Abebe" },
    });
    expect(ServerResponder).toHaveBeenCalledWith({}, { data: [] }, 200);
  });
});
