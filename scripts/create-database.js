/**
 * Fresh-database bootstrap.
 *
 * Creates the schema from the ordered `Database/schema/*.js` slices and then
 * applies the idempotent migrations. Schema changes are intentionally NOT
 * exposed over HTTP anymore: use this CLI (or `npm run db:migrate` on an
 * existing database) from the deployment pipeline instead.
 */

require("dotenv").config();

const logger = require("../Utils/logger");
const {
  createTable,
  runSchemaMigrations,
} = require("../Services/Database/tableManage.service");

createTable()
  .then((created) => {
    logger.info(created?.message || "Database schema created");
    return runSchemaMigrations();
  })
  .then((migrated) => {
    logger.info(migrated?.message || "Schema migrations applied");
    process.exit(0);
  })
  .catch((error) => {
    logger.error("Database bootstrap failed", {
      error: error.message,
      stack: error.stack,
    });
    process.exit(1);
  });
