const { pool } = require("../Middleware/Database.config");
const { transactionStorage } = require("../Utils/TransactionContext");
const { v4: uuidv4 } = require("uuid");
const {
  sendSocketIONotificationToShipper,
  sendSocketIONotificationToCompany,
} = require("../Utils/Notifications");
const messageTypes = require("../Utils/MessageTypes.js");
const { currentDate } = require("../Utils/CurrentDate");
const { getData } = require("../CRUD/Read/ReadData");
const { db, assertCompanyAccess } = require("./CompanyHelper.service");
const AppError = require("../Utils/AppError");
const logger = require("../Utils/logger");
const { DOMAIN } = require("../Utils/Constants");
const {
  recordCompanyVehicleLocationFromJourney,
} = require("./CompanyFleetLocation.service");

// Create a new journey route point
exports.createJourneyRoutePoint = async (body, connection = null) => {
  try {
    // Input validation
    if (!body || typeof body !== "object") {
      throw new AppError("Invalid request body", AppError.BAD_REQUEST);
    }
    const {
      journeyDecisionUniqueId,
      latitude,
      longitude,
      shipperPhoneNumber,
      userUniqueId,
      ...additionalData
    } = body;
    // Validate required fields
    if (!journeyDecisionUniqueId || !latitude || !longitude || !userUniqueId) {
      throw new AppError(
        "Missing required fields: journeyDecisionUniqueId, latitude, longitude, and userUniqueId are required",
        AppError.BAD_REQUEST,
      );
    }

    // Check if journeyDecisionUniqueId exists
    const existingDecision = await getData({
      tableName: "JourneyDecisions",
      conditions: { journeyDecisionUniqueId },
      connection, // Pass connection for transaction support
    });
    if (!existingDecision || existingDecision.length === 0) {
      throw new AppError(
        "Invalid journeyDecisionUniqueId: Journey decision does not exist",
        AppError.NOT_FOUND,
      );
    }

    // Validate coordinate ranges
    if (
      latitude < DOMAIN.LATITUDE_MIN ||
      latitude > DOMAIN.LATITUDE_MAX ||
      longitude < DOMAIN.LONGITUDE_MIN ||
      longitude > DOMAIN.LONGITUDE_MAX
    ) {
      throw new AppError("Invalid coordinates provided", AppError.BAD_REQUEST);
    }

    // Use transaction storage for transaction support, or fall back to provided connection or pool
    const queryExecutor = transactionStorage.getStore() || connection || pool;

    const journeyRoutePointsUniqueId = uuidv4();
    const sql = `INSERT INTO JourneyRoutePoints (journeyRoutePointsUniqueId, journeyDecisionUniqueId, latitude, longitude, journeyRoutePointsCreatedBy, journeyRoutePointsCreatedAt) VALUES (?, ?, ?, ?, ?, ?)`;
    const values = [
      journeyRoutePointsUniqueId,
      journeyDecisionUniqueId,
      latitude,
      longitude,
      userUniqueId,
      currentDate(),
    ];

    await queryExecutor.query(sql, values);
    // Keep the company fleet vehicle's last position for the fleet map.
    // The driver app resolves the place name (reverse geocode) and sends it as
    // `description` (or `placeName`) so the backend makes no external calls.
    await recordCompanyVehicleLocationFromJourney({
      journeyDecisionUniqueId,
      latitude,
      longitude,
      recordedAt: currentDate(),
      placeName: additionalData?.placeName || additionalData?.description || null,
    });
    // Send notification if shipper phone number is provided
    // Note: Notifications sent outside transaction to avoid blocking
    if (shipperPhoneNumber) {
      try {
        await sendSocketIONotificationToShipper({
          phoneNumber: shipperPhoneNumber,
          eventName: "locationUpdateToShipper",
          message: {
            ...additionalData,
            journeyRoutePointsUniqueId,
            journeyDecisionUniqueId,
            latitude,
            longitude,
            message: "Driver location updated",
            messageTypes: messageTypes.update_drivers_location_to_shipper,
          },
        });
      } catch (notificationError) {
        logger.error("Error sending location update notification", {
          error: notificationError.message,
          stack: notificationError.stack,
        });
        // Log notification error but don't fail the entire operation
      }
    }

    // Push the same fix to the transport company tracking the journey, if any.
    // Resolve the owning company from the journey decision's fleet assignment.
    try {
      const [companyRows] = await db().query(
        `SELECT cbr.companyUniqueId
           FROM CompanyBidVehicleAssignment cba
           JOIN CompanyBidRequest cbr
             ON cbr.companyBidRequestUniqueId = cba.companyBidRequestUniqueId
          WHERE cba.journeyDecisionUniqueId = ?
            AND cba.assignmentDeletedAt IS NULL
          ORDER BY cba.assignmentId DESC
          LIMIT 1`,
        [journeyDecisionUniqueId],
      );
      const companyUniqueId = companyRows?.[0]?.companyUniqueId || null;
      if (companyUniqueId) {
        await sendSocketIONotificationToCompany({
          companyUniqueId,
          eventName: "locationUpdateToCompany",
          message: {
            ...additionalData,
            journeyRoutePointsUniqueId,
            journeyDecisionUniqueId,
            latitude,
            longitude,
            message: "Driver location updated",
            messageTypes: messageTypes.update_drivers_location_to_company,
          },
        });
      }
    } catch (companyNotificationError) {
      logger.error("Error sending company location update notification", {
        error: companyNotificationError.message,
        stack: companyNotificationError.stack,
      });
      // Log notification error but don't fail the entire operation
    }

    return {
      success: true,
      message: "Journey route point created successfully",
      data: {
        journeyRoutePointsUniqueId,
        journeyDecisionUniqueId,
        latitude,
        longitude,
      },
    };
  } catch (error) {
    throw new AppError(
      error.message || "Failed to create journey route point",
      error.statusCode || AppError.INTERNAL_SERVER_ERROR,
    );
  }
};

