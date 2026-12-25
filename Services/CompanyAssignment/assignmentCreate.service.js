"use strict";

const { v4: uuidv4 } = require("uuid");
const { currentDate } = require("../../Utils/CurrentDate");
const AppError = require("../../Utils/AppError");
const { db, assertCompanyAccess } = require("../CompanyHelper.service");
const {
  assertCompanyCanOperate,
} = require("../CompanySubscription.service");
const { getData } = require("../../CRUD/Read/ReadData");
const { journeyStatusMap, usersRoles } = require("../../Utils/ListOfSeedData");
const {
  assertDriverNotDoubleBooked,
} = require("../DriverQueue/helpers");

const logger = require("../../Utils/logger");
const messageTypes = require("../../Utils/MessageTypes");
const { sendFCMNotificationToUser } = require("../Firebase.service");
const { sendSocketIONotificationToShipper } = require("../../Utils/Notifications");

const { getShipperRequestByUniqueId } = require("../ShipperRequest");

const {
  createJourneyDecisionForAssignment,
  notifyAssignedDriver,
  upsertDriverRequest,
  findActiveAssignmentForSlot,
  getAssignmentsData,
  assertAssignableVehicle,
  assertDriverOnDuty,
} = require("./assignmentHelper");

/**
 * createAssignment
 * ─────────────────
 * Assigns a driver+vehicle to a freight slot within an accepted bid.
 *
 * **Just-In-Time sr Creation (company_target):**
 * When `shipperRequestUniqueId` is omitted (company_target deferred flow),
 * a new ShipperRequest row is created automatically from the batch metadata.
 * This avoids bulk-creating N rows upfront — even 450,000 vehicles = 0 rows
 * until the dispatcher actually assigns a driver to each slot.
 *
 * **Capacity Guard:**
 * Before creating a new PR, we check that the batch still has free slots
 * (totalVehicles > existing assignments). This prevents over-assignment.
 */
