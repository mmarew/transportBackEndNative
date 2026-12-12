"use strict";

// Defense in depth for the database-maintenance surface: even if a route is
// added without the middleware, controllers and services must fail closed in
// production.

jest.mock("../Middleware/Database.config", () => ({
  pool: { query: jest.fn() },
  config: {},
}));

jest.mock("../Services/Database", () => ({
  dropTable: jest.fn(),
  dropAllTables: jest.fn(),
  updateTable: jest.fn(),
  changeColumnProperty: jest.fn(),
  dropColumn: jest.fn(),
  addIndex: jest.fn(),
  dropIndex: jest.fn(),
  dropForeignKey: jest.fn(),
  addForeignKey: jest.fn(),
}));

jest.mock("../Utils/DatabaseTransaction", () => ({
  executeInTransaction: jest.fn(async (fn) => fn()),
}));

jest.mock("../Utils/ServerResponder", () => jest.fn());

const controllers = require("../Controllers/Database.controller");
const databaseService = require("../Services/Database");
const tableManage = require("../Services/Database/tableManage.service");
const columnManage = require("../Services/Database/columnManage.service");
const Config = require("../Utils/Config");
const { pool } = require("../Middleware/Database.config");

Config.NODE_ENV = "production";

const CONTROLLER_CASES = [
  ["dropTableController", { body: { tables: ["Users"] }, params: {} }, "dropTable"],
  ["dropAllTablesController", { body: {}, params: {} }, "dropAllTables"],
  [
    "updateTableController",
    { body: { columnName: "x", columnType: "INT", defaultValue: "0" }, params: { tableName: "Users" } },
    "updateTable",
  ],
  [
    "changeColumnPropertyController",
    {
      body: { oldColumnName: "a", newColumnName: "b", newColumnType: "INT" },
      params: { tableName: "Users" },
    },
    "changeColumnProperty",
  ],
  ["dropColumnController", { body: {}, params: { tableName: "Users", columnName: "phone" } }, "dropColumn"],
  ["addIndexController", { body: {}, params: { tableName: "Users" } }, "addIndex"],
  ["dropIndexController", { body: {}, params: { tableName: "Users" } }, "dropIndex"],
  ["dropForeignKeyController", { body: {}, params: { tableName: "Users" } }, "dropForeignKey"],
  ["addForeignKeyController", { body: {}, params: { tableName: "Users" } }, "addForeignKey"],
];

const SERVICE_CASES = [
  ["tableManage", "dropTable", [["Users"]]],
  ["tableManage", "dropAllTables", []],
  [
    "tableManage",
    "updateTable",
    ["Users", { columnName: "x", columnType: "INT", defaultValue: "0" }],
  ],
  [
    "columnManage",
    "changeColumnProperty",
    ["Users", { oldColumnName: "a", newColumnName: "b", newColumnType: "INT" }],
  ],
  ["columnManage", "dropColumn", ["Users", "phone"]],
  ["columnManage", "addIndex", ["Users", { indexName: "idx", columnName: "phone" }]],
  ["columnManage", "dropIndex", ["Users", { indexName: "idx" }]],
  ["columnManage", "dropForeignKey", ["Users", { constraintName: "fk" }]],
  [
    "columnManage",
    "addForeignKey",
    ["Users", { constraintName: "fk", columnName: "phone", references: {} }],
  ],
];

describe("database write layers in production", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test.each(CONTROLLER_CASES)(
    "%s refuses before calling the service",
    async (controllerName, reqInit, serviceMethod) => {
      const req = { ...reqInit };
      const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
      const next = jest.fn();

      await controllers[controllerName](req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(next.mock.calls[0][0]).toMatchObject({ statusCode: 404 });
      expect(databaseService[serviceMethod]).not.toHaveBeenCalled();
    },
  );

  test.each(SERVICE_CASES)(
    "%s.%s refuses before running SQL",
    async (moduleName, method, args) => {
      const serviceModule =
        moduleName === "tableManage" ? tableManage : columnManage;

      await expect(serviceModule[method](...args)).rejects.toMatchObject({
        statusCode: 404,
      });
      expect(pool.query).not.toHaveBeenCalled();
    },
  );
});
