"use strict";

// createTable() must be able to install the same predefined dataset that
// POST /api/admin/installPreDefinedData installs, while HTTP DDL stays closed
// and startup does not reseed an existing deployment on every boot.

const fs = require("fs");
const path = require("path");

jest.mock("../Middleware/Database.config", () => ({
  pool: { query: jest.fn(), getConnection: jest.fn() },
  config: {},
}));

const {
  shouldInstallSeedsForCreateTable,
} = require("../Services/Database/tableManage.service");
const {
  installPreDefinedData,
  installPreDefinedDataForUser,
} = require("../Services/Database/seedData.service");

const ROOT = path.join(__dirname, "..");
const readSource = (relativePath) =>
  fs.readFileSync(path.join(ROOT, relativePath), "utf8");

describe("createTable seed installation", () => {
  describe("shouldInstallSeedsForCreateTable", () => {
    it("installs seeds by default when the database was just created", () => {
      expect(shouldInstallSeedsForCreateTable(undefined, true)).toBe(true);
    });

    it("does not reseed an existing database by default", () => {
      expect(shouldInstallSeedsForCreateTable(undefined, false)).toBe(false);
    });

    it("always installs when explicitly requested", () => {
      expect(shouldInstallSeedsForCreateTable(true, false)).toBe(true);
      expect(shouldInstallSeedsForCreateTable(true, true)).toBe(true);
    });

    it("never installs when explicitly disabled", () => {
      expect(shouldInstallSeedsForCreateTable(false, true)).toBe(false);
      expect(shouldInstallSeedsForCreateTable(false, false)).toBe(false);
    });
  });

  it("runs the shared predefined dataset after bootstrapping users and roles", () => {
    const source = readSource("Services/Database/tableManage.service.js");
    const createTableStart = source.indexOf("const createTable = async (");
    const createTableEnd = source.indexOf("const dropTable = async", createTableStart);

    expect(createTableStart).toBeGreaterThan(-1);
    expect(createTableEnd).toBeGreaterThan(createTableStart);

    const createTableBody = source.slice(createTableStart, createTableEnd);
    const seedCall = createTableBody.indexOf(
      "installPreDefinedDataForUser(adminUser)",
    );
    const systemUserBootstrap = createTableBody.indexOf("await createUserSystem()");

    expect(systemUserBootstrap).toBeGreaterThan(-1);
    expect(seedCall).toBeGreaterThan(systemUserBootstrap);
    expect(createTableBody).toContain(
      'require("./seedData.service")',
    );
  });

  it("exposes a request-free seed entry point and keeps the HTTP wrapper thin", () => {
    expect(typeof installPreDefinedDataForUser).toBe("function");
    expect(typeof installPreDefinedData).toBe("function");

    const source = readSource("Services/Database/seedData.service.js");
    expect(source).toContain(
      "installPreDefinedDataForUser = async (user) =>",
    );
    expect(source).toContain("installPreDefinedDataForUser(req?.user)");
  });

  it("makes `npm run db:create` install the full seed set", () => {
    const source = readSource("scripts/create-database.js");
    expect(source).toContain("createTable({ installSeeds: true })");
  });

  it("keeps application startup on the fresh-database-only default", () => {
    const source = readSource("App.js");
    expect(source).toMatch(/await createTable\(\)/);
    expect(source).not.toMatch(/createTable\(\s*\{\s*installSeeds/);
  });

  it("never installs seeds through the HTTP createTable endpoint", () => {
    const controller = readSource("Controllers/Database.controller.js");
    const createTableControllerStart = controller.indexOf(
      "const createTableController",
    );
    const createTableControllerEnd = controller.indexOf(
      "const ",
      createTableControllerStart + 10,
    );

    expect(createTableControllerStart).toBeGreaterThan(-1);
    const body = controller.slice(
      createTableControllerStart,
      createTableControllerEnd,
    );
    expect(body).toContain("HTTP_STATUS.GONE");
    expect(body).not.toContain("installPreDefinedDataForUser");
    expect(body).not.toContain("databaseService.createTable");
  });
});
