/**
 * Standalone schema migration runner.
 *
 * `createTable()` only creates a fresh database from the ordered
 * `Database/schema/*.js` slices and seeds bootstrap rows; it never applies
 * ALTER/rebuild migrations. Existing deployments run this script explicitly
 * after deploying. Safe to run multiple times.
 */

require("dotenv").config();

const logger = require("../Utils/logger");
const {
  runSchemaMigrations,
} = require("../Services/Database/tableManage.service");

runSchemaMigrations()
  .then((result) => {
    logger.info(result.message);
    process.exit(0);
  })
  .catch((error) => {
    logger.error("Schema migration failed", {
      error: error.message,
      stack: error.stack,
    });
    process.exit(1);
  });
