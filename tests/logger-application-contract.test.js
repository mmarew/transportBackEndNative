"use strict";

const fs = require("fs");
const path = require("path");

const logger = require("../Utils/logger");

// Utils/logger exports a winston logger with the ApplicationLogger class
// attached as `logger.application`. Calling a helper directly on `logger`
// (e.g. `logger.securityEvent(...)`) throws at runtime, and unit tests that
// mock the logger module wholesale will not catch it. This contract test uses
// the REAL logger and scans service/middleware sources for that misuse.
const APPLICATION_HELPERS = [
  "apiRequest",
  "apiError",
  "databaseQuery",
  "databaseError",
  "commissionCreated",
  "paymentProcessed",
  "userLogin",
  "securityEvent",
];

const SOURCE_ROOTS = ["Services", "Middleware", "Controllers"];

const listJsFiles = (dir) => {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  return entries.flatMap((entry) => {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) return listJsFiles(fullPath);
    return entry.name.endsWith(".js") ? [fullPath] : [];
  });
};

const repoRoot = path.join(__dirname, "..");

describe("logger application contract", () => {
  test("exposes every ApplicationLogger helper under logger.application", () => {
    expect(logger.application).toBeDefined();
    for (const helper of APPLICATION_HELPERS) {
      expect(typeof logger.application[helper]).toBe("function");
    }
  });

  test("sources never call application helpers directly on logger", () => {
    const pattern = new RegExp(
      `\\blogger\\.(${APPLICATION_HELPERS.join("|")})\\s*\\(`,
    );
    const offenders = SOURCE_ROOTS.flatMap((root) => {
      const absoluteRoot = path.join(repoRoot, root);
      if (!fs.existsSync(absoluteRoot)) return [];
      return listJsFiles(absoluteRoot)
        .filter((file) => pattern.test(fs.readFileSync(file, "utf8")))
        .map((file) => path.relative(repoRoot, file));
    });

    expect(offenders).toEqual([]);
  });
});