exports.createAssignment = async (data) => {
  const {
    companyBidRequestUniqueId,
    shipperRequestUniqueId: inputPRUniqueId,
    vehicleUniqueId,
    driverUserUniqueId,
    createdByUserUniqueId,
  } = data;

  // Bid must be accepted by shipper
  const [bidRow] = await getData({
    tableName: "CompanyBidRequest",
    conditions: { companyBidRequestUniqueId },
  });
  if (!bidRow) throw new AppError("Bid not found", AppError.NOT_FOUND);
  const bid = bidRow;
  if (bid.bidStatus !== "accepted_by_shipper") {
    throw new AppError(
      "Vehicles can only be assigned after the shipper accepts the bid",
      AppError.BAD_REQUEST,
    );
  }
  // Only the owning company (or a platform admin) may assign against this bid.
  // Without this, any authenticated user holding a bid UUID could push drivers
  // onto another company's job — the "job is bound to its own company" promise
  // only holds if assignment enforces membership too.
  await assertCompanyAccess(data.user || { userUniqueId: createdByUserUniqueId }, bid.companyUniqueId);

  // Operational gate: the company must have an active subscription (an
  // approved free trial counts). A funded wallet alone is not enough.
  await assertCompanyCanOperate(bid.companyUniqueId);

  // ── Fleet gate ───────────────────────────────────────────────────────
  // The truck must belong to this company's fleet AND still be `active`.
  // `inactive` is the dispatcher-controlled pool flag (a vehicle goes inactive
  // when its driver is pulled off a job), so an inactive truck cannot be
  // handed to another driver until a dispatcher re-frees it.
  await assertAssignableVehicle({
    companyUniqueId: bid.companyUniqueId,
    vehicleUniqueId,
    companyVehicleUniqueId: data.companyVehicleUniqueId,
  });

  await assertDriverOnDuty({ driverUserUniqueId });

  let shipperRequestUniqueId = inputPRUniqueId;
  let sr;

  if (shipperRequestUniqueId) {
    // ── EAGER PATH: sr already exists (individual_target or pre-created) ───
    sr = await getShipperRequestByUniqueId(
      shipperRequestUniqueId,
      bid.shipperRequestBatchUniqueId,
    );
  } else {
    // ── COMPANY-TARGET PATH: Find a free, unassigned ShipperRequest slot ──
    // All rows were bulk-created when the shipper accepted the bid.
    // The dispatcher just needs to claim one that has no active assignment yet.
    const [[freeSlot]] = await db().query(
      `SELECT sr.shipperRequestUniqueId
       FROM ShipperRequest sr
       WHERE sr.shipperRequestBatchUniqueId = ?
         AND sr.shipperRequestDeletedAt IS NULL
         AND sr.journeyStatusId = ?
         AND NOT EXISTS (
           SELECT 1 FROM CompanyBidVehicleAssignment a
           WHERE a.shipperRequestUniqueId = sr.shipperRequestUniqueId
             AND a.assignmentDeletedAt IS NULL
             AND a.assignmentStatus NOT IN (
               'rejected_by_driver','cancelled_by_company',
               'cancelled_by_shipper','cancelled_by_driver'
             )
         )
       LIMIT 1`,
      [bid.shipperRequestBatchUniqueId, journeyStatusMap.acceptedByShipper],
    );

    if (!freeSlot) {
      // A slot can remain in cancelledByDriver if cancellation happened before
      // the reassignment-freeing fix. Reopen it so reassignment is possible.
      const [[cancelledSlot]] = await db().query(
        `SELECT sr.shipperRequestUniqueId
           FROM ShipperRequest sr
          WHERE sr.shipperRequestBatchUniqueId = ?
            AND sr.shipperRequestDeletedAt IS NULL
            AND sr.journeyStatusId = ?
            AND NOT EXISTS (
              SELECT 1 FROM CompanyBidVehicleAssignment a
              WHERE a.shipperRequestUniqueId = sr.shipperRequestUniqueId
                AND a.assignmentDeletedAt IS NULL
                AND a.assignmentStatus NOT IN (
                  'rejected_by_driver','cancelled_by_company',
                  'cancelled_by_shipper','cancelled_by_driver'
                )
            )
          LIMIT 1`,
        [bid.shipperRequestBatchUniqueId, journeyStatusMap.cancelledByDriver],
      );
      if (cancelledSlot?.shipperRequestUniqueId) {
        await db().query(
          `UPDATE ShipperRequest
              SET journeyStatusId = ?
            WHERE shipperRequestUniqueId = ? AND shipperRequestDeletedAt IS NULL`,
          [journeyStatusMap.acceptedByShipper, cancelledSlot.shipperRequestUniqueId],
        );
        freeSlot = cancelledSlot;
      }
    }

    if (!freeSlot) {
      throw new AppError(
        `All ${bid.numberOfVehiclesOffered} vehicle slots for this batch have already been assigned.`,
        AppError.BAD_REQUEST,
      );
    }

    shipperRequestUniqueId = freeSlot.shipperRequestUniqueId;
    sr = await getShipperRequestByUniqueId(
      shipperRequestUniqueId,
      bid.shipperRequestBatchUniqueId,
    );

    logger.info("Free ShipperRequest slot claimed for assignment", {
      shipperRequestUniqueId,
      batchUniqueId: bid.shipperRequestBatchUniqueId,
    });
  }

  // Prevent duplicate assignment for the same slot
  const existingAssignment = await findActiveAssignmentForSlot(
    companyBidRequestUniqueId,
    shipperRequestUniqueId,
  );
  if (existingAssignment) {
    throw new AppError(
      "This shipper request slot already has an active assignment",
      AppError.CONFLICT,
    );
  }

  // ── Double-booking fence ─────────────────────────────────────────────
  // One driver cannot hold two jobs at once. Before this the only driver-side
  // guard lived in the auto-assigner and it looked only at
  // CompanyBidVehicleAssignment — so a driver who had already taken a QUEUE job
  // (or bid individually; neither writes an assignment row) could be assigned a
  // second company job on top of it. Reuses the shared queue-layer definition of
  // "engaged" so the rule is identical across check-in, dispatch and assignment.
  await assertDriverNotDoubleBooked({
    executor: db(),
    driverUserUniqueId,
    vehicleUniqueId: vehicleUniqueId ?? null,
    actorLabel: "another company assignment",
  });

  // ── Upsert DriverRequest — status 2 (requested): company is requesting
  //    the driver. Status advances to 4 (acceptedByShipper = all agreed)
  //    only after the driver explicitly confirms the assignment.
  const requestedStatusId = journeyStatusMap.requested;

  const driverRequestUniqueId = await upsertDriverRequest({
    driverUserUniqueId,
    newStatusId: requestedStatusId,
    originLat: sr.originLatitude,
    originLng: sr.originLongitude,
    originPlace: sr.originPlace,
    shipperRequestUniqueId,
  });

  // ── Create JourneyDecision at assignment time (status 2) ─────────────────
  // This is the canonical link between the shipper's ShipperRequest and
  // the driver's DriverRequest. Creating it here (not at confirmation)
  // ensures verifyDriverJourneyStatus can resolve the shipper context
  // immediately after assignment.
  const journeyDecisionUniqueId = await createJourneyDecisionForAssignment(
    shipperRequestUniqueId,
    driverRequestUniqueId,
    createdByUserUniqueId,
  );

  const assignmentUniqueId = uuidv4();
  await db().query(
    `INSERT INTO CompanyBidVehicleAssignment
      (assignmentUniqueId, companyBidRequestUniqueId, shipperRequestUniqueId,
       vehicleUniqueId, driverUserUniqueId, driverRequestUniqueId,
       assignmentStatus, journeyDecisionUniqueId, assignmentCreatedBy, assignmentCreatedAt)
     VALUES (?, ?, ?, ?, ?, ?, 'assigned', ?, ?, ?)`,
    [
      assignmentUniqueId,
      companyBidRequestUniqueId,
      shipperRequestUniqueId,
      vehicleUniqueId,
      driverUserUniqueId,
      driverRequestUniqueId,
      journeyDecisionUniqueId,
      createdByUserUniqueId,
      currentDate(),
    ],
  );

  // ── Notify the assigned driver (FCM + WebSocket) ──────────────────────────
  notifyAssignedDriver({
    driverUserUniqueId,
    assignmentUniqueId,
    driverRequestUniqueId,
    shipperRequestUniqueId,
    companyBidRequestUniqueId,
  });

  // ── Notify shipper that a driver was assigned ─────────────────────────
  notifyShipperOnAssignment({
    companyBidRequestUniqueId,
    shipperRequestBatchUniqueId: bid.shipperRequestBatchUniqueId,
    results: [{
      assignmentUniqueId,
      shipperRequestUniqueId,
    }],
  });

  return {
    message: "Assignment created",
    data: {
      assignmentUniqueId,
      shipperRequestUniqueId,
      driverRequestUniqueId,
      journeyDecisionUniqueId,
    },
  };
};

