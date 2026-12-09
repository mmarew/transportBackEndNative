"use strict";

/**
 * Seed the DepositSource reference rows from Utils/ListOfSeedData.
 *
 * Idempotent: createDepositSource returns the existing row when the sourceKey
 * is already there, so this only inserts the missing sources (for example
 * "Transport company").
 *
 * Run: node scripts/seed-deposit-sources.js
 */

require("dotenv").config();
const { pool } = require("../Middleware/Database.config");
const { depositSources } = require("../Utils/ListOfSeedData");
const { createDepositSource } = require("../Services/DepositSource.service");

// DepositSource.depositSourceCreatedBy is a foreign key to Users, so the seeder
// needs a real user. Prefer a platform admin, else any user.
const findSeedUser = async () => {
  const [rows] = await pool.query(
    `SELECT u.userUniqueId FROM Users u
     JOIN UserRole ur ON ur.userUniqueId = u.userUniqueId
     WHERE ur.roleId IN (3, 6) AND u.userDeletedAt IS NULL
     LIMIT 1`,
  );
  if (rows[0]) return rows[0].userUniqueId;
  const [anyUser] = await pool.query(
    `SELECT userUniqueId FROM Users WHERE userDeletedAt IS NULL LIMIT 1`,
  );
  return anyUser[0]?.userUniqueId || null;
};

const main = async () => {
  const userUniqueId = await findSeedUser();
  if (!userUniqueId) {
    throw new Error("No user found to own the seeded deposit sources");
  }
  for (const source of depositSources) {
    const result = await createDepositSource({ ...source, user: { userUniqueId } });
    console.log(`${source.sourceKey}: ${result.message}`);
  }
  await pool.end();
};

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
