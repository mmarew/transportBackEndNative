const {
  getData,
  performJoinSelect,
  
  checkActiveDriverRequest,
} = require("../../CRUD/Read/ReadData");
const { updateData } = require("../../CRUD/Update/Data.update");


const {
  sendSocketIONotificationToAdmin,
  sendSocketIONotificationToShipper,
} = require("../../Utils/Notifications");

const { currentDate } = require("../../Utils/CurrentDate");
const {
  notifyCompanyOnDriverAction,
  maybeInactivateVehicleOnRepeatedPreconfirmRejection,
} = require("../CompanyAssignment/assignmentHelper");

const {
  createCanceledJourney,
} = require("../CanceledJourneys");
const {
  getJourneyDataByContextType,
} = require("../CanceledJourneys/cancelHelper");
const messageTypes = require("../../Utils/MessageTypes");
const {
  journeyStatusMap,
  CANCELED_JOURNEY_CONTEXTS,
  activeJourneyStatuses,
} = require("../../Utils/ListOfSeedData");

const { executeInTransaction } = require("../../Utils/DatabaseTransaction");
const { pool } = require("../../Middleware/Database.config");
const logger = require("../../Utils/logger");
const { sendFCMNotificationToUser } = require("../Firebase.service");
const { fetchJourneyNotificationData } = require("./helpers");
const AppError = require("../../Utils/AppError");

/**
 * Resolve whether an order belongs to a queue organization dispatch batch.
 * The queue org id lives on ShipperRequestBatch (batch-canonical); null means
 * the order is a plain street/distance request and must be re-matched by
 * proximity rather than queue FIFO.
 */
const resolveQueueOrganizationUniqueId = async (shipperRow) => {
  if (!shipperRow?.shipperRequestBatchUniqueId) {
    return null;
  }
  const batchRows = await getData({
    tableName: "ShipperRequestBatch",
    conditions: { batchUniqueId: shipperRow.shipperRequestBatchUniqueId },
    limit: 1,
  });
  return batchRows?.[0]?.queueOrganizationUniqueId || null;
};

/**
 * Cancels a driver request, updating related journey decisions and shipper requests
 * Handles both rejection (before acceptance) and cancellation (after acceptance)
 * @param {Object} data - Cancellation data containing ownerUserUniqueId, user, roleId, cancellationReasonsTypeId, and optional shipperUserUniqueId
 * @returns {Promise<Object>} Response containing cancellation status and related data
 */