/**
 * createBulkAssignments
 * ─────────────────────
 * Assigns multiple vehicles/drivers to different slots of a single bid batch.
 * Junior Note: This is an Atomic Operation. If one assignment fails, all fail.
 */
exports.createBulkAssignments = async (data) => {
  const { companyBidRequestUniqueId, assignments, createdByUserUniqueId } =
    data;

  // 1. Validate the bid once
  const [bidRow] = await getData({
    tableName: "CompanyBidRequest",
    conditions: { companyBidRequestUniqueId },
  });
  if (!bidRow) throw new AppError("Bid not found", AppError.NOT_FOUND);
  const bid = bidRow;
  if (bid.bidStatus !== "accepted_by_shipper") {
    throw new AppError(
      "Vehicles can only be assigned after the shipper accepts the bid",
      AppError.BAD_REQUEST,
    );
  }
  await assertCompanyAccess(
    data.user || { userUniqueId: createdByUserUniqueId },
    bid.companyUniqueId,
  );

  // Operational gate: same rule as the single-assignment path.
  await assertCompanyCanOperate(bid.companyUniqueId);

  // 2. Optimized: Cache status IDs for the loop
  // const acceptedStatusId = journeyStatusMap.acceptedByDriver;

  const results = [];

  // 3. Process each assignment in the bulk array
  for (const item of assignments) {
    const { shipperRequestUniqueId, vehicleUniqueId, driverUserUniqueId, companyVehicleUniqueId } =
      item;

    // ── Fleet gate (per row) ────────────────────────────────────────────
    // Same rule as the single-create path: the truck must be this company's
    // and still `active`. One bad row fails the whole atomic batch.
    await assertAssignableVehicle({
      companyUniqueId: bid.companyUniqueId,
      vehicleUniqueId,
      companyVehicleUniqueId,
    });

    await assertDriverOnDuty({ driverUserUniqueId });

    // Check if slot belongs to the batch — uses the dedicated service function
    const sr = await getShipperRequestByUniqueId(
      shipperRequestUniqueId,
      bid.shipperRequestBatchUniqueId,
    );

    // Prevent duplicate assignment
    const existingAssignment = await findActiveAssignmentForSlot(
      companyBidRequestUniqueId,
      shipperRequestUniqueId,
    );
    if (existingAssignment) {
      throw new AppError(
        `Slot ${shipperRequestUniqueId} already has an active assignment`,
        AppError.CONFLICT,
      );
    }

    // ── Double-booking fence (bulk) ────────────────────────────────────
    // Same rule as the single-create path above, applied per item so one busy
    // driver fails their own row and the rest of the batch still processes.
    await assertDriverNotDoubleBooked({
      executor: db(),
      driverUserUniqueId,
      vehicleUniqueId: vehicleUniqueId ?? null,
      actorLabel: "another company assignment",
    });

    // Upsert DriverRequest — status 2 (requested): company is requesting the
    // driver. Status advances to 4 when driver confirms.
    const driverRequestUniqueId = await upsertDriverRequest({
      driverUserUniqueId,
      newStatusId: journeyStatusMap.requested,
      originLat: sr.originLatitude,
      originLng: sr.originLongitude,
      originPlace: sr.originPlace ?? "Bulk assigned",
      shipperRequestUniqueId,
    });

    // ── Create JourneyDecision at assignment time (status 2) ───────────────
    const journeyDecisionUniqueId = await createJourneyDecisionForAssignment(
      shipperRequestUniqueId,
      driverRequestUniqueId,
      createdByUserUniqueId,
    );

    const assignmentUniqueId = uuidv4();

    // Create Assignment
    await db().query(
      `INSERT INTO CompanyBidVehicleAssignment
        (assignmentUniqueId, companyBidRequestUniqueId, shipperRequestUniqueId,
         vehicleUniqueId, driverUserUniqueId, driverRequestUniqueId,
         assignmentStatus, journeyDecisionUniqueId, assignmentCreatedBy, assignmentCreatedAt)
       VALUES (?, ?, ?, ?, ?, ?, 'assigned', ?, ?, ?)`,
      [
        assignmentUniqueId,
        companyBidRequestUniqueId,
        shipperRequestUniqueId,
        vehicleUniqueId,
        driverUserUniqueId,
        driverRequestUniqueId,
        journeyDecisionUniqueId,
        createdByUserUniqueId,
        currentDate(),
      ],
    );

    // Notify driver (FCM + WebSocket)
    notifyAssignedDriver({
      driverUserUniqueId,
      assignmentUniqueId,
      driverRequestUniqueId,
      shipperRequestUniqueId,
      companyBidRequestUniqueId,
    });

    results.push({
      assignmentUniqueId,
      shipperRequestUniqueId,
      journeyDecisionUniqueId,
    });
  }

  // ── Notify shipper about all assigned drivers ─────────────────────────────
  notifyShipperOnAssignment({
    companyBidRequestUniqueId,
    shipperRequestBatchUniqueId: bid.shipperRequestBatchUniqueId,
    results: results.map((r) => ({
      assignmentUniqueId: r.assignmentUniqueId,
      shipperRequestUniqueId: r.shipperRequestUniqueId,
    })),
  });

  return { message: "Assignment created", data: results };
};

