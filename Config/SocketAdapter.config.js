const { Server: SocketServer } = require("socket.io");
const Config = require("../Utils/Config");
const { allowedOrigins } = require("./AllowedOrigins");
const { createAdapter } = require("@socket.io/redis-adapter");
const Redis = require("ioredis");
const WSPusher = require("../Utils/WSPusher");
const { socketIO, sendError } = require("../Utils/WsServerResponder");
const { removeSocket } = require("../Utils/WsConnectionStore");
const {
  sendSocketIONotificationToShipper,
  sendSocketIONotificationToDriver,
  sendSocketIONotificationToCompany,
} = require("../Utils/Notifications");
const { saveLastLocation } = require("../Utils/LastLocationStore");
const {
  recordCompanyVehicleLocationFromJourney,
} = require("../Services/CompanyFleetLocation.service");
const messageTypes = require("../Utils/MessageTypes");

const logger = require("../Utils/logger");

// Give an authentication error packet time to reach the client before the
// transport is closed. Without this, a rejected handshake (revoked token,
// missing token) would keep an unauthenticated socket connected.
const WS_AUTH_REJECT_CLOSE_MS = 250;
const { getShipperRequestByRequestUniqueId } = require("../CRUD/Read/ReadData");

async function initSocket({ httpServer }) {
  const io = new SocketServer(httpServer, {
    cors: {
      origin: allowedOrigins(),
      credentials: true,
    },
    allowEIO3: true, // Allow Engine.IO v3 clients
    transports: ["websocket", "polling"], // Support both transports
  });

  const UPSTASH_REDIS_URL = Config.REDIS.URL; // Changed this line

  // Only use Redis adapter if UPSTASH_REDIS_URL is configured
  if (UPSTASH_REDIS_URL) {
    try {
      const redisOptions = {
        tls: {},
        connectTimeout: 10000, // optional: 10s timeout
        retryStrategy: (times) => {
          const delay = Math.min(times * 50, 2000);
          return delay;
        },
        maxRetriesPerRequest: null, // Set to null to prevent MaxRetriesPerRequestError
        enableReadyCheck: true,
        enableOfflineQueue: true, // Enable queue for Socket.IO adapter to work when disconnected
        lazyConnect: true, // Don't connect immediately - wait until ready
      };

      const pubClient = new Redis(UPSTASH_REDIS_URL, redisOptions);

      // Create subClient with same options to ensure enableOfflineQueue is set
      const subClient = new Redis(UPSTASH_REDIS_URL, redisOptions);

      pubClient.on("error", (err) => {
        logger.error("Redis Pub Client Error", {
          error: err.message,
          code: err.code,
          stack: err.stack,
        });
        // Don't throw - let the app continue without Redis
      });

      subClient.on("error", (err) => {
        logger.error("Redis Sub Client Error", {
          error: err.message,
          code: err.code,
          stack: err.stack,
        });
        // Don't throw - let the app continue without Redis
      });

      // Handle MaxRetriesPerRequestError specifically
      pubClient.on("close", () => {
        logger.warn("Redis Pub Client Connection Closed");
      });

      subClient.on("close", () => {
        logger.warn("Redis Sub Client Connection Closed");
      });

      pubClient.on("reconnecting", (time) => {
        logger.info(`Redis Pub Client Reconnecting in ${time}ms`);
      });

      subClient.on("reconnecting", (time) => {
        logger.info(`Redis Sub Client Reconnecting in ${time}ms`);
      });

      pubClient.on("connect", () => {
        logger.info("Redis Pub Client Connected");
      });

      subClient.on("connect", () => {
        logger.info("Redis Sub Client Connected");
      });

      // Wait for Redis to be ready before initializing adapter
      // This prevents "Stream isn't writeable" errors
      const initializeAdapter = async () => {
        try {
          // Wait for both clients to be ready (or timeout after 5 seconds)
          await Promise.race([
            Promise.all([
              new Promise((resolve, reject) => {
                if (pubClient.status === "ready") {
                  resolve();
                } else {
                  const timeout = setTimeout(() => {
                    pubClient.removeListener("ready", resolve);
                    reject(new Error("Pub client connection timeout"));
                  }, 5000);
                  pubClient.once("ready", () => {
                    clearTimeout(timeout);
                    resolve();
                  });
                  pubClient.once("error", (err) => {
                    clearTimeout(timeout);
                    reject(err);
                  });
                }
              }),
              new Promise((resolve, reject) => {
                if (subClient.status === "ready") {
                  resolve();
                } else {
                  const timeout = setTimeout(() => {
                    subClient.removeListener("ready", resolve);
                    reject(new Error("Sub client connection timeout"));
                  }, 5000);
                  subClient.once("ready", () => {
                    clearTimeout(timeout);
                    resolve();
                  });
                  subClient.once("error", (err) => {
                    clearTimeout(timeout);
                    reject(err);
                  });
                }
              }),
            ]),
            new Promise((resolve, reject) =>
              setTimeout(
                () => reject(new Error("Redis connection timeout")),
                5000,
              ),
            ),
          ]);

          // Both clients are ready, initialize adapter
          // This can happen if Redis disconnects between ready check and adapter creation
          io.adapter(createAdapter(pubClient, subClient));
          logger.info("Socket.IO Redis Adapter initialized");
        } catch (adapterError) {
          // Check if it's a timeout or connection error - these are expected when Redis is unavailable
          const isTimeoutOrConnectionError =
            adapterError.message?.includes("timeout") ||
            adapterError.message?.includes("connection") ||
            adapterError.message?.includes("ECONNREFUSED") ||
            adapterError.message?.includes("ETIMEDOUT");

          if (isTimeoutOrConnectionError) {
            logger.warn(
              "Redis adapter initialization skipped - Redis unavailable (continuing in single-server mode)",
              {
                error: adapterError.message,
                name: adapterError.name,
              },
            );
          } else {
            logger.error("Failed to initialize Redis adapter", {
              error: adapterError.message,
              name: adapterError.name,
              stack: adapterError.stack,
            });
          }
          // Continue without Redis adapter (single server mode)
          // Don't throw - let the app continue
        }
      };

      // Initialize adapter asynchronously - don't await to prevent blocking
      initializeAdapter().catch((error) => {
        logger.error("Error during adapter initialization", {
          error: error.message,
          name: error.name,
          stack: error.stack,
        });
        // Continue without Redis adapter (single server mode)
      });
    } catch (redisError) {
      logger.error("Failed to connect to Redis", {
        error: redisError.message,
        code: redisError.code,
        stack: redisError.stack,
      });
      // Continue without Redis adapter (single server mode)
    }
  } else {
    logger.warn(
      "UPSTASH_REDIS_URL not configured - running in single server mode",
    );
  }

  // set io instance to a global variable to re use it in other modules
  socketIO.io = io;

  io.on("connection", (socket) => {
    logger.info("Socket connection attempt", {
      socketId: socket.id,
      handshake: socket.handshake.auth,
    });

    // Handle connection errors
    socket.on("error", (error) => {
      logger.error("Socket error", {
        socketId: socket.id,
        error: error.message,
        stack: error.stack,
      });
    });

    socket.on("connect_error", (error) => {
      logger.error("Socket connection error", {
        socketId: socket.id,
        error: error.message,
        stack: error.stack,
      });
    });

    // Initialize socket with authentication
    WSPusher({ io, socket })
      .then(() => {
        // WSPusher reports auth failures with sendError() and returns without
        // registering the socket (no userType). Close it once the error packet
        // has had a chance to arrive, so revoked/absent tokens cannot hold an
        // unauthenticated realtime channel open.
        if (!socket.userType) {
          setTimeout(() => socket.disconnect(true), WS_AUTH_REJECT_CLOSE_MS);
          return null;
        }
        return socket;
      })
      .catch((error) => {
        logger.application.apiError(error, {
          originalUrl: "WebSocket:WSPusher",
          method: "WS",
          ip: socket.handshake.address,
        });
        sendError(socket, error, "WS_INIT_FAILED");
        socket.disconnect();
      });

    socket.on("message", (msg) => {
      logger.debug("Socket message received", { msg });
      socket.emit("response", "Message received");
    });

    // ── Queue dispatch rooms ────────────────────────────────────────────────
    // Subscribe to a queue organization's real-time updates.
    //   payload: { queueOrganizationUniqueId, queueDate? }
    // Joins the org-wide room (all dates) and, when a queueDate is given, the
    // org+day room (drivers after check-in, admins while managing the queue).
    socket.on("queue:subscribe", (payload = {}) => {
      try {
        const { queueOrganizationUniqueId, queueDate } = payload || {};
        if (!queueOrganizationUniqueId) {
          return sendError(
            socket,
            "queueOrganizationUniqueId is required",
            "BAD_REQUEST",
            "queue",
          );
        }
        if (queueDate) {
          socket.join(`queueOrg:${queueOrganizationUniqueId}:${queueDate}`);
          logger.debug("Socket joined queue day room", {
            socketId: socket.id,
            queueOrganizationUniqueId,
            queueDate,
          });
        }
        socket.join(`queueOrg:${queueOrganizationUniqueId}`);
        socket.emit("queue:subscribed", {
          status: "success",
          message: "success",
          data: { queueOrganizationUniqueId, queueDate },
        });
      } catch (error) {
        logger.error("queue:subscribe error", {
          socketId: socket.id,
          error: error.message,
        });
        sendError(
          socket,
          "Failed to subscribe to queue",
          "INTERNAL_SERVER_ERROR",
          "queue",
        );
      }
    });

    socket.on("queue:unsubscribe", (payload = {}) => {
      try {
        const { queueOrganizationUniqueId, queueDate } = payload || {};
        if (queueOrganizationUniqueId) {
          socket.leave(`queueOrg:${queueOrganizationUniqueId}`);
          if (queueDate)
            socket.leave(`queueOrg:${queueOrganizationUniqueId}:${queueDate}`);
        }
        socket.emit("queue:unsubscribed", {
          status: "success",
          message: "success",
        });
      } catch (error) {
        logger.error("queue:unsubscribe error", {
          socketId: socket.id,
          error: error.message,
        });
      }
    });

    socket.on("locationUpdateToShipper", async (data, ack) => {
      try {
        let phoneNumberOfShipper = data?.shipperPhoneNumber;

        // If phone number is missing but we have request ID, fetch it
        if (!phoneNumberOfShipper && data?.shipperRequestUniqueId) {
          try {
            const shipperRequest = await getShipperRequestByRequestUniqueId(
              data.shipperRequestUniqueId,
            );
            phoneNumberOfShipper = shipperRequest?.phoneNumber;
          } catch (lookupError) {
            logger.warn(
              "Could not lookup shipper phone number for location update",
              {
                error: lookupError.message,
                shipperRequestUniqueId: data?.shipperRequestUniqueId,
              },
            );
          }
        }

        // Company fleet map: store the live fix for the truck on this journey.
        await recordCompanyVehicleLocationFromJourney({
          journeyDecisionUniqueId: data?.journeyDecisionUniqueId,
          latitude: data?.latitude,
          longitude: data?.longitude,
          placeName: data?.placeName || data?.description || null,
        });

        let delivered = false;
        if (phoneNumberOfShipper) {
          // Keep the latest fix so it can be replayed when the shipper's
          // socket (re)connects — the shipper's map shows it instantly.
          await saveLastLocation({
            payload: data,
            shipperPhoneNumber: phoneNumberOfShipper,
          });
          const result = await sendSocketIONotificationToShipper({
            eventName: "locationUpdateToShipper",
            phoneNumber: phoneNumberOfShipper,
            message: {
              ...data,
              message: "success",
              messageTypes: messageTypes.update_drivers_location_to_shipper,
            },
          });
          delivered =
            result?.status === "success" &&
            !String(result?.data || "").includes("skipped");
          logger.debug("Location update notification sent to shipper", {
            phoneNumber: phoneNumberOfShipper,
            delivered,
          });
        }

        socket.emit("locationUpdateToShipper", data);
        // Ack lets the driver keep the fix queued for replay when the shipper
        // was offline (delivered: false) or drop it otherwise.
        if (typeof ack === "function") {
          ack({
            status: "success",
            delivered,
            message: delivered
              ? "delivered"
              : "shipper offline — kept for replay",
          });
        }
      } catch (error) {
        logger.error("locationUpdateToShipper error", {
          socketId: socket.id,
          error: error.message,
        });
        if (typeof ack === "function") {
          ack({ status: "error", delivered: false, message: error.message });
        }
      }
    });

    socket.on("locationUpdateToCompany", async (data, ack) => {
      try {
        // Company fleet map: store the live fix for the truck on this journey.
        await recordCompanyVehicleLocationFromJourney({
          journeyDecisionUniqueId: data?.journeyDecisionUniqueId,
          latitude: data?.latitude,
          longitude: data?.longitude,
          placeName: data?.placeName || data?.description || null,
        });

        // Resolve the owning company from the payload or the journey decision.
        let companyUniqueId = data?.companyUniqueId || null;
        if (!companyUniqueId && data?.journeyDecisionUniqueId) {
          try {
            const { db } = require("../Services/CompanyHelper.service");
            const [rows] = await db().query(
              `SELECT cbr.companyUniqueId
                 FROM CompanyBidVehicleAssignment cba
                 JOIN CompanyBidRequest cbr
                   ON cbr.companyBidRequestUniqueId = cba.companyBidRequestUniqueId
                WHERE cba.journeyDecisionUniqueId = ?
                  AND cba.assignmentDeletedAt IS NULL
                ORDER BY cba.assignmentId DESC
                LIMIT 1`,
              [data.journeyDecisionUniqueId],
            );
            companyUniqueId = rows?.[0]?.companyUniqueId || null;
          } catch (lookupError) {
            logger.warn("Could not resolve company for location update", {
              error: lookupError.message,
            });
          }
        }

        let delivered = false;
        if (companyUniqueId) {
          const result = await sendSocketIONotificationToCompany({
            companyUniqueId,
            eventName: "locationUpdateToCompany",
            message: {
              ...data,
              message: "Driver location updated",
              messageTypes: messageTypes.update_drivers_location_to_company,
            },
          });
          delivered =
            Array.isArray(result?.data) && result.data.length > 0;
          logger.debug("Location update notification sent to company", {
            companyUniqueId,
            delivered,
          });
        }

        socket.emit("locationUpdateToCompany", data);
        if (typeof ack === "function") {
          ack({
            status: "success",
            delivered,
            message: delivered
              ? "delivered"
              : "company offline — kept for replay",
          });
        }
      } catch (error) {
        logger.error("locationUpdateToCompany error", {
          socketId: socket.id,
          error: error.message,
        });
        if (typeof ack === "function") {
          ack({ status: "error", delivered: false, message: error.message });
        }
      }
    });

    socket.on("locationUpdateToDriver", async (data) => {
      try {
        await sendSocketIONotificationToDriver({
          eventName: "locationUpdateToDriver",
          phoneNumber: data?.driverPhoneNumber,
          message: {
            ...data,
            message: "success",
            messageTypes: messageTypes.update_shipper_location_to_driver,
          },
        });
        logger.debug("Location update notification sent to driver", {
          phoneNumber: data?.driverPhoneNumber,
        });

        socket.emit("locationUpdateToDriver", data);
      } catch (error) {
        logger.error("locationUpdateToDriver error", {
          socketId: socket.id,
          error: error.message,
        });
      }
    });

    socket.on("disconnect", (reason) => {
      logger.info("Socket disconnected", {
        socketId: socket.id,
        reason,
        userType: socket?.userType,
        identifier: socket?.identifier,
      });

      const userType = socket?.userType,
        identifier = socket?.identifier;
      if (identifier && userType) {
        removeSocket(userType, identifier);
      }
    });
  });

  io.engine.on("connection_error", (err) => {
    // "Session ID unknown" (code 1) and "TRANSPORT_MISMATCH" (code 3) are
    // recoverable operational events — clients retry automatically.
    // Log them at warn level to avoid flooding production error dashboards.
    const isHarmless = err.code === 1 || err.code === 3;
    const logFn = isHarmless ? logger.warn : logger.error;
    logFn("Socket.IO engine connection error", {
      error: err.message,
      code: err.code,
      context: err.context,
    });
  });
}

module.exports = { initSocket };