// Get all route points for a specific journey
// `user` is optional: when the journey is linked to a company fleet vehicle,
// only active members of that company (or platform admins) may read it.
exports.getJourneyRoutePoints = async (journeyDecisionUniqueId, user = {}) => {
  try {
    // Company scoping: resolve the owning company and the assigned driver/shipper
    // from the journey decision. Individual-driver journeys have no company link
    // and stay readable by any authenticated caller.
    const [companyRows] = await db().query(
      `SELECT cbr.companyUniqueId
         FROM CompanyBidVehicleAssignment cba
         JOIN CompanyBidRequest cbr
           ON cbr.companyBidRequestUniqueId = cba.companyBidRequestUniqueId
        WHERE cba.journeyDecisionUniqueId = ?
          AND cba.assignmentDeletedAt IS NULL
        ORDER BY cba.assignmentId DESC
        LIMIT 1`,
      [journeyDecisionUniqueId],
    );
    const ownedCompanyUniqueId = companyRows?.[0]?.companyUniqueId || null;

    // Resolve the driver and shipper who own this journey so they can still read
    // their own route points even when the job is company-linked.
    const [ownerRows] = await db().query(
      `SELECT dr.userUniqueId AS driverUserUniqueId,
              sr.userUniqueId AS shipperUserUniqueId
         FROM JourneyDecisions jd
         JOIN DriverRequest dr ON dr.driverRequestId = jd.driverRequestId
         JOIN ShipperRequest sr ON sr.shipperRequestId = jd.shipperRequestId
        WHERE jd.journeyDecisionUniqueId = ?
        LIMIT 1`,
      [journeyDecisionUniqueId],
    );
    const driverUserUniqueId = ownerRows?.[0]?.driverUserUniqueId || null;
    const shipperUserUniqueId = ownerRows?.[0]?.shipperUserUniqueId || null;

    const callerId = user?.userUniqueId;
    const { usersRoles } = require("../Utils/ListOfSeedData");
    const isAdmin = [
      usersRoles.adminRoleId,
      usersRoles.supperAdminRoleId,
    ].includes(Number(user?.roleId));
    const isOwner =
      !!callerId &&
      (callerId === driverUserUniqueId || callerId === shipperUserUniqueId);

    if (!isAdmin && !isOwner) {
      if (ownedCompanyUniqueId) {
        await assertCompanyAccess(user || {}, ownedCompanyUniqueId);
      } else {
        throw new AppError("Access denied", AppError.FORBIDDEN);
      }
    }

    const executor = transactionStorage.getStore() || pool;
    const sql = `SELECT * FROM JourneyRoutePoints WHERE journeyDecisionUniqueId = ? ORDER BY timestamp`;
    const [result] = await executor.query(sql, [journeyDecisionUniqueId]);

    return { message: "Journey route points fetched successfully", data: result };
  } catch (error) {
    throw new AppError(
      error.message || "Error getting Journey Route Points",
      error.statusCode || AppError.INTERNAL_SERVER_ERROR,
    );
  }
};

// Update a specific journey route point by pointId (partial update)
exports.updateJourneyRoutePoint = async (pointId, latitude, longitude) => {
  try {
    const setParts = [];
    const values = [];

    if (latitude !== undefined) {
      setParts.push("latitude = ?");
      values.push(latitude);
    }
    if (longitude !== undefined) {
      setParts.push("longitude = ?");
      values.push(longitude);
    }

    if (setParts.length === 0) {
      throw new AppError("No fields provided to update", AppError.BAD_REQUEST);
    }

    values.push(pointId);
    const sql = `UPDATE JourneyRoutePoints SET ${setParts.join(", ")} WHERE journeyRoutePointsUniqueId = ?`;
    const executor = transactionStorage.getStore() || pool;
    const [result] = await executor.query(sql, values);

    if (result.affectedRows > 0) {
      return { message: "Journey route point updated successfully", data: { pointId, latitude, longitude } };
    } else {
      throw new AppError("Failed to update journey route point", AppError.NOT_FOUND);
    }
  } catch (error) {
    throw new AppError(
      error.message || "Failed to update journey route point",
      error.statusCode || AppError.INTERNAL_SERVER_ERROR,
    );
  }
};

// Delete a specific journey route point by journeyRoutePointsUniqueId
exports.deleteJourneyRoutePoint = async (pointId) => {
  try {
    const executor = transactionStorage.getStore() || pool;
    const sql = `DELETE FROM JourneyRoutePoints WHERE journeyRoutePointsUniqueId = ?`;
    const [result] = await executor.query(sql, [pointId]);

    if (result.affectedRows > 0) {
      return {
        message: `Route point with ID ${pointId} deleted successfully`,
        data: null,
      };
    } else {
      throw new AppError("Failed to delete journey route point", AppError.NOT_FOUND);
    }
  } catch (error) {
    throw new AppError(
      error.message || "Failed to delete journey route point",
      error.statusCode || AppError.INTERNAL_SERVER_ERROR,
    );
  }
};
