"use strict";

/**
 * E2E — Company-target cancellation business rules (TQ-42)
 *
 * R1. Driver cancels a company-target job → the slot survives (stays at
 *     acceptedByShipper=4) so the company can reassign another driver.
 * R2. Company cancels its bid → the request returns to waiting: BOTH the
 *     batch header and the slots go back to status 1 so other companies can
 *     bid again. (Regression: previously only the slots reverted and the
 *     batch header stayed at 4 — a phantom "ongoing" batch.)
 * R3. Only the shipper cancelling the batch may kill it → slots go terminal.
 *
 * Runs inside the full suite AFTER runCompanyFlow, so the core users and the
 * companyAdmin's company already exist.
 */
const axios = require("axios");
const { backendURL, usersData, usersRoles, cancellationReasonsType } = require("../constants");
const { authConfig, getUserUniqueIdByPhone } = require("../Utils");
const { report } = require("../Reporter");
const { expectSuccess, expectGuardRejection } = require("../Expect");
const { pool } = require("../../Middleware/Database.config.js");
const {
  COMPANY_ASSIGNMENT_ENDPOINTS,
} = require("../../Routes/EndPoints/companyAssignment.endpoints");
const {
  DRIVER_REQUEST_ENDPOINTS,
} = require("../../Routes/EndPoints/driverRequest.endpoints");
const { isActiveAssignment } = require("../../Services/CompanyAssignment/assignmentHelper/recall.service");
const { testUpdateAssignmentStatus } = require("./DriversAssignment");

const TERMINAL_IDS = new Set([10, 11, 12, 13, 15]);

const getSlotRows = (batchUniqueId) =>
  pool.query(
    `SELECT journeyStatusId, COUNT(*) AS cnt
     FROM ShipperRequest
     WHERE shipperRequestBatchUniqueId = ? AND shipperRequestDeletedAt IS NULL
     GROUP BY journeyStatusId`,
    [batchUniqueId],
  ).then(([rows]) => rows);

const getBatchRow = (batchUniqueId) =>
  pool.query(
    `SELECT journeyStatusId FROM ShipperRequestBatch WHERE batchUniqueId = ?`,
    [batchUniqueId],
  ).then(([rows]) => rows);

const createCompanyBatch = async (companyUniqueId, numberOfVehicles = 2) => {
  const { shipper } = usersData;
  const vtRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
    backendURL + "/api/admin/vehicleTypes",
    authConfig(shipper.token),
  ),
    });
  const vehicleTypeUniqueId = vtRes.data.data[0].vehicleTypeUniqueId;
  const batchUniqueId = require("uuid").v4();
  await axios.post(
    backendURL + "/api/shipperRequest/createRequest",
    {
      shipperRequestBatchUniqueId: batchUniqueId,
      numberOfVehicles,
      shippingDate: "2026-09-01T10:00:00.000Z",
      deliveryDate: "2026-09-05T10:00:00.000Z",
      shippingCost: 500000,
      shippableItemQtyInQuintal: 100,
      shippableItemName: "Cancel Rule Test Cargo",
      // OPEN company bidding: requestMode alone makes it a company batch (rows
      // are minted when the shipper accepts a bid). Setting
      // targetCompanyUniqueId would instead direct-dispatch to that company and
      // mint an already-accepted bid at creation, which closes bidding — these
      // rules need to submit/withdraw offers, so they must start open.
      requestMode: "company_target",
      originLocation: { latitude: 9.03, longitude: 38.74, description: "Addis Ababa" },
      destination: { latitude: 11.13, longitude: 39.63, description: "Dessie" },
      vehicle: { vehicleTypeUniqueId },
    },
    authConfig(shipper.token),
  );
  return batchUniqueId;
};

const submitBid = async (companyUniqueId, batchUniqueId) => {
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
    backendURL + "/api/company/bids",
    {
      shipperRequestBatchUniqueId: batchUniqueId,
      companyUniqueId,
      proposedCostPerVehicle: "90000",
    },
    authConfig(usersData.companyAdmin.token),
  ),
    });
  return res.data?.data?.companyBidRequestUniqueId;
};

const setBidStatus = async (bidUniqueId, bidStatus, token) => {
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.patch(
    backendURL + "/api/company/bids/" + bidUniqueId + "/status",
    { bidStatus },
    authConfig(token),
  ),
    });
  return res.data?.message !== "error";
};

