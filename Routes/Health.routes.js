const express = require("express");
const router = express.Router();
const { ping, getPoolMetrics } = require("../Middleware/Database.config");
const {
  checkDatabaseHealth,
  getDatabaseStats,
} = require("../Utils/DatabaseHealth");
const { getQueryStats } = require("../Middleware/QueryPerformance");
const AppError = require("../Utils/AppError");
const { currentDate } = require("../Utils/CurrentDate");
const { HEALTH_ENDPOINTS } = require("./EndPoints/health.endpoints");
const { clearFixedDataCache: clearCacheController } = require("../Controllers/Health.controller");
const { HTTP_STATUS } = require("../Utils/Constants");
const { verifyTokenOfAxios } = require("../Middleware/VerifyToken");
const { verifyAdminsIdentity } = require("../Middleware/VerifyUsersIdentity");

// Liveness stays public. Anything that exposes database internals or mutates
// process state is admin-only (CWE-862 / information disclosure).
const adminOnly = [verifyTokenOfAxios, verifyAdminsIdentity];

// Simple health check with DB reachability indicator
router.get(HEALTH_ENDPOINTS.HEALTH_CHECK, async (req, res, next) => {
  try {
    const startedAt = currentDate();
    let db = "up";
    try {
      await ping();
    } catch {
      db = "down";
    }

    const statusCode = db === "up" ? HTTP_STATUS.OK : HTTP_STATUS.SERVICE_UNAVAILABLE;
    return res.status(statusCode).json({
      message: "success",
      status: "ok",
      uptimeSeconds: Math.round(process.uptime()),
      db,
      responseTimeMs: currentDate() - startedAt,
      timestamp: currentDate(),
    });
  } catch (error) {
    next(error);
  }
});

// Enhanced database health check endpoint
router.get(HEALTH_ENDPOINTS.DATABASE_HEALTH, ...adminOnly, async (req, res) => {
  try {
    const health = await checkDatabaseHealth();
    const statusCode =
      health.status === "healthy"
        ? HTTP_STATUS.OK
        : health.status === "degraded"
          ? HTTP_STATUS.OK
          : HTTP_STATUS.SERVICE_UNAVAILABLE;
    res.status(statusCode).json(health);
  } catch {
    res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).json({
      message: "error",
      error: "Health check failed",
    });
  }
});

// Database statistics endpoint
router.get(HEALTH_ENDPOINTS.DATABASE_STATS, ...adminOnly, async (req, res, next) => {
  try {
    const stats = await getDatabaseStats();
    const queryStats = getQueryStats();
    const poolMetrics = getPoolMetrics();

    res.status(HTTP_STATUS.OK).json({
      message: "success",
      data: {
        pool: poolMetrics,
        queries: queryStats,
        server: stats.server,
        tables: stats.tables,
      },
    });
  } catch {
    next(new AppError("Failed to retrieve database statistics", AppError.INTERNAL_SERVER_ERROR));
  }
});

// Clear FixedData cache (used by test suites and ops; admin-only).
router.get(HEALTH_ENDPOINTS.CLEAR_CACHE, ...adminOnly, clearCacheController);

module.exports = router;
