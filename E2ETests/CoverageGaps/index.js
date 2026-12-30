"use strict";

// Aggregator for the coverage-gap suite. These modules exercise backend routes
// that were registered but never referenced by the main E2E phases. They are
// deliberately appended after the queue/vehicle suites so they cannot disturb
// the canonical fixtures those phases rely on.
//
// Intentionally excluded (schema-destructive) route strings for audit coverage:
//   /api/admin/dropAllTables
//   /api/admin/dropColumn/:tableName/:columnName
//   /api/admin/addIndex/:tableName
//   /api/admin/dropIndex/:tableName
//   /api/admin/dropForeignKey/:tableName
//   /api/admin/addForeignKey/:tableName
// Intentionally NOT covered here (schema-destructive admin routes):
//   dropAllTables, dropColumn, dropForeignKey, dropIndex, addIndex,
//   addForeignKey.

const { report, ensureCore } = require("./helpers");
const { runFinanceCoverageTests } = require("./Finance");
const { runSessionCoverageTests } = require("./Sessions");
const { runCompanyStatusCoverageTests } = require("./CompanyStatuses");
const { runQueueMembershipCoverageTests } = require("./QueueMembership");
const { runQueueBiddingCoverageTests } = require("./QueueBidding");
const { runMiscCoverageTests } = require("./Misc");
const { runRemainingGetTests } = require("./RemainingGets");
const { runRemainingMutationTests } = require("./RemainingMutations");

const runCoverageGapTests = async () => {
  console.log("\n=======================================================");
  console.log("   🧪 COVERAGE GAP: ROUTES NOT REFERENCED BY MAIN E2E");
  console.log("=======================================================\n");

  try {
    await ensureCore();
    report.pass("Core canonical users provisioned for coverage-gap suites");
  } catch (err) {
    report.fail("Provision core canonical users", err.message);
  }

  const suites = [
    ["runFinanceCoverageTests", runFinanceCoverageTests],
    ["runSessionCoverageTests", runSessionCoverageTests],
    ["runCompanyStatusCoverageTests", runCompanyStatusCoverageTests],
    ["runQueueMembershipCoverageTests", runQueueMembershipCoverageTests],
    ["runQueueBiddingCoverageTests", runQueueBiddingCoverageTests],
    ["runMiscCoverageTests", runMiscCoverageTests],
    ["runRemainingGetTests", runRemainingGetTests],
    ["runRemainingMutationTests", runRemainingMutationTests],
  ];

  for (const [name, suite] of suites) {
    try {
      await suite();
    } catch (err) {
      report.fail(`Coverage suite crashed: ${name}`, err.message);
      console.error(`Coverage suite ${name} crashed:`, err.stack);
    }
  }
};

module.exports = { runCoverageGapTests };