const runCancelRulesTests = async () => {
  const { shipper, companyAdmin } = usersData;
  if (!shipper?.token || !companyAdmin?.token) {
    report.skip(
      "cancelRules",
      "shipper/companyAdmin tokens missing — run full suite",
    );
    return;
  }
  const companyUniqueId = companyAdmin.companies?.[0]?.companyUniqueId;
  if (!companyUniqueId) {
    report.skip("cancelRules", "no company created for companyAdmin");
    return;
  }

  try {
    // ── A) Company cancels an ACCEPTED bid → batch + slots return to waiting ──
    const batchA = await createCompanyBatch(companyUniqueId);
    report.pass("cancelRules: batchCreated");

    const bidA = await submitBid(companyUniqueId, batchA);
    if (!bidA) throw new Error("bid submission failed");
    report.pass("cancelRules: bidSubmitted");

    if (!(await setBidStatus(bidA, "accepted_by_shipper", shipper.token))) {
      throw new Error("bid acceptance failed");
    }
    report.pass("cancelRules: bidAccepted");

    let batchRow = await getBatchRow(batchA);
    let slots = await getSlotRows(batchA);
    if (Number(batchRow[0]?.journeyStatusId) !== 4) {
      throw new Error(`batch header expected 4 after accept, got ${batchRow[0]?.journeyStatusId}`);
    }
    if (
      slots.length !== 1 ||
      Number(slots[0].journeyStatusId) !== 4 ||
      Number(slots[0].cnt) !== 2
    ) {
      throw new Error(`slots expected 2×status-4 after accept, got ${JSON.stringify(slots)}`);
    }
    report.pass("cancelRules: afterAccept batch=4 slots=4");

    if (!(await setBidStatus(bidA, "cancelled_by_company", companyAdmin.token))) {
      throw new Error("company bid cancellation failed");
    }
    report.pass("cancelRules: companyCancelledAcceptedBid");

    batchRow = await getBatchRow(batchA);
    slots = await getSlotRows(batchA);
    if (Number(batchRow[0]?.journeyStatusId) !== 1) {
      throw new Error(`batch header expected 1 after company cancel, got ${batchRow[0]?.journeyStatusId}`);
    }
    if (
      slots.length !== 1 ||
      Number(slots[0].journeyStatusId) !== 1 ||
      Number(slots[0].cnt) !== 2
    ) {
      throw new Error(`slots expected 2×status-1 after company cancel, got ${JSON.stringify(slots)}`);
    }
    report.pass("cancelRules: afterCompanyCancel batch=1 slots=1");

    // ── B) Shipper cancels the batch → slots terminal (only shipper can kill) ──
    const batchB = await createCompanyBatch(companyUniqueId);
    const bidB = await submitBid(companyUniqueId, batchB);
    if (!bidB || !(await setBidStatus(bidB, "accepted_by_shipper", shipper.token))) {
      throw new Error("batch B accept failed");
    }

    const cancelRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.put(
      backendURL + "/api/shipperRequestBatch/" + batchB + "/cancel",
      { cancellationReasonsTypeId: 3 },
      authConfig(shipper.token),
    ),
    });
    if (cancelRes.data?.message === "error") {
      throw new Error(JSON.stringify(cancelRes.data).slice(0, 300));
    }
    report.pass("cancelRules: shipperCancelledBatch");

    const batchBRow = await getBatchRow(batchB);
    const slotsB = await getSlotRows(batchB);
    if (!TERMINAL_IDS.has(Number(batchBRow[0]?.journeyStatusId))) {
      throw new Error(`batch header expected terminal after shipper cancel, got ${batchBRow[0]?.journeyStatusId}`);
    }
    if (
      slotsB.length === 0 ||
      !slotsB.every((r) => TERMINAL_IDS.has(Number(r.journeyStatusId)))
    ) {
      throw new Error(`slots expected terminal after shipper cancel, got ${JSON.stringify(slotsB)}`);
    }
    report.pass("cancelRules: afterShipperCancel slotsTerminal");
  } catch (error) {
    report.fail("cancelRules", error);
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// P6 — Driver replacement flow (docs/driver-replacement-plan.md)
//
// R1  Driver cancels POST-confirm → slot survives at acceptedByShipper(4),
//     assignment row becomes cancelled_by_driver, truck pulled to inactive (P4).
// R2  Replace: old row cancelled_by_company, new row 'reassigned' (D3), old
//     truck pulled (D4), replaced driver freed, slot untouched.
// R3  D5 manual re-free via PATCH /api/company/fleet/:companyVehicleUniqueId.
// G   Gates: role 403 (D7), terminal row 409 (D1), inactive vehicle 409 (D6).
// ─────────────────────────────────────────────────────────────────────────────

const replaceUrl = (assignmentUniqueId) =>
  backendURL +
  COMPANY_ASSIGNMENT_ENDPOINTS.REPLACE_ASSIGNMENT.replace(
    ":assignmentUniqueId",
    assignmentUniqueId,
  );

const getSlotForBatch = (batchUniqueId) =>
  pool
    .query(
      `SELECT shipperRequestUniqueId, journeyStatusId
         FROM ShipperRequest
        WHERE shipperRequestBatchUniqueId = ? AND shipperRequestDeletedAt IS NULL
        ORDER BY shipperRequestId LIMIT 1`,
      [batchUniqueId],
    )
    .then(([rows]) => rows[0]);

const getSlotsForBatch = (batchUniqueId) =>
  pool
    .query(
      `SELECT shipperRequestUniqueId, journeyStatusId
         FROM ShipperRequest
        WHERE shipperRequestBatchUniqueId = ? AND shipperRequestDeletedAt IS NULL
        ORDER BY shipperRequestId ASC`,
      [batchUniqueId],
    )
    .then(([rows]) => rows);

const getAssignmentRow = (assignmentUniqueId) =>
  pool
    .query(
      `SELECT assignmentUniqueId, assignmentStatus, driverUserUniqueId, vehicleUniqueId
         FROM CompanyBidVehicleAssignment WHERE assignmentUniqueId = ?`,
      [assignmentUniqueId],
    )
    .then(([rows]) => rows[0]);

const getFleetRow = (companyUniqueId, vehicleUniqueId) =>
  pool
    .query(
      `SELECT companyVehicleUniqueId, fleetAvailabilityStatus
         FROM CompanyVehicle
        WHERE companyUniqueId = ? AND vehicleUniqueId = ? AND companyVehicleDeletedAt IS NULL`,
      [companyUniqueId, vehicleUniqueId],
    )
    .then(([rows]) => rows[0]);

const resolveUserUniqueIdByPhone = async (phoneNumber, token, roleId) =>
  getUserUniqueIdByPhone({ token, phoneNumber, roleId });

const countActiveAssignmentsForDriver = async (driverUserUniqueId) => {
  const [rows] = await pool.query(
    `SELECT assignmentStatus FROM CompanyBidVehicleAssignment
      WHERE driverUserUniqueId = ? AND assignmentDeletedAt IS NULL`,
    [driverUserUniqueId],
  );
  return rows.filter((r) => isActiveAssignment(r.assignmentStatus)).length;
};

const ensureVehicleActive = async (companyUniqueId, vehicleUniqueId, token) => {
  const row = await getFleetRow(companyUniqueId, vehicleUniqueId);
  if (!row) throw new Error(`truck ${vehicleUniqueId} is not in the company fleet`);
  if (row.fleetAvailabilityStatus !== "active") {
    await axios.patch(
      backendURL + "/api/company/fleet/" + row.companyVehicleUniqueId,
      { fleetAvailabilityStatus: "active" },
      authConfig(token),
    );
    const again = await getFleetRow(companyUniqueId, vehicleUniqueId);
    if (again.fleetAvailabilityStatus !== "active") {
      throw new Error("fleet PATCH did not re-free the truck (D5)");
    }
  }
};

const ensureDriverOnDuty = async (driverUserUniqueId, roleId = usersRoles.driverRoleId) => {
  if (!driverUserUniqueId) return;
  await pool.query(
    `UPDATE UserRoleStatusCurrent urs
       JOIN UserRole ur ON urs.userRoleId = ur.userRoleId
        SET urs.statusId = 1, urs.userRoleStatusDescription = 'Available for requests'
      WHERE ur.userUniqueId = ? AND ur.roleId = ?`,
    [driverUserUniqueId, roleId],
  );
};

/** Recall anything the driver still holds (self-healing precondition), then re-free the truck. */
const ensureDriverAndTruckFree = async (companyUniqueId, driverUserUniqueId, vehicleUniqueId, token) => {
  const [live] = await pool.query(
    `SELECT assignmentUniqueId, assignmentStatus FROM CompanyBidVehicleAssignment
      WHERE driverUserUniqueId = ? AND assignmentDeletedAt IS NULL`,
    [driverUserUniqueId],
  );
  for (const row of live) {
    if (!isActiveAssignment(row.assignmentStatus)) continue;
    await axios.delete(
      backendURL +
        COMPANY_ASSIGNMENT_ENDPOINTS.DELETE_ASSIGNMENT.replace(
          ":assignmentUniqueId",
          row.assignmentUniqueId,
        ),
      authConfig(token),
    );
  }
  await ensureVehicleActive(companyUniqueId, vehicleUniqueId, token);
  await ensureDriverOnDuty(driverUserUniqueId);
};

/** Second truck for the replace step: clone the driver's vehicle row into our fleet. */
const cloneTruckIntoFleet = async (companyUniqueId, sourceVehicleUniqueId, createdBy) => {
  const [src] = await pool.query(
    `SELECT vehicleTypeUniqueId, licensePlate, color FROM Vehicle WHERE vehicleUniqueId = ?`,
    [sourceVehicleUniqueId],
  );
  if (!src[0]) throw new Error("source vehicle not found for clone");
  const { v4: uuidv4 } = require("uuid");
  const truckUniqueId = uuidv4();
  const fleetRowUniqueId = uuidv4();
  const licensePlate = `${src[0].licensePlate}-R${String(Date.now() % 100000)}`.slice(0, 50);
  await pool.query(
    `INSERT INTO Vehicle (vehicleUniqueId, vehicleTypeUniqueId, licensePlate, color, vehicleCreatedBy, vehicleCreatedAt)
     VALUES (?, ?, ?, ?, ?, NOW())`,
    [truckUniqueId, src[0].vehicleTypeUniqueId, licensePlate, src[0].color, createdBy],
  );
  await pool.query(
    `INSERT INTO CompanyVehicle (companyVehicleUniqueId, companyUniqueId, vehicleUniqueId, fleetAvailabilityStatus, assignmentStartDate, companyVehicleCreatedAt, companyVehicleCreatedBy)
     VALUES (?, ?, ?, 'active', NOW(), NOW(), ?)`,
    [fleetRowUniqueId, companyUniqueId, truckUniqueId, createdBy],
  );
  return truckUniqueId;
};

const runReplacementFlowTests = async () => {
  console.log("\n── Driver Replacement Flow (P6) ──");
  const { shipper, companyAdmin, driver } = usersData;
  if (!shipper?.token || !companyAdmin?.token || !driver?.token) {
    report.skip("replacementFlow", "shipper/companyAdmin/driver tokens missing — run full suite");
    console.log("── Driver Replacement Flow complete ──\n");
    return;
  }
  const companyUniqueId = companyAdmin.companies?.[0]?.companyUniqueId;
  const driverUserUniqueId = driver?.accountData?.userData?.userUniqueId;
  const vehicleUniqueId = driver?.accountData?.vehicle?.vehicleUniqueId;
  // The user-filter lookup is on the admin surface; resolve with a platform
  // admin token, not the company-admin token.
  const lookupToken = usersData.admin?.token || companyAdmin.token;
  const replacementDriver = await resolveUserUniqueIdByPhone(
    companyAdmin.phoneNumber,
    lookupToken,
    usersRoles.companyAdminRoleId,
  );
  if (!companyUniqueId || !driverUserUniqueId || !vehicleUniqueId || !replacementDriver) {
    report.skip(
      "replacementFlow",
      `precondition not met (company=${Boolean(companyUniqueId)}, driver=${Boolean(driverUserUniqueId)}, truck=${Boolean(vehicleUniqueId)}, replacementDriver=${Boolean(replacementDriver)})`,
    );
    console.log("── Driver Replacement Flow complete ──\n");
    return;
  }
  const token = companyAdmin.token;

  try {
    // 0. Self-sufficient precondition: driver free, truck active in our fleet.
    await ensureDriverAndTruckFree(companyUniqueId, driverUserUniqueId, vehicleUniqueId, token);
    report.pass("replacement: precondition — driver free, truck active (D5 re-free)");

    // 1. One-slot company_target batch → bid → shipper accepts.
    const batchUniqueId = await createCompanyBatch(companyUniqueId, 1);
    const bidUniqueId = await submitBid(companyUniqueId, batchUniqueId);
    if (!bidUniqueId) throw new Error("bid submission failed");
    if (!(await setBidStatus(bidUniqueId, "accepted_by_shipper", shipper.token))) {
      throw new Error("bid acceptance failed");
    }
    const slot = await getSlotForBatch(batchUniqueId);
    if (!slot || Number(slot.journeyStatusId) !== 4) {
      throw new Error(`slot should be acceptedByShipper(4) after accept, got ${slot?.journeyStatusId}`);
    }
    report.pass("replacement: one-slot batch accepted (slot at 4)");

    // 2. Assignment A1 → confirm (post-confirm baseline for R1).
    const a1Res = await expectSuccess({
      label: "replacement: A1 created on accepted bid",
      run: () =>
        axios.post(
          backendURL + COMPANY_ASSIGNMENT_ENDPOINTS.CREATE_ASSIGNMENT,
          { companyBidRequestUniqueId: bidUniqueId, vehicleUniqueId, driverUserUniqueId },
          authConfig(token),
        ),
    });
    const a1 = a1Res.data.data;
    await testUpdateAssignmentStatus({
      userType: "companyAdmin",
      assignmentUniqueId: a1.assignmentUniqueId,
      assignmentStatus: "confirmed_by_driver",
    });
    report.pass("replacement: A1 confirmed_by_driver");

    // 3. R1 — driver backs out AFTER confirm.
    await axios.put(
      backendURL +
        DRIVER_REQUEST_ENDPOINTS.CANCEL_DRIVER_REQUEST +
        `?ownerUserUniqueId=self&roleId=${usersRoles.driverRoleId}&cancellationReasonsTypeId=${cancellationReasonsType.driverCancel}`,
      {},
      authConfig(driver.token),
    );
    const slotAfterCancel = await getSlotForBatch(batchUniqueId);
    if (Number(slotAfterCancel.journeyStatusId) !== 4) {
      throw new Error(`R1: slot must survive at 4 after driver cancel, got ${slotAfterCancel.journeyStatusId}`);
    }
    const a1Row = await getAssignmentRow(a1.assignmentUniqueId);
    if (a1Row.assignmentStatus !== "cancelled_by_driver") {
      throw new Error(`A1 expected cancelled_by_driver, got ${a1Row.assignmentStatus}`);
    }
    const truckRow = await getFleetRow(companyUniqueId, vehicleUniqueId);
    if (truckRow.fleetAvailabilityStatus !== "inactive") {
      throw new Error(`truck must be pulled to inactive after post-confirm driver cancel, got ${truckRow.fleetAvailabilityStatus}`);
    }
    report.pass("replacement R1: driver cancel → slot stays 4, row cancelled_by_driver, truck pulled (P4)");

    // 4. Gates against wrong role; driver-cancelled assignment can now be replaced by admin.
    await expectGuardRejection({
      label: "replacement gate: driver token cannot replace → 403 (D7)",
      allowed: [403],
      run: () =>
        axios.post(
          replaceUrl(a1.assignmentUniqueId),
          { vehicleUniqueId, driverUserUniqueId },
          authConfig(driver.token),
        ),
    });

    // 5. D5 re-free → slot is reclaimable, and admin can reassign same driver after cancellation.
    await ensureVehicleActive(companyUniqueId, vehicleUniqueId, token);
    report.pass("replacement D5: dispatcher re-frees truck via PATCH /api/company/fleet");
    
    // Admin reassigns same driver to the same cancelled assignment
    const replaceSameDriverRes = await expectSuccess({
      label: "replacement: admin reassigns same driver after driver cancelled by mistake",
      allowed: [200, 201],
      run: () =>
        axios.post(
          replaceUrl(a1.assignmentUniqueId),
          { vehicleUniqueId, driverUserUniqueId },
          authConfig(token),
        ),
    });
    const a1Replaced = replaceSameDriverRes.data?.data?.assignmentUniqueId;
    if (!a1Replaced) throw new Error("replace same driver response missing assignmentUniqueId");
    const a1OldRow = await getAssignmentRow(a1.assignmentUniqueId);
    if (a1OldRow.assignmentStatus !== "cancelled_by_driver") {
      throw new Error(`original row must remain cancelled_by_driver, got ${a1OldRow.assignmentStatus}`);
    }
    const a1NewRow = await getAssignmentRow(a1Replaced);
    if (a1NewRow.assignmentStatus !== "reassigned") {
      throw new Error(`replaced row expected reassigned, got ${a1NewRow.assignmentStatus}`);
    }
    if (a1NewRow.driverUserUniqueId !== driverUserUniqueId) {
      throw new Error("same driver must be reassigned");
    }
    report.pass("replacement: same driver reassigned successfully after driver cancellation");
    
    // The 1-slot batch is now held by the reassigned row, so a SECOND assignment
    // on it must be refused. That is slot accounting working as designed — the
    // previous expectation of success could only hold if the reassignment had
    // silently left the slot free.
    await expectGuardRejection({
      label: "replacement: second assignment refused — the reassigned row holds the only slot",
      allowed: [400],
      run: () =>
        axios.post(
          backendURL + COMPANY_ASSIGNMENT_ENDPOINTS.CREATE_ASSIGNMENT,
          { companyBidRequestUniqueId: bidUniqueId, vehicleUniqueId, driverUserUniqueId },
          authConfig(token),
        ),
    });
    // Continue with the replace-a-live-assignment flow on the reassigned row.
    const a2 = { assignmentUniqueId: a1Replaced };

    // 6. Replace A2 → clone truck + second driver.
    const cloneVehicleUniqueId = await cloneTruckIntoFleet(companyUniqueId, vehicleUniqueId, replacementDriver);
    const replaceRes = await expectSuccess({
      label: "replacement: replace A2 → HTTP 201 reassigned row",
      allowed: [200, 201],
      run: () =>
        axios.post(
          replaceUrl(a2.assignmentUniqueId),
          { vehicleUniqueId: cloneVehicleUniqueId, driverUserUniqueId: replacementDriver },
          authConfig(token),
        ),
    });
    const newAssignmentUniqueId = replaceRes.data?.data?.assignmentUniqueId;
    if (!newAssignmentUniqueId) throw new Error("replace response missing assignmentUniqueId");

    const a2Row = await getAssignmentRow(a2.assignmentUniqueId);
    if (a2Row.assignmentStatus !== "cancelled_by_company") {
      throw new Error(`A2 expected cancelled_by_company, got ${a2Row.assignmentStatus}`);
    }
    const newRow = await getAssignmentRow(newAssignmentUniqueId);
    if (newRow.assignmentStatus !== "reassigned") {
      throw new Error(`new row expected reassigned, got ${newRow.assignmentStatus}`);
    }
    if (newRow.driverUserUniqueId !== replacementDriver || newRow.vehicleUniqueId !== cloneVehicleUniqueId) {
      throw new Error("new row must hold the replacement driver + clone truck");
    }
    const oldTruckRow = await getFleetRow(companyUniqueId, vehicleUniqueId);
    if (oldTruckRow.fleetAvailabilityStatus !== "inactive") {
      throw new Error(`old truck must be inactive after replace (D4), got ${oldTruckRow.fleetAvailabilityStatus}`);
    }
    const cloneFleetRow = await getFleetRow(companyUniqueId, cloneVehicleUniqueId);
    if (cloneFleetRow.fleetAvailabilityStatus !== "active") {
      throw new Error("clone truck must stay active after replace");
    }
    if ((await countActiveAssignmentsForDriver(driverUserUniqueId)) !== 0) {
      throw new Error("replaced driver must be freed after replace");
    }
    const slotFinal = await getSlotForBatch(batchUniqueId);
    if (Number(slotFinal.journeyStatusId) !== 4) {
      throw new Error(`slot must stay at 4 after replace, got ${slotFinal.journeyStatusId}`);
    }
    report.pass(
      "replacement: old row cancelled_by_company, new row reassigned, old truck pulled, driver freed, slot at 4",
    );

    // 7. Gate — inactive vehicle (old truck, now inactive) on a LIVE row.
    await expectGuardRejection({
      label: "replacement gate: inactive vehicle → 409 (D6)",
      allowed: [409],
      run: () =>
        axios.post(
          replaceUrl(newAssignmentUniqueId),
          { vehicleUniqueId, driverUserUniqueId },
          authConfig(token),
        ),
    });
  } catch (error) {
    report.fail("replacementFlow", error);
  }
  console.log("── Driver Replacement Flow complete ──\n");
};

// ─────────────────────────────────────────────────────────────────────────────
// Policy: 2 pre-confirm rejections (rejected_by_driver) by the same driver in
// the same shipperRequestBatchUniqueId → CompanyVehicle.fleetAvailabilityStatus becomes
// inactive on the 2nd rejection. cancelled_by_driver (post-confirm) remains 1st.
// Dispatcher can re-free the vehicle and it can take further jobs.
// ─────────────────────────────────────────────────────────────────────────────
const runRepeatedPreconfirmRejectionTests = async () => {
  console.log("\n── Repeated Pre-confirm Rejection (batch-scoped) ──");
  const { shipper, companyAdmin, driver } = usersData;
  if (!shipper?.token || !companyAdmin?.token || !driver?.token) {
    report.skip(
      "repeatedPreconfirmRejection",
      "shipper/companyAdmin/driver tokens missing — run full suite",
    );
    console.log("── Repeated Pre-confirm Rejection complete ──\n");
    return;
  }

  const companyUniqueId = companyAdmin.companies?.[0]?.companyUniqueId;
  const driverUserUniqueId = driver?.accountData?.userData?.userUniqueId;
  const vehicleUniqueId = driver?.accountData?.vehicle?.vehicleUniqueId;
  if (!companyUniqueId || !driverUserUniqueId || !vehicleUniqueId) {
    report.skip(
      "repeatedPreconfirmRejection",
      `precondition not met (company=${Boolean(companyUniqueId)}, driver=${Boolean(driverUserUniqueId)}, truck=${Boolean(vehicleUniqueId)})`,
    );
    console.log("── Repeated Pre-confirm Rejection complete ──\n");
    return;
  }
  const token = companyAdmin.token;

  try {
    await ensureDriverAndTruckFree(companyUniqueId, driverUserUniqueId, vehicleUniqueId, token);
    report.pass("repeatedReject: precondition — driver free, truck active, on duty");

    // 2-slot batch so we can do 2 pre-confirm rejections in the same batch.
    const batchUniqueId = await createCompanyBatch(companyUniqueId, 2);
    const bidUniqueId = await submitBid(companyUniqueId, batchUniqueId);
    if (!bidUniqueId) throw new Error("bid submission failed");
    if (!(await setBidStatus(bidUniqueId, "accepted_by_shipper", shipper.token))) {
      throw new Error("bid acceptance failed");
    }
    const slots = await getSlotsForBatch(batchUniqueId);
    if (slots.length < 2) throw new Error(`expected 2 slots, got ${slots.length}`);
    report.pass("repeatedReject: 2-slot batch accepted");

    // 1st pre-confirm rejection (same driver, same batch, slot 1)
    const a1Res = await expectSuccess({
      label: "repeatedReject: A1 created (1st assignment in batch)",
      run: () =>
        axios.post(
          backendURL + COMPANY_ASSIGNMENT_ENDPOINTS.CREATE_ASSIGNMENT,
          {
            companyBidRequestUniqueId: bidUniqueId,
            shipperRequestUniqueId: slots[0].shipperRequestUniqueId,
            vehicleUniqueId,
            driverUserUniqueId,
          },
          authConfig(token),
        ),
    });
    const a1 = a1Res.data?.data;
    if (!a1?.assignmentUniqueId) throw new Error("A1 missing assignmentUniqueId");

    await expectSuccess({
      label: "repeatedReject: A1 rejected_by_driver (pre-confirm, 1st)",
      run: () =>
        axios.patch(
          backendURL +
            COMPANY_ASSIGNMENT_ENDPOINTS.UPDATE_ASSIGNMENT_STATUS.replace(
              ":assignmentUniqueId",
              a1.assignmentUniqueId,
            ),
          { assignmentStatus: "rejected_by_driver" },
          authConfig(token),
        ),
    });
    const a1Row = await getAssignmentRow(a1.assignmentUniqueId);
    if (a1Row.assignmentStatus !== "rejected_by_driver") {
      throw new Error(`A1 expected rejected_by_driver, got ${a1Row.assignmentStatus}`);
    }
    const truckAfter1 = await getFleetRow(companyUniqueId, vehicleUniqueId);
    if (truckAfter1.fleetAvailabilityStatus !== "active") {
      throw new Error(
        `truck must stay active after 1st pre-confirm rejection, got ${truckAfter1.fleetAvailabilityStatus}`,
      );
    }
    report.pass("repeatedReject: 1st pre-confirm rejection keeps vehicle active");

    // 2nd pre-confirm rejection (same driver, same batch, slot 2) → vehicle inactive
    await ensureDriverOnDuty(driverUserUniqueId);
    const a2Res = await expectSuccess({
      label: "repeatedReject: A2 created (2nd assignment in same batch)",
      run: () =>
        axios.post(
          backendURL + COMPANY_ASSIGNMENT_ENDPOINTS.CREATE_ASSIGNMENT,
          {
            companyBidRequestUniqueId: bidUniqueId,
            shipperRequestUniqueId: slots[1].shipperRequestUniqueId,
            vehicleUniqueId,
            driverUserUniqueId,
          },
          authConfig(token),
        ),
    });
    const a2 = a2Res.data?.data;
    if (!a2?.assignmentUniqueId) throw new Error("A2 missing assignmentUniqueId");

    await expectSuccess({
      label: "repeatedReject: A2 rejected_by_driver (pre-confirm, 2nd)",
      run: () =>
        axios.patch(
          backendURL +
            COMPANY_ASSIGNMENT_ENDPOINTS.UPDATE_ASSIGNMENT_STATUS.replace(
              ":assignmentUniqueId",
              a2.assignmentUniqueId,
            ),
          { assignmentStatus: "rejected_by_driver" },
          authConfig(token),
        ),
    });
    const a2Row = await getAssignmentRow(a2.assignmentUniqueId);
    if (a2Row.assignmentStatus !== "rejected_by_driver") {
      throw new Error(`A2 expected rejected_by_driver, got ${a2Row.assignmentStatus}`);
    }
    const truckAfter2 = await getFleetRow(companyUniqueId, vehicleUniqueId);
    if (truckAfter2.fleetAvailabilityStatus !== "inactive") {
      throw new Error(
        `truck must be inactive after 2nd pre-confirm rejection in same batch, got ${truckAfter2.fleetAvailabilityStatus}`,
      );
    }
    report.pass("repeatedReject: 2nd pre-confirm rejection in same batch sets vehicle inactive");

    // Dispatcher re-frees the vehicle, then it can do further jobs.
    await ensureVehicleActive(companyUniqueId, vehicleUniqueId, token);
    report.pass("repeatedReject: dispatcher re-frees vehicle via PATCH /api/company/fleet");

    // Further job on a fresh batch (proves reactivation works)
    const batchB = await createCompanyBatch(companyUniqueId, 1);
    const bidB = await submitBid(companyUniqueId, batchB);
    if (!bidB) throw new Error("bid B submission failed");
    if (!(await setBidStatus(bidB, "accepted_by_shipper", shipper.token))) {
      throw new Error("bid B acceptance failed");
    }
    await ensureDriverOnDuty(driverUserUniqueId);
    const a3Res = await expectSuccess({
      label: "repeatedReject: A3 created after reactivation (further job)",
      allowed: [200, 201],
      run: () =>
        axios.post(
          backendURL + COMPANY_ASSIGNMENT_ENDPOINTS.CREATE_ASSIGNMENT,
          {
            companyBidRequestUniqueId: bidB,
            vehicleUniqueId,
            driverUserUniqueId,
          },
          authConfig(token),
        ),
    });
    const a3 = a3Res.data?.data;
    if (!a3?.assignmentUniqueId) throw new Error("A3 missing assignmentUniqueId");
    const truckAfter3 = await getFleetRow(companyUniqueId, vehicleUniqueId);
    if (truckAfter3.fleetAvailabilityStatus !== "active") {
      throw new Error(`truck should remain active after reassignment, got ${truckAfter3.fleetAvailabilityStatus}`);
    }
    report.pass("repeatedReject: reactivated vehicle can take further jobs");
  } catch (error) {
    report.fail("repeatedPreconfirmRejection", error);
  }
  console.log("── Repeated Pre-confirm Rejection complete ──\n");
};

module.exports = {
  runCancelRulesTests,
  runReplacementFlowTests,
  runRepeatedPreconfirmRejectionTests,
};