const cancelDriverRequest = async (data) => {
  try {
    const user = data?.user;
    const roleId = data?.roleId;
    const userUniqueId = user?.userUniqueId;
    const ownerUserUniqueId = data?.ownerUserUniqueId,
      shipperUserUniqueId = data?.shipperUserUniqueId;
    const rawReasonId = data?.cancellationReasonsTypeId;
    const cancellationReasonsTypeId =
      rawReasonId !== null &&
      rawReasonId !== "undefined" &&
      !Number.isNaN(Number(rawReasonId))
        ? Number(rawReasonId)
        : 1; // default to 1 if missing/invalid to satisfy FK

    // Check if the driver has any active requests
    const getActiveRequest = await checkActiveDriverRequest(ownerUserUniqueId);
    // return { message: "success", data: getActiveRequest };
    if (getActiveRequest.length === 0) {
      return {
        message: "No active driver request to cancel",
        noActiveRequest: true,
        data: null,
      };
    }
    const activeData = getActiveRequest?.[0];
    const driverRequestId = activeData?.driverRequestId;
    const currentJourneyStatusId = activeData?.journeyStatusId;

    /**
     * Determine the appropriate journey status based on when the driver cancels/rejects:
     *
     * rejectedByDriver (15): Used when driver rejects BEFORE accepting the request
     *   - Occurs at status 1 (waiting) or 2 (requested)
     *   - No JourneyDecision record exists yet
     *   - Driver never committed to participate in the bid
     *   - Shipper doesn't need to be notified (no expectation was set)
     *
     * cancelledByDriver (9): Used when driver cancels AFTER accepting the request
     *   - Occurs at status 3+ (acceptedByDriver, acceptedByShipper, journeyStarted, etc.)
     *   - JourneyDecision record exists (driver had accepted and provided bidding price)
     *   - Driver committed but then withdrew their commitment
     *   - Shipper should be notified (expectation was set and then broken)
     */
    // Determine the appropriate journey status based on when the driver cancels/rejects
    let journeyStatusId =
      currentJourneyStatusId >= journeyStatusMap.acceptedByDriver
        ? journeyStatusMap.cancelledByDriver
        : journeyStatusMap.rejectedByDriver;

    // Fetch all necessary data BEFORE transaction (read operations)
    // Check if the request exists in JourneyDecisions
    const journeyDecisions = await getData({
      tableName: "JourneyDecisions",
      conditions: { driverRequestId },
    });

    const shipperRequestId = journeyDecisions?.[0]?.shipperRequestId;
    const journeyDecisionUniqueId =
      journeyDecisions?.[0]?.journeyDecisionUniqueId;
    const journeyDecisionId = journeyDecisions?.[0]?.journeyDecisionId;
    const journeyStatusIdOfJourneyDecision =
      journeyDecisions?.[0]?.journeyStatusId;

    // Fetch journey data (read operation - before transaction)
    let journey = null;
    if (journeyDecisionUniqueId) {
      const journeyData = await getData({
        tableName: "Journey",
        conditions: {
          "Journey.journeyDecisionUniqueId": journeyDecisionUniqueId,
        },
      });
      journey = journeyData?.length > 0 ? journeyData[0] : null;
    }

    // Determine final status
    const finalStatus =
      userUniqueId === ownerUserUniqueId
        ? journeyStatusId // Use the determined status (rejectedByDriver or cancelledByDriver)
        : journeyStatusMap.cancelledByAdmin;

    // Fetch shipper details (read operation - before transaction)
    let shipper = null;
    let shipperRequestUniqueId = null;
    let shouldUpdateShipperToWaiting = false;
    let isCompanyTarget = false;

    if (shipperRequestId) {
      shipper = await performJoinSelect({
        baseTable: "ShipperRequest",
        joins: [
          {
            table: "Users",
            on: "ShipperRequest.userUniqueId = Users.userUniqueId",
          },
        ],
        conditions: { shipperRequestId },
      });

      if (!shipper?.length) {
        // The ShipperRequest row was hard-deleted while the driver's
        // JourneyDecision still points at it. Do NOT 404 here: that leaves the
        // driver permanently unable to cancel or clear their own request, which
        // is a far worse outcome than a cancel with no shipper-side follow-up.
        // The driver-side status update below is what actually releases them,
        // and every shipper-dependent branch (status revert, re-dispatch,
        // notifications) is guarded by shipperRequestUniqueId, so leaving it
        // null skips exactly the work that is impossible anyway.
        logger.warn(
          "cancelDriverRequest: shipper request row is missing, cancelling driver side only",
          { shipperRequestId, driverRequestId, journeyDecisionUniqueId },
        );
        shipper = [];
      } else {
        shipperRequestUniqueId = shipper[0].shipperRequestUniqueId;
        isCompanyTarget =
          shipper[0].requestMode === "company_target" ||
          shipper[0].targetCompanyUniqueId !== null;
      }
    }

    // Individual-job guard: a cancellation reason tagged `requestMode: 'company'`
    // is only valid for company freight batches, never for an individual request.
    if (!isCompanyTarget) {
      const { assertIndividualCancellationReason } = require("../Cancellation.service");
      await assertIndividualCancellationReason(cancellationReasonsTypeId);
    }

    // Wrap all status updates in a single transaction to ensure atomicity
    // All operations must succeed or all must fail to maintain data consistency
    await executeInTransaction(
      async (connection) => {
        // 1. Update DriverRequest status (always required)
        await updateData({
          tableName: "DriverRequest",
          conditions: { driverRequestId },
          updateValues: { journeyStatusId }, // 18 rejectedByDriver (pre-accept) or 12 cancelledByDriver (post-accept)
          connection, // Pass connection for transaction support
        });

        // 2. Check count of journey decisions WITHIN transaction BEFORE updating status
        // This ensures we count accurately even if other transactions are modifying data
        // We check BEFORE updating to know if this was the only active driver
        let journeyDecisionCount = 0;
        if (shipperRequestUniqueId && journeyDecisions?.length > 0) {
          // Count journey decisions for this shipper request using transaction connection
          // This ensures we see a consistent snapshot within the transaction
          // Count ALL journey decisions (including this one) to determine total drivers matched
          // If count === 1, this is the only driver ever matched, so shipper goes back to waiting
          // If count > 1, multiple drivers were matched, so shipper status stays unchanged
          // Count only ACTIVE decisions (statuses 1-5) to determine if any active drivers remain
          const countSql = `
            SELECT COUNT(*) as count 
            FROM JourneyDecisions 
            INNER JOIN ShipperRequest ON JourneyDecisions.shipperRequestId = ShipperRequest.shipperRequestId 
            WHERE ShipperRequest.shipperRequestUniqueId = ?
              AND JourneyDecisions.journeyStatusId IN (${activeJourneyStatuses.join(", ")})
          `;
          const [countResult] = await connection.query(countSql, [
            shipperRequestUniqueId,
          ]);
          journeyDecisionCount = countResult[0]?.count || 0;

          // Determine if shipper status should be updated to waiting
          // Only update if this is the only driver (only 1 JourneyDecision exists for this shipper)
          // If shipper has multiple drivers (count > 1), leave status unchanged
          // This logic: if only 1 driver was ever matched, and we're cancelling it, shipper has no drivers left
          shouldUpdateShipperToWaiting = journeyDecisionCount === 1;
        }

        // 3. Update JourneyDecisions if a decision record exists
        // Note: For rejectedByDriver (early rejection), there may not be a JourneyDecision record
        //       since the driver never accepted the request. This update only runs if one exists.
        if (journeyDecisions?.length > 0 && journeyDecisionUniqueId) {
          /**
           * Set isCancellationByDriverSeenByShipper status:
           *
           * "no need to see it": For rejectedByDriver (15)
           *   - Driver rejected before accepting, so shipper never expected this driver
           *   - No notification needed since no commitment was made
           *   - Prevents unnecessary notifications in shipper's cancellation list
           *
           * "not seen by shipper yet": For cancelledByDriver (9)
           *   - Driver cancelled after accepting, breaking their commitment
           *   - Shipper should be notified via WebSocket (if online) or HTTP GET (if offline)
           *   - This status triggers notification in verifyShipperStatus
           *   - Shipper can mark as seen via PUT /api/shipperRequest/markCancellationAsSeen
           */
          const cancellationSeenStatus =
            journeyStatusId === journeyStatusMap.rejectedByDriver
              ? "no need to see it"
              : "not seen by shipper yet";

          await updateData({
            tableName: "JourneyDecisions",
            conditions: { journeyDecisionUniqueId },
            updateValues: {
              journeyStatusId:
                userUniqueId === ownerUserUniqueId
                  ? journeyStatusId // Use the determined status (rejectedByDriver or cancelledByDriver)
                  : journeyStatusMap.cancelledByAdmin, // 10 for admin cancellation
              isCancellationByDriverSeenByShipper: cancellationSeenStatus,
            },
            connection, // Pass connection for transaction support
          });
        }

        // 4. Free company-freight slots for reassignment.
        // Driver rejection/cancellation must not block another driver from taking
        // the same company slot. Evidence is stored in CanceledJourneys and the
        // assignment row keeps driver-specific history; the slot itself returns to
        // acceptedByShipper so auto-assign/manual assign can pick it up.
        if (
          shipperRequestUniqueId &&
          (finalStatus === journeyStatusMap.cancelledByDriver ||
            finalStatus === journeyStatusMap.rejectedByDriver)
        ) {
          const [companyAssignmentRows] = await connection.query(
            `SELECT cba.assignmentUniqueId
               FROM CompanyBidVehicleAssignment cba
               JOIN DriverRequest drq ON drq.driverRequestUniqueId = cba.driverRequestUniqueId
              WHERE drq.driverRequestId = ?
                AND cba.shipperRequestUniqueId = ?
                AND cba.assignmentDeletedAt IS NULL
              LIMIT 1`,
            [driverRequestId, shipperRequestUniqueId],
          );
          const hasCompanyAssignment = companyAssignmentRows.length > 0;
          if (isCompanyTarget || hasCompanyAssignment) {
            await updateData({
              tableName: "ShipperRequest",
              conditions: { shipperRequestUniqueId },
              updateValues: { journeyStatusId: journeyStatusMap.acceptedByShipper },
              connection,
            });
          }
        }

        // 5. Update Journey table (if the journey had already started) with the
        //    SAME status the request and the decision got — never a fourth value.
        //    Admin cancellations keep their cancelledByAdmin outcome.
        if (journey && journey.journeyId && journeyDecisionUniqueId) {
          await updateData({
            tableName: "Journey",
            conditions: { journeyDecisionUniqueId },
            updateValues: {
              journeyStatusId: finalStatus,
            },
            connection, // Pass connection for transaction support
          });
        }

        // 6. Update CompanyBidVehicleAssignment if this driver was on a company bid.
        // ENUM values: 'rejected_by_driver' (pre-confirm) | 'cancelled_by_driver' (post-confirm)
        const assignmentStatusStr =
          journeyStatusId === journeyStatusMap.rejectedByDriver
            ? "rejected_by_driver"
            : "cancelled_by_driver";
        await connection.query(
          `UPDATE CompanyBidVehicleAssignment
           SET assignmentStatus = ?,
               assignmentUpdatedAt = ?,
               isDriverExitSeenByCompany = 'not seen by company yet',
               driverExitSeenByCompanyAt = NULL,
               driverExitSeenByUserUniqueId = NULL
           WHERE driverRequestUniqueId = (
             SELECT driverRequestUniqueId FROM DriverRequest WHERE driverRequestId = ? LIMIT 1
           )
             AND assignmentStatus NOT IN ('completed', 'cancelled_by_company', 'cancelled_by_shipper', 'cancelled_by_driver', 'rejected_by_driver')`,
          [assignmentStatusStr, currentDate(), driverRequestId],
        );

        // 6b. POST-CONFIRM ONLY: when a driver backs out AFTER accepting, their
        //     truck leaves the assignable pool until a dispatcher re-frees it
        //     (`PATCH /api/company/fleet/:vehicleUniqueId`).
        //     Pre-confirm refusal (`rejected_by_driver`) keeps vehicle active on 1st
        //     rejection, but if driver rejects 2+ times in the same batch, inactivate.
        if (assignmentStatusStr === "cancelled_by_driver") {
          await connection.query(
            `UPDATE CompanyVehicle cv
               JOIN CompanyBidVehicleAssignment cba
                 ON cba.vehicleUniqueId = cv.vehicleUniqueId
              SET cv.fleetAvailabilityStatus = 'inactive'
             WHERE cba.driverRequestUniqueId = (
                     SELECT driverRequestUniqueId FROM DriverRequest WHERE driverRequestId = ? LIMIT 1
                   )
               AND cba.assignmentStatus = 'cancelled_by_driver'
               AND cba.assignmentDeletedAt IS NULL
               AND cv.companyVehicleDeletedAt IS NULL`,
            [driverRequestId],
          );
        } else if (assignmentStatusStr === "rejected_by_driver") {
          const [[druq]] = await connection.query(
            `SELECT driverRequestUniqueId FROM DriverRequest WHERE driverRequestId = ? LIMIT 1`,
            [driverRequestId],
          );
          const driverRequestUniqueId = druq?.driverRequestUniqueId;
          if (driverRequestUniqueId) {
            await maybeInactivateVehicleOnRepeatedPreconfirmRejection({
              executor: connection,
              driverRequestUniqueId,
            });
          }
        }
      },
      {
        timeout: 20000, // 20 second timeout for cancellation operations
        logging: true, // Log transaction operations
      },
    );

    // ACTIVE TRANSFER AFTER THE TRANSACTION COMMITS — a driver-initiated
    // cancel/reject that leaves the shipper's order driverless is proactively
    // re-dispatched instead of being left to the next polling cycle:
    //   - QUEUE orders advance FIFO to the NEXT driver in line (rejectOffer for a
    //     pre-accept reject, releaseQueueEntryAfterDriverCancel for a post-accept
    //     cancel). Nothing to do for non-queue orders in this branch.
    //   - NON-QUEUE (street/distance) orders are re-matched to the NEAREST
    //     available driver; if none is available, the admin and the shipper are
    //     notified so the order doesn't silently go stale.
    if (
      shipperRequestUniqueId &&
      userUniqueId === ownerUserUniqueId &&
      (journeyStatusId === journeyStatusMap.rejectedByDriver ||
        journeyStatusId === journeyStatusMap.cancelledByDriver)
    ) {
      try {
        const queueOrganizationUniqueId = await resolveQueueOrganizationUniqueId(
          shipper[0],
        );

        if (queueOrganizationUniqueId) {
          // Queue-dispatch order: advance the ORDER to the next driver in line.
          const {
            rejectOffer,
            releaseQueueEntryAfterDriverCancel,
          } = require("../DriverQueue.service");
          if (journeyStatusId === journeyStatusMap.rejectedByDriver) {
            await rejectOffer({
              shipperRequestUniqueId,
              user,
              driverUserUniqueId: ownerUserUniqueId,
            });
          } else {
            // Post-accept cancel: close the agreed entry (forfeits the queued
            // slot), count the refusal penalty, and advance the ORDER to the
            // next driver. When no next driver exists, this function notifies
            // the queue org admins and the shipper itself
            // (messageTypes.online_driver_not_found).
            await releaseQueueEntryAfterDriverCancel({
              shipperRequestUniqueId,
              user,
            });
          }
        } else if (shouldUpdateShipperToWaiting && !isCompanyTarget) {
          // Non-queue (street/distance) order: re-match to the NEAREST driver.
          const { handleWaitingRequest } = require(
            "../ShipperRequest/statusVerification.service",
          );
          const notifiedDrivers = new Set();
          const localDriversData = [];
          const localDrivers = [];
          const localDecisions = [];
          const found = await handleWaitingRequest({
            shipperRequest: shipper[0],
            shipperRequestId: shipper[0].shipperRequestId,
            totalRecords: null,
            pageSize: null,
            page: null,
            driversData: localDriversData,
            drivers: localDrivers,
            decisions: localDecisions,
            notifiedDrivers,
            userUniqueId: shipper[0].userUniqueId,
          });

          if (!found) {
            // No driver available near the shipper right now — notify the admin
            // and the shipper so the order doesn't silently go stale.
            try {
              await sendSocketIONotificationToAdmin({
                message: {
                  message: messageTypes.online_driver_not_found.message,
                  messageType: messageTypes.online_driver_not_found,
                  data: { shipperRequestUniqueId },
                },
              });
            } catch (error) {
              logger.error("Error notifying admin — no driver available", {
                error: error.message,
                shipperRequestUniqueId,
              });
            }
            try {
              await sendSocketIONotificationToShipper({
                message: {
                  message: messageTypes.online_driver_not_found.message,
                  messageType: messageTypes.online_driver_not_found,
                  data: { shipperRequestUniqueId },
                },
                phoneNumber: shipper[0].phoneNumber,
              });
              if (shipper[0].userUniqueId) {
                sendFCMNotificationToUser({
                  userUniqueId: shipper[0].userUniqueId,
                  roleId: 1,
                  notification: {
                    title: messageTypes.online_driver_not_found.message,
                    body: "No driver is available for your request. Please try again later.",
                  },
                });
              }
            } catch (error) {
              logger.error("Error notifying shipper — no driver available", {
                error: error.message,
                shipperRequestUniqueId,
              });
            }
          }
        }
      } catch (error) {
        logger.error(
          "Error actively re-dispatching order after driver cancel/reject",
          {
            error: error.message,
            shipperRequestUniqueId,
          },
        );
      }
    }

    // 🔔 Notify company + dispatcher whenever a company assignment was affected by
    // this cancel/reject — including rejected_by_driver (pre-accept) where no
    // shipper notification is sent. Drives the company admin page refresh via
    // socket so the Rejected tab updates without a manual refresh.
    try {
      const driverRequestUniqueId = activeData?.driverRequestUniqueId;
      if (driverRequestUniqueId) {
        const [companyAssignmentRows] = await pool.query(
          `SELECT shipperRequestUniqueId
           FROM CompanyBidVehicleAssignment
           WHERE driverRequestUniqueId = ? AND assignmentDeletedAt IS NULL
           LIMIT 1`,
          [driverRequestUniqueId],
        );
        const companyAssignment = companyAssignmentRows?.[0];
        if (companyAssignment?.shipperRequestUniqueId) {
          const cancelAction =
            finalStatus === journeyStatusMap.rejectedByDriver
              ? "rejected_by_driver"
              : "cancelled_by_driver";
          notifyCompanyOnDriverAction({
            shipperRequestUniqueId: companyAssignment.shipperRequestUniqueId,
            driverName: activeData?.fullName || "",
            action: cancelAction,
          });
        }
      }
    } catch (companyNotifyErr) {
      logger.error("Failed to notify company on driver cancel/reject", {
        error: companyNotifyErr?.message,
      });
    }

    // After successful transaction commit, handle notifications and audit logging
    // Initialize notificationData at function scope to ensure it's always available
    let notificationData = null;

    // Only send notification for cancelledByDriver (9) or cancelledByAdmin (10), NOT for rejectedByDriver (15)
    // rejectedByDriver doesn't need notification since driver never committed
    if (
      shipperRequestId &&
      (finalStatus === journeyStatusMap.cancelledByDriver ||
        finalStatus === journeyStatusMap.cancelledByAdmin)
    ) {
      // Use helper function to fetch all notification data
      // Pass journeyDecisions array to avoid re-fetching (already fetched above at line 1545)
      notificationData = await fetchJourneyNotificationData(
        journeyDecisionUniqueId,
        null, // No driverRequest data available
        null, // No vehicle data available
        journeyDecisions, // Pass already-fetched journey decision array to avoid re-fetching
      );

      // Check if helper returned valid data
      if (
        notificationData?.shipperRequest &&
        notificationData?.journeyDecision &&
        notificationData?.driverInfo
      ) {
        // Determine message type based on status
        const cancellationMessageType =
          finalStatus === journeyStatusMap.cancelledByAdmin
            ? messageTypes.admin_cancelled_request
            : messageTypes.driver_cancelled_request;

        const shipperRequest = notificationData.shipperRequest;

        // Send WebSocket notification with formattedData structure (after successful transaction)
        if (shipperRequest?.phoneNumber) {
          // Import here to avoid circular dependency
          const {
            sendShipperNotification,
          } = require("../ShipperRequest/statusVerification.service");

          await sendShipperNotification({
            shipperRequest,
            journeyDecision: notificationData.journeyDecision,
            driverInfo: notificationData.driverInfo,
            journeyData: notificationData.journeyData || journey || {},
            messageType: cancellationMessageType,
            status: finalStatus,
            data:
              finalStatus === journeyStatusMap.cancelledByAdmin
                ? "Admin cancelled your request."
                : "Driver cancelled your request.",
          });

          // Send FCM notification (after successful transaction)
          if (shipperRequest.userUniqueId) {
            sendFCMNotificationToUser({
              userUniqueId: shipperRequest.userUniqueId,
              roleId: 1,
              notification: {
                title: cancellationMessageType.message,
                body: cancellationMessageType.details,
              },
            });
          }
        }

        // Company notification is handled below (unified) so it also fires
        // for rejected_by_driver cases where no shipper notification is sent.
      }
    }

    // Register cancellation in createCanceledJourney table if journeyDecisionUniqueId exists
    // This is audit/analytics data - executed after successful transaction commit
    // Note: journey data was already fetched above, reuse it here
    if (journeyDecisionUniqueId) {
      // Reuse the journey data fetched earlier (consolidated fetching)
      const journeyId = journey?.journeyId;
      const hasJourney = !!journey;
      const journeyStarted =
        journeyStatusIdOfJourneyDecision === journeyStatusMap.journeyStarted;

      // Determine context type and ID based on journey state
      let contextType, contextId;

      if (journeyStarted && journeyId) {
        // Journey has started - register with Journey context
        contextType = CANCELED_JOURNEY_CONTEXTS.JOURNEY;
        contextId = journeyId;
      } else if (
        journeyStatusIdOfJourneyDecision > journeyStatusMap.waiting &&
        journeyStatusIdOfJourneyDecision < journeyStatusMap.journeyStarted
      ) {
        // Journey decision exists but journey hasn't started - register with JourneyDecisions context
        contextType = CANCELED_JOURNEY_CONTEXTS.JOURNEY_DECISIONS;
        contextId = journeyDecisionId;
      } else if (!hasJourney) {
        // No journey exists yet - register with JourneyDecisions context
        contextType = CANCELED_JOURNEY_CONTEXTS.JOURNEY_DECISIONS;
        contextId = journeyDecisionId;
      } else {
        // Waiting status - don't register cancellation
        contextType = null;
        contextId = null;
      }

      // Register cancellation if context is determined (after successful transaction)
      if (contextType && contextId) {
        const canceledJourneyResult = await createCanceledJourney({
          contextId,
          contextType,
          canceledBy: userUniqueId,
          cancellationReasonsTypeId,
          roleId,
          driverUserUniqueId: ownerUserUniqueId,
          shipperUserUniqueId,
        });

        // Send admin notification only when no journey exists (first cancellation registration)
        // This happens after successful transaction commit
        if (!hasJourney) {
          const cancellationDetails =
            canceledJourneyResult?.data?.cancellationDetails;
          const journeyData = await getJourneyDataByContextType({
            contextType,
            contextId,
          });

          sendSocketIONotificationToAdmin({
            message: {
              message: "Journey cancelled",
              messageType: "cancelledJourney",
              data: [
                {
                  cancellationDetails,
                  journeyDetails: journeyData,
                },
              ],
            },
          });
        }
      }
    }

    // Build response structure - use notificationData if available, otherwise return simple response
    if (
      notificationData?.shipperRequest &&
      notificationData?.journeyDecision &&
      notificationData?.driverInfo
    ) {
      // Return structured response matching other functions
      const uniqueIds = {
        driverRequestUniqueId:
          notificationData.driverInfo?.driver?.driverRequestUniqueId,
        shipperRequestUniqueId:
          notificationData.shipperRequest?.shipperRequestUniqueId,
        journeyDecisionUniqueId:
          notificationData.journeyDecision?.journeyDecisionUniqueId,
        journeyUniqueId: notificationData.journeyData?.journeyUniqueId || null,
      };

      return {
        message: "Driver request cancelled",
        status: finalStatus,
        uniqueIds,
        driver: {
          driver: notificationData.driverInfo?.driver || null,
          vehicle: notificationData.driverInfo?.vehicleOfDriver || null,
        },
        shipper: notificationData.shipperRequest || null,
        journey: notificationData.journeyData || null,
        decision: notificationData.journeyDecision || null,
      };
    }

    // Return simple response for rejectedByDriver or when notificationData is not available
    return {
      status: finalStatus || null,
      message: "You have successfully cancelled your request.",
      data: null,
    };
  } catch (error) {
    logger.error("Unable to cancel driver request", {
      error: error.message,
      stack: error.stack,
    });
    throw new AppError(
      error.message || "Unable to cancel driver request",
      error.statusCode || AppError.INTERNAL_SERVER_ERROR,
    );
  }
};

module.exports = { cancelDriverRequest };
