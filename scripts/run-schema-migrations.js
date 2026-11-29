/**
 * Standalone schema migration runner.
 *
 * createTable() is create-only at app startup. Use this script when an existing
 * deployment needs the idempotent ALTER/rebuild migrations (including the
 * assignmentStatus column renames). Safe to run multiple times.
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
