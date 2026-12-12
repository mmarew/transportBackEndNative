"use strict";

// CWE-862 / operational safety: the database-maintenance router is developer
// tooling. In production every PUT/DELETE must be unreachable, while
// development keeps working unchanged.
//
// The route table is checked statically instead of through a live Express app
// so this suite does not need a database or the HTTP stack.

const fs = require("fs");
const path = require("path");
const Config = require("../Utils/Config");
const {
  databaseWritesDisabled,
  blockDatabaseWritesInProduction,
  assertDatabaseWritesAllowed,
} = require("../Middleware/DatabaseWriteGuard");

const setEnv = (nodeEnv) => {
  Config.NODE_ENV = nodeEnv;
};

const nextError = (req) => {
  const next = jest.fn();
  blockDatabaseWritesInProduction(req, {}, next);
  return next.mock.calls[0][0];
};

describe("database write guard", () => {
  afterEach(() => {
    setEnv("test");
  });

  test.each(["PUT", "PATCH", "DELETE", "put", "delete"])(
    "blocks %s in production",
    (method) => {
      setEnv("production");

      const error = nextError({ method });

      expect(error).toBeDefined();
      expect(error.statusCode).toBe(404);
      expect(error.message).toMatch(/disabled in production/i);
    },
  );

  test.each(["GET", "HEAD", "OPTIONS"])(
    "allows %s in production",
    (method) => {
      setEnv("production");
      expect(nextError({ method })).toBeUndefined();
    },
  );

  test("allows writes outside production", () => {
    setEnv("development");
    expect(nextError({ method: "DELETE" })).toBeUndefined();
    expect(() => assertDatabaseWritesAllowed()).not.toThrow();
  });

  test("reports production state", () => {
    setEnv("production");
    expect(databaseWritesDisabled()).toBe(true);
    expect(() => assertDatabaseWritesAllowed()).toThrow(
      expect.objectContaining({ statusCode: 404 }),
    );
  });
});

describe("database router coverage", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "../Routes/Database.routes.js"),
    "utf8",
  );

  test("every PUT/DELETE route is guarded", () => {
    const mutationBlocks = source.match(/router\.(put|delete)\([\s\S]*?\n\);/g) || [];

    expect(mutationBlocks).toHaveLength(9);
    for (const block of mutationBlocks) {
      expect(block).toContain("blockDatabaseWritesInProduction");
    }
  });
});
