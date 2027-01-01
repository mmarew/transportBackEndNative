const journeyRoutePointsService = require("../Services/JourneyRoutePoints.service");
const ServerResponder = require("../Utils/ServerResponder");
const AppError = require("../Utils/AppError");
const { usersRoles } = require("../Utils/ListOfSeedData");
const { pool } = require("../Middleware/Database.config");
const { executeInTransaction } = require("../Utils/DatabaseTransaction");

const isPlatformAdmin = (user) =>
  [usersRoles.adminRoleId, usersRoles.supperAdminRoleId].includes(
    Number(user?.roleId),
  );

// Create a new journey route point
exports.createJourneyRoutePoint = async (req, res, next) => {
  try {
    if (!req.user || !req.user.userUniqueId) {
      return next(new AppError("Unauthorized", AppError.UNAUTHORIZED));
    }
    const userUniqueId = req.query.userUniqueId;
    if (userUniqueId === "self" || !isPlatformAdmin(req.user)) {
      req.body.userUniqueId = req.user.userUniqueId;
    }
    if (!isPlatformAdmin(req.user) && req.body?.journeyDecisionUniqueId) {
      const [[owner]] = await pool.query(
        `SELECT dr.userUniqueId AS driverUserUniqueId
         FROM JourneyDecisions jd
         JOIN DriverRequest dr ON dr.driverRequestId = jd.driverRequestId
         WHERE jd.journeyDecisionUniqueId = ?
         LIMIT 1`,
        [req.body.journeyDecisionUniqueId],
      );
      if (owner && owner.driverUserUniqueId !== req.user.userUniqueId) {
        return next(new AppError("Access denied", AppError.FORBIDDEN));
      }
    }
    const result = await executeInTransaction(async () => {
      return await journeyRoutePointsService.createJourneyRoutePoint(req.body);
    });
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

// Get all route points for a specific journey
exports.getJourneyRoutePoints = async (req, res, next) => {
  try {
    const { journeyDecisionUniqueId } = req.query;
    const result = await journeyRoutePointsService.getJourneyRoutePoints(
      journeyDecisionUniqueId,
      req.user,
    );
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

// Update a specific route point by pointId
exports.updateJourneyRoutePoint = async (req, res, next) => {
  try {
    const { pointId } = req.params;
    const { latitude, longitude } = req.body;
    if (!isPlatformAdmin(req.user)) {
      const [[row]] = await pool.query(
        `SELECT journeyRoutePointsCreatedBy FROM JourneyRoutePoints WHERE journeyRoutePointsUniqueId = ? LIMIT 1`,
        [pointId],
      );
      if (!row || row.journeyRoutePointsCreatedBy !== req.user?.userUniqueId) {
        return next(new AppError("Access denied", AppError.FORBIDDEN));
      }
    }
    const result = await executeInTransaction(async () => {
      return await journeyRoutePointsService.updateJourneyRoutePoint(
        pointId,
        latitude,
        longitude,
      );
    });
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

// Delete a specific route point by pointId
exports.deleteJourneyRoutePoint = async (req, res, next) => {
  try {
    const { pointId } = req.params;
    if (!isPlatformAdmin(req.user)) {
      const [[row]] = await pool.query(
        `SELECT journeyRoutePointsCreatedBy FROM JourneyRoutePoints WHERE journeyRoutePointsUniqueId = ? LIMIT 1`,
        [pointId],
      );
      if (!row || row.journeyRoutePointsCreatedBy !== req.user?.userUniqueId) {
        return next(new AppError("Access denied", AppError.FORBIDDEN));
      }
    }
    const result = await executeInTransaction(async () => {
      return await journeyRoutePointsService.deleteJourneyRoutePoint(pointId);
    });
    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};
