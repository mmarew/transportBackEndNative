/**
 * Standalone schema migration runner.
 *
 * createTable() automatically applies the membershipStatus conversion at
 * startup. Use this script when an existing deployment needs the remaining
 * idempotent ALTER/rebuild migrations (including assignmentStatus renames).
 * Safe to run multiple times.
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