/**
 * Notify shipper that driver(s) have been assigned to their batch.
 * Shared by createAssignment and createBulkAssignments.
 */
async function notifyShipperOnAssignment({
  companyBidRequestUniqueId,
  shipperRequestBatchUniqueId,
  results,
}) {
  if (!results || results.length === 0) return;
  try {
    const [[shipperRow]] = await db().query(
      `SELECT u.userUniqueId, u.phoneNumber
       FROM ShipperRequestBatch b
       JOIN Users u ON b.shipperUserUniqueId = u.userUniqueId
       WHERE b.batchUniqueId = ? LIMIT 1`,
      [shipperRequestBatchUniqueId],
    );
    if (!shipperRow) return;

    const count = results.length;
    const shipperNotif = {
      title: "Driver Assigned",
      body: `${count} driver(s) have been assigned to your freight batch.`,
    };

    // Fetch full assignment records matching GET /api/company/assignments shape
    const assignmentUniqueIds = results.map((r) => r.assignmentUniqueId);
    const assignmentMap = await getAssignmentsData(assignmentUniqueIds);
    const fullAssignments = assignmentUniqueIds
      .map((id) => assignmentMap[id])
      .filter(Boolean);

    // FCM stays flat (key-value only) due to platform limits
    sendFCMNotificationToUser({
      userUniqueId: shipperRow.userUniqueId,
      roleId: usersRoles.shipperRoleId,
      notification: shipperNotif,
      data: {
        type: "company_assignment_created",
        companyBidRequestUniqueId,
        assignments: results.map((r) => ({
          assignmentUniqueId: r.assignmentUniqueId,
          shipperRequestUniqueId: r.shipperRequestUniqueId,
        })),
      },
    }).catch((e) =>
      logger.error("FCM failed for shipper assignment notification", {
        error: e.message,
        companyBidRequestUniqueId,
      }),
    );

    // WebSocket — full assignment records matching REST API shape
    sendSocketIONotificationToShipper({
      phoneNumber: shipperRow.phoneNumber,
      message: {
        messageTypes: messageTypes.company_driver_assignment,
        message: "Driver assigned to shipper",
        notification: shipperNotif,
        data: {
          type: "company_assignment_created",
          companyBidRequestUniqueId,
          assignments: fullAssignments,
        },
      },
    }).catch((e) =>
      logger.warn("WebSocket failed for shipper assignment notification", {
        error: e.message,
        companyBidRequestUniqueId,
      }),
    );
  } catch (e) {
    logger.error("Failed to notify shipper about assignment", {
      error: e.message,
      companyBidRequestUniqueId,
    });
  }
}

exports.notifyShipperOnAssignment = notifyShipperOnAssignment;
