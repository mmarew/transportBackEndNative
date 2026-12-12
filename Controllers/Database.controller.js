const databaseService = require("../Services/Database");
const {
  assertDatabaseWritesAllowed,
} = require("../Middleware/DatabaseWriteGuard");
const ServerResponder = require("../Utils/ServerResponder");
const { executeInTransaction } = require("../Utils/DatabaseTransaction");
const { HTTP_STATUS, TIME } = require("../Utils/Constants");

const createTableController = async (req, res, next) => {
  try {
    // CWE-862 / defense-in-depth: schema DDL must never be triggered over HTTP.
    // This endpoint used to be reachable without authentication and executed
    // the full schema + migrations. Schema is now owned by deployment tooling:
    // fresh databases run `npm run db:create`; existing ones `npm run db:migrate`.
    res.status(HTTP_STATUS.GONE).json({
      message: "Database schema is managed by migrations",
      error:
        "POST /api/admin/createTable no longer performs DDL. Run `npm run db:migrate` (or `npm run db:create` for a fresh database).",
    });
  } catch (error) {
    next(error);
  }
};

const getAllTablesController = async (req, res, next) => {
  try {
    const response = await databaseService.getAllTables();
    ServerResponder(res, response);
  } catch (error) {
    next(error);
  }
};

const dropTableController = async (req, res, next) => {
  try {
    assertDatabaseWritesAllowed();
    const tables = req.body.tables;
    if (!tables) {
      return res.status(HTTP_STATUS.BAD_REQUEST).json({ message: "Table name is required" });
    }
    const result = await executeInTransaction(
      async () => {
        return await databaseService.dropTable(tables);
      },
      { timeout: TIME.FIVE_MINUTES_MS }, // 5 minutes — dropping many/large tables exceeds 30s
    );
    res.status(HTTP_STATUS.OK).json(result);
  } catch (error) {
    next(error);
  }
};

const dropAllTablesController = async (req, res, next) => {
  try {
    assertDatabaseWritesAllowed();
    const result = await databaseService.dropAllTables();
    res.status(HTTP_STATUS.OK).json(result);
  } catch (error) {
    next(error);
  }
};

const updateTableController = async (req, res, next) => {
  try {
    assertDatabaseWritesAllowed();
    const result = await executeInTransaction(async () => {
      return await databaseService.updateTable(req.params.tableName, req.body);
    });
    res.status(HTTP_STATUS.OK).json(result);
  } catch (error) {
    next(error);
  }
};

const changeColumnPropertyController = async (req, res, next) => {
  try {
    assertDatabaseWritesAllowed();
    const { tableName } = req.params;
    const result = await executeInTransaction(async () => {
      return await databaseService.changeColumnProperty(tableName, req.body);
    });
    res.status(HTTP_STATUS.OK).json(result);
  } catch (error) {
    next(error);
  }
};

const dropColumnController = async (req, res, next) => {
  try {
    assertDatabaseWritesAllowed();
    const { tableName, columnName } = req.params;
    const result = await executeInTransaction(async () => {
      return await databaseService.dropColumn(tableName, columnName);
    });
    res.status(HTTP_STATUS.OK).json(result);
  } catch (error) {
    next(error);
  }
};

const addIndexController = async (req, res, next) => {
  try {
    assertDatabaseWritesAllowed();
    const { tableName } = req.params;
    const result = await executeInTransaction(async () => {
      return await databaseService.addIndex(tableName, req.body);
    });
    res.status(HTTP_STATUS.OK).json(result);
  } catch (error) {
    next(error);
  }
};

const dropIndexController = async (req, res, next) => {
  try {
    assertDatabaseWritesAllowed();
    const { tableName } = req.params;
    const result = await executeInTransaction(async () => {
      return await databaseService.dropIndex(tableName, req.body);
    });
    res.status(HTTP_STATUS.OK).json(result);
  } catch (error) {
    next(error);
  }
};

const dropForeignKeyController = async (req, res, next) => {
  try {
    assertDatabaseWritesAllowed();
    const { tableName } = req.params;
    const result = await executeInTransaction(async () => {
      return await databaseService.dropForeignKey(tableName, req.body);
    });
    res.status(HTTP_STATUS.OK).json(result);
  } catch (error) {
    next(error);
  }
};

const addForeignKeyController = async (req, res, next) => {
  try {
    assertDatabaseWritesAllowed();
    const { tableName } = req.params;
    const result = await executeInTransaction(async () => {
      return await databaseService.addForeignKey(tableName, req.body);
    });
    res.status(HTTP_STATUS.OK).json(result);
  } catch (error) {
    next(error);
  }
};

const getTableColumnsController = async (req, res, next) => {
  try {
    const response = await databaseService.getTableColumns(
      req.params.tableName,
    );
    ServerResponder(res, response);
  } catch (error) {
    next(error);
  }
};

const installPreDefinedDataController = async (req, res, next) => {
  try {
    // Seed data installs many records across multiple tables — extend timeout to 5 minutes.
    const result = await executeInTransaction(
      async () => {
        return await databaseService.installPreDefinedData(req);
      },
      { timeout: TIME.FIVE_MINUTES_MS }, // 5 minutes
    );
    res.status(HTTP_STATUS.OK).json(result);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  installPreDefinedDataController,
  getTableColumnsController,
  createTableController,
  getAllTablesController,
  dropTableController,
  dropAllTablesController,
  updateTableController,
  changeColumnPropertyController,
  dropColumnController,
  addIndexController,
  dropIndexController,
  dropForeignKeyController,
  addForeignKeyController,
};
