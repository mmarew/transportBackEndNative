"use strict";

// Shared helpers for the Queue E2E suite: onboarding, queue API calls, and
// read-only DB assertions. Mirrors the framework conventions (axios +
// authConfig + pool).

const axios = require("axios");
const { v4: uuidv4 } = require("uuid");
const { backendURL, usersData, usersRoles, journeyStatusMap, cancellationReasonsType, USER_STATUS } = require("../constants");
const { authConfig, getUserUniqueIdByPhone } = require("../Utils");
const { assert } = require("../Assert");
const { armExpect, disarmExpect, expectSuccess } = require("../Expect");
const { pool } = require("../../Middleware/Database.config");
const { ensureUser } = require("../Auth/ensureUser");
const { queueState } = require("./state");
const {
  SHIPPER_REQUEST_ENDPOINTS,
} = require("../../Routes/EndPoints/shipperRequest.endpoints");
const {
  DRIVER_REQUEST_ENDPOINTS,
} = require("../../Routes/EndPoints/driverRequest.endpoints");
const {
  getDriverJourneyStatus,
  acceptShipperRequest,
} = require("../Driver/DriverJourneyStatus");

// ── Auth tokens ────────────────────────────────────────────────────────────────

const superAdminToken = () => usersData.supperAdmin?.token;
const adminToken = () => usersData.admin?.token;
const shipperToken = () => usersData.shipper?.token;
const shipper2Token = () => usersData.shipper2?.token;
const driverToken = (driverKey) => usersData[driverKey]?.token;

const ensureAdminTokens = async () => {
  await ensureUser({ userType: "supperAdmin", options: { skipCreate: true } });
  await ensureUser({ userType: "admin" });
};

// ── Vehicle types ──────────────────────────────────────────────────────────────

let vehicleTypesCache = null;
const getVehicleTypes = async () => {
  if (vehicleTypesCache) return vehicleTypesCache;
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
    backendURL + "/api/admin/vehicleTypes",
    authConfig(superAdminToken()),
  ),
    });
  vehicleTypesCache = res.data.data;
  if (vehicleTypesCache.length < 3) {
    throw new Error("Need at least 3 seeded vehicle types for queue tests");
  }
  return vehicleTypesCache;
};

// ── Onboarding ─────────────────────────────────────────────────────────────────

/**
 * Register a queue driver (role 2) with a vehicle of the chosen type and store
 * everything needed by the rest of the suite on usersData[driverKey] and
 * queueState.drivers[driverKey].
 */
const onboardQueueDriver = async ({ driverKey, vehicleTypeIndex }) => {
  const types = await getVehicleTypes();
  const vehicleTypeUniqueId = types[vehicleTypeIndex].vehicleTypeUniqueId;
  const token = driverToken(driverKey);

  const existingVd = await expectSuccess({
    label: "request succeeded",
    run: () =>
      axios.get(
        backendURL +
          "/api/vehicleDriver?driverUserUniqueId=self&driverLinkStatus=active",
        authConfig(token),
      ),
  });
  let row = Array.isArray(existingVd.data.data)
    ? existingVd.data.data[0]
    : existingVd.data.data;

  if (!row?.vehicleDriverUniqueId) {
    const plate =
      "Q" +
      String(vehicleTypeIndex + 1) +
      String(Date.now()).slice(-6) +
      driverKey.replace(/\D/g, "").padStart(2, "0");
    await axios.post(
      backendURL + "/api/user/vehicles/driverUserUniqueId/self",
      {
        licensePlate: plate,
        color: "white color",
        vehicleTypeUniqueId,
        isDriverOwnerOfVehicle: false,
      },
      authConfig(token),
    );

    const vd = await expectSuccess({
      label: "request succeeded",
      run: () =>
        axios.get(
          backendURL +
            "/api/vehicleDriver?driverUserUniqueId=self&driverLinkStatus=active",
          authConfig(token),
        ),
    });
    row = Array.isArray(vd.data.data) ? vd.data.data[0] : vd.data.data;
  }

  if (!row?.vehicleDriverUniqueId) {
    throw new Error(`No vehicleDriver row created for ${driverKey}`);
  }

  const account = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
    backendURL + "/api/driver/account",
    authConfig(token),
  ),
    });
  usersData[driverKey].accountData = account.data;

  queueState.drivers[driverKey] = {
    userUniqueId: account.data?.data?.userData?.userUniqueId || account.data?.userData?.userUniqueId,
    vehicleDriverUniqueId: row.vehicleDriverUniqueId,
    // Recorded so company-assignment tests can hand this exact vehicle to a
    // company fleet (the company must own a vehicle of the order's type before
    // it may bid, and the assignment API takes a vehicleUniqueId).
    vehicleUniqueId: row.vehicleUniqueId,
    vehicleTypeUniqueId: row.vehicleTypeUniqueId || vehicleTypeUniqueId,
  };
  return queueState.drivers[driverKey];
};

/**
 * Register the four queue drivers:
 * - d1, d2, d3 → typeA (truck)
 * - d4 → typeB (truck_long) for type-scoping
 */
const registerQueueDrivers = async () => {
  const defs = [
    { driverKey: "queueDriver1", vehicleTypeIndex: 0 },
    { driverKey: "queueDriver2", vehicleTypeIndex: 0 },
    { driverKey: "queueDriver3", vehicleTypeIndex: 0 },
    { driverKey: "queueDriver4", vehicleTypeIndex: 1 },
  ];
  for (const def of defs) {
    await ensureUser({ userType: def.driverKey, options: { fetchAccount: false } });
    await onboardQueueDriver(def);
  }
  await activateQueueDrivers(defs.map((d) => d.driverKey));
};

/**
 * The account-status evaluation downgrades freshly registered drivers to
 * INACTIVE_REQUIRED_DOCUMENTS_MISSING (statusId 3) because they have no
 * documents/vehicle on file. Queue tests exercise the accept/reject/dispatch
 * engine, which guards on USER_STATUS.ACTIVE via verifyDriversIdentity, so we
 * move the driver to ACTIVE through the admin user-role-status endpoint.
 */
const activateQueueDriver = async (driverKey) => {
  const userUniqueId = queueState.drivers[driverKey]?.userUniqueId;
  if (!userUniqueId) {
    throw new Error(`No userUniqueId recorded for ${driverKey}`);
  }
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.put(
    backendURL + `/api/admin/userRoleStatus/${userUniqueId}`,
    {
      roleId: usersRoles.driverRoleId,
      newStatusId: USER_STATUS.ACTIVE,
      phoneNumber: usersData[driverKey].phoneNumber,
      userRoleStatusDescription: "Activated for queue E2E",
    },
    authConfig(superAdminToken()),
  ),
    });
  return res.data;
};

const activateQueueDrivers = async (driverKeys) => {
  for (const driverKey of driverKeys) {
    await activateQueueDriver(driverKey);
  }
};

const registerQueueOrgAdmin = async () => {
  await ensureUser({ userType: "queueOrgAdmin", options: { fetchAccount: false } });
};

const ensureShipper = async () => {
  await ensureUser({ userType: "shipper" });
  const account = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
    backendURL + "/api/shipper/account",
    authConfig(shipperToken()),
  ),
    });
  usersData.shipper.accountData = account.data;
  queueState.shipper.userUniqueId =
    account.data?.data?.userData?.userUniqueId ||
    account.data?.data?.user?.userUniqueId ||
    account.data?.userData?.userUniqueId;
};

const ensureShipper2 = async () => {
  await ensureUser({ userType: "shipper2" });
  const account = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
    backendURL + "/api/shipper/account",
    authConfig(shipper2Token()),
  ),
    });
  usersData.shipper2.accountData = account.data;
  queueState.shipper2.userUniqueId =
    account.data?.data?.userData?.userUniqueId ||
    account.data?.data?.user?.userUniqueId ||
    account.data?.userData?.userUniqueId;
};

// ── Queue organization API ─────────────────────────────────────────────────────

const createQueueOrganization = async (
  name,
  token = superAdminToken(),
  overrides = {},
) => {
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
    backendURL + "/api/queueOrganization",
    {
      queueOrganizationName: name,
      queueOrganizationType: "other",
      queueOrganizationPhone: "+251910000001",
      queueOrganizationAddress: "Addis Ababa",
      latitude: 9.03,
      longitude: 38.74,
      ...overrides,
    },
    authConfig(token),
  ),
    });
  const org = res.data?.data || res.data;
  if (org?.queueOrganizationUniqueId) {
    await ensureQueueOrgAdminMembership(org.queueOrganizationUniqueId);
  }
  return org;
};

const updateQueueOrganization = async (
  queueOrganizationUniqueId,
  body,
  token = superAdminToken(),
) => {
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.patch(
    backendURL + `/api/queueOrganization/${queueOrganizationUniqueId}`,
    body,
    authConfig(token),
  ),
    });
  return res.data?.data || res.data;
};

/**
 * The queue-day admin endpoints require an ACTIVE staff membership
 * (roleId 11/12, isActive = 1) in the org being operated — enforced since the
 * Queue Dispatcher (role 12) + suspension work. Orgs here are created by the
 * super admin, so the suite's role-11 queueOrgAdmin must be granted that
 * membership to act as a real org admin over its own organization.
 */
const ensureQueueOrgAdminMembership = async (queueOrganizationUniqueId) => {
  await ensureUser({ userType: "queueOrgAdmin", options: { fetchAccount: false } });
  const userUniqueId = await getUserUniqueIdByPhone({
    token: superAdminToken(),
    phoneNumber: usersData.queueOrgAdmin.phoneNumber,
  });
  if (!userUniqueId) return;
  const [existing] = await pool.query(
    `SELECT 1 FROM QueueOrganizationMembership
     WHERE queueOrganizationUniqueId = ? AND userUniqueId = ?
       AND roleId = ? AND membershipDeletedAt IS NULL
     LIMIT 1`,
    [queueOrganizationUniqueId, userUniqueId, usersRoles.queueOrgAdminRoleId],
  );
  if (existing.length === 0) {
    await pool.query(
      `INSERT INTO QueueOrganizationMembership
        (queueOrganizationMembershipUniqueId, queueOrganizationUniqueId, userUniqueId,
         roleId, isActive, membershipStartDate, membershipCreatedBy)
       VALUES (?, ?, ?, ?, 1, ?, ?)`,
      [
        uuidv4(),
        queueOrganizationUniqueId,
        userUniqueId,
        usersRoles.queueOrgAdminRoleId,
        new Date().toISOString().slice(0, 10),
        userUniqueId,
      ],
    );
  }
};

const approveQueueOrganization = async ({
  queueOrganizationUniqueId,
  approvalStatus = "approved",
  queueEnabled = true,
  token = superAdminToken(),
}) => {
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.patch(
    backendURL + `/api/queueOrganization/${queueOrganizationUniqueId}/approve`,
    { approvalStatus, queueEnabled },
    authConfig(token),
  ),
    });
  return res.data;
};

const deleteQueueOrganization = async (queueOrganizationUniqueId, token = superAdminToken()) => {
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.delete(
    backendURL + `/api/queueOrganization/${queueOrganizationUniqueId}`,
    authConfig(token),
  ),
    });
  return res.data;
};

const getQueueOrganizations = async (filters = {}, token = superAdminToken()) => {
  const qs = new URLSearchParams(filters).toString();
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
    backendURL + "/api/queueOrganization" + (qs ? `?${qs}` : ""),
    authConfig(token),
  ),
    });
  return res.data?.data || res.data;
};

// ── Driver queue API ───────────────────────────────────────────────────────────

// The driver checkin endpoint (POST /api/queue/driver/checkin) intentionally
// returns the canonical "position" shape used by the driver app:
//   { queue: {...}, shipper, organization }
// where the actual entry fields (queueNumber, queueUniqueId, status, ...) live
// under `queue`. Older tests read them at the top level. Flatten `queue` onto
// the result so BOTH shapes work, while still preserving `queue` for tests
// that read `result.queue.queueUniqueId`.
const normalizePosition = (data) => {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return data;
  }
  if (data.queue && typeof data.queue === "object") {
    return { ...data, ...data.queue };
  }
  return data;
};

/**
 * Driver self check-in.
 *
 * @param {string} driverKey
 * @param {string} queueOrganizationUniqueId
 * @param {{latitude?: number, longitude?: number}} [coords] - Optional GPS fix.
 *   Defaults match the historical queue suites (Addis Ababa). Pass distinct
 *   values when a test needs to prove a later accept/confirm DOWNGRADED or
 *   REFRESHED the stored position.
 */
const checkin = async (driverKey, queueOrganizationUniqueId, coords = {}) => {
  const d = queueState.drivers[driverKey];
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
    backendURL + "/api/queue/driver/checkin",
    {
      queueOrganizationUniqueId,
      vehicleDriverUniqueId: d.vehicleDriverUniqueId,
      latitude: coords.latitude ?? 9.03,
      longitude: coords.longitude ?? 38.74,
    },
    authConfig(driverToken(driverKey)),
  ),
    });
  return normalizePosition(res.data?.data || res.data);
};

/**
 * Check in a driver to a queue organization with an optional shipper phone number.
 *
 * Sends a POST to `/api/queue/driver/checkin` with the driver's vehicle,
 * coordinates, and optionally a `shipperPhoneNumber` to reserve the queue
 * position exclusively for a specific shipper (prevents dispatch to other
 * shippers while the driver is in the queue).
 *
 * @param {string} driverKey - Key in `queueState.drivers` (e.g. "queueDriver1").
 * @param {string} queueOrganizationUniqueId - UUID of the queue organization.
 * @param {string} [shipperPhoneNumber] - Optional shipper phone to reserve for.
 * @returns {Promise<Object>} Checkin response data.
 */
const checkinWithShipper = async (driverKey, queueOrganizationUniqueId, shipperPhoneNumber) => {
  const d = queueState.drivers[driverKey];
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
    backendURL + "/api/queue/driver/checkin",
    {
      queueOrganizationUniqueId,
      vehicleDriverUniqueId: d.vehicleDriverUniqueId,
      latitude: 9.03,
      longitude: 38.74,
      shipperPhoneNumber,
    },
    authConfig(driverToken(driverKey)),
  ),
    });
  return normalizePosition(res.data?.data || res.data);
};

const checkout = async (driverKey, queueOrganizationUniqueId) => {
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.delete(
    backendURL +
      "/api/queue/driver/checkout?queueOrganizationUniqueId=" +
      queueOrganizationUniqueId,
    authConfig(driverToken(driverKey)),
  ),
    });
  return res.data;
};

const myPosition = async (driverKey, queueOrganizationUniqueId) => {
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
    backendURL +
      "/api/queue/driver/myPosition?queueOrganizationUniqueId=" +
      queueOrganizationUniqueId,
    authConfig(driverToken(driverKey)),
  ),
    });
  return res.data?.data || res.data;
};

const getQueueStatus = async (queueOrganizationUniqueId, token = superAdminToken()) => {
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
    backendURL + "/api/queue/status?queueOrganizationUniqueId=" + queueOrganizationUniqueId,
    authConfig(token),
  ),
    });
  return res.data?.data || res.data;
};

const manualCheckin = async (queueOrganizationUniqueId, driverKey, token = superAdminToken()) => {
  const phone = usersData[driverKey]?.phoneNumber || usersData.queueDriver1?.phoneNumber;
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
    backendURL + "/api/queue/manualCheckin",
    { queueOrganizationUniqueId, driverPhoneNumber: phone },
    authConfig(token),
  ),
    });
  return res.data?.data || res.data;
};

/**
 * Admin manual check-in with shipper phone number.
 *
 * Sends a POST to `/api/queue/manualCheckin` to add a driver to the queue
 * on behalf of an admin, optionally reserving the position for a specific
 * shipper via `shipperPhoneNumber`. Used for call-in or walk-in orders where
 * the driver is not physically present.
 *
 * @param {string} queueOrganizationUniqueId - UUID of the queue organization.
 * @param {string} driverKey - Key in `queueState.drivers`.
 * @param {string} shipperPhoneNumber - Shipper phone to reserve position for.
 * @param {string} [token] - Auth token (defaults to super admin).
 * @returns {Promise<Object>} Manual checkin response data.
 */
const manualCheckinWithShipper = async (queueOrganizationUniqueId, driverKey, shipperPhoneNumber, token = superAdminToken()) => {
  const phone = usersData[driverKey]?.phoneNumber || usersData.queueDriver1?.phoneNumber;
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
    backendURL + "/api/queue/manualCheckin",
    { queueOrganizationUniqueId, driverPhoneNumber: phone, shipperPhoneNumber },
    authConfig(token),
  ),
    });
  return res.data?.data || res.data;
};

/**
 * Fetch the column-level audit history for a queue entry.
 *
 * Sends a GET to `/api/queue/entry/:queueUniqueId/history`. Each row in the
 * response represents one column change on one mutation (DriverQueueHistory).
 *
 * @param {string} queueUniqueId - UUID of the queue entry.
 * @param {string} token - Auth token.
 * @returns {Promise<Object>} History response data.
 */
const getEntryHistory = async (queueUniqueId, token) => {
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
    backendURL + `/api/queue/entry/${queueUniqueId}/history`,
    authConfig(token),
  ),
    });
  return res.data?.data || res.data;
};

const overrideEntry = async (queueUniqueId, queueNumber, token = superAdminToken()) => {
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.patch(
    backendURL + `/api/queue/entry/${queueUniqueId}/override`,
    { queueNumber, reason: "E2E override test" },
    authConfig(token),
  ),
    });
  return res.data;
};

const removeEntry = async (queueUniqueId, token = superAdminToken()) => {
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.delete(
    backendURL + `/api/queue/entry/${queueUniqueId}`,
    authConfig(token),
  ),
    });
  return res.data;
};

const manualDispatch = async ({ queueOrganizationUniqueId, vehicleTypeUniqueId, queueUniqueId, driverPhoneNumber, shipperRequestUniqueId, token = superAdminToken() }) => {
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
    backendURL + "/api/queue/dispatch",
    { queueOrganizationUniqueId, vehicleTypeUniqueId, queueUniqueId, driverPhoneNumber, shipperRequestUniqueId },
    authConfig(token),
  ),
    });
  return res.data;
};

// ── Order lifecycle API ────────────────────────────────────────────────────────

/**
 * Build an order-create payload for the queue.
 *
 * Normally each call gets its own random `shipperRequestBatchUniqueId` (a
 * single-order "batch"). Pass a shared `shipperRequestBatchUniqueId` across
 * several orders to group them into ONE batch (exercises the batch-refusal
 * rule and single-offer-per-slot dispatch).
 *
 * @param {Object} params
 * @param {string} params.queueOrganizationUniqueId - Queue org the order posts to.
 * @param {string} params.vehicleTypeUniqueId - Requested vehicle type.
 * @param {number} [params.numberOfVehicles] - Slots; a multi-slot order is itself a batch.
 * @param {string} [params.shippableItemName] - Cargo label (default "Queue test cargo").
 * @param {number} [params.shippingCost] - Fixed price (queue orders are fixed-price).
 * @param {boolean} [params.isBiddingApproved] - TRUE → bid-base placement (distance-matched, never FIFO).
 * @param {Object} [params.origin] - { latitude, longitude, description }.
 * @param {string} [params.shipperRequestBatchUniqueId] - Batch shared by several orders
 *   (defaults to a fresh uuid per call).
 * @returns {Object} The POST payload for {@link SHIPPER_REQUEST_ENDPOINTS.CREATE_REQUEST}.
 */
const buildQueueOrderPayload = ({
  queueOrganizationUniqueId,
  vehicleTypeUniqueId,
  numberOfVehicles = 1,
  shippableItemName = "Queue test cargo",
  shippingCost = 6000,
  isBiddingApproved,
  origin,
  shipperRequestBatchUniqueId,
}) => {
  const shippingDate = new Date();
  shippingDate.setDate(shippingDate.getDate() + 1);
  const deliveryDate = new Date();
  deliveryDate.setDate(deliveryDate.getDate() + 3);
  const payload = {
    shipperRequestBatchUniqueId: shipperRequestBatchUniqueId || uuidv4(),
    numberOfVehicles,
    shippingDate: shippingDate.toISOString(),
    deliveryDate: deliveryDate.toISOString(),
    shippingCost,
    shippableItemQtyInQuintal: 100,
    shippableItemName,
    requestMode: "individual_target",
    queueOrganizationUniqueId,
    originLocation: origin || { latitude: 9.03, longitude: 38.74, description: "Addis Ababa" },
    destination: { latitude: 8.54, longitude: 39.27, description: "Adama" },
    vehicle: { vehicleTypeUniqueId },
  };
  // Bid-base placement: TRUE => the queue order is distance-matched (bidding
  // board) and never FIFO-offered.
  if (isBiddingApproved !== undefined) {
    payload.isBiddingApproved = isBiddingApproved;
  }
  return payload;
};

/**
 * Create one (or several slot) queue order(s) via the shipper API.
 *
 * Pass a shared `shipperRequestBatchUniqueId` so consecutive orders belong to
 * the same batch — the subject of the batch-refusal rule tests.
 *
 * @param {Object} params - Same shape as {@link buildQueueOrderPayload}.
 * @returns {Promise<Object>} The create API response body.
 */
const createQueueOrder = async ({ queueOrganizationUniqueId, vehicleTypeUniqueId, numberOfVehicles = 1, shippableItemName, shippingCost, isBiddingApproved, origin, shipperRequestBatchUniqueId }) => {
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
    backendURL + SHIPPER_REQUEST_ENDPOINTS.CREATE_REQUEST,
    buildQueueOrderPayload({
      queueOrganizationUniqueId,
      vehicleTypeUniqueId,
      numberOfVehicles,
      shippableItemName,
      shippingCost,
      isBiddingApproved,
      origin,
      shipperRequestBatchUniqueId,
    }),
    authConfig(shipperToken()),
  ),
    });
  return res.data;
};

/**
 * Create a queue order as shipper2 (the second shipper used by the
 * shipper-turn yard-rule tests). Same payload shape as createQueueOrder.
 */
const createQueueOrderAsShipper2 = async (params) => {
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
    backendURL + SHIPPER_REQUEST_ENDPOINTS.CREATE_REQUEST,
    buildQueueOrderPayload(params),
    authConfig(shipper2Token()),
  ),
    });
  return res.data;
};

const rejectDriverOffer = async ({ shipperRequestUniqueId, driverRequestUniqueId, journeyDecisionUniqueId, shipperRequestId, journeyStatusId = journeyStatusMap.requested }) => {
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.put(
    backendURL + SHIPPER_REQUEST_ENDPOINTS.REJECT_DRIVER_OFFER,
    {
      shipperRequestUniqueId,
      driverRequestUniqueId,
      journeyDecisionUniqueId,
      shipperRequestId,
      journeyStatusId,
    },
    authConfig(shipperToken()),
  ),
    });
  return res.data;
};

const cancelOrder = async ({ orderUniqueId, cancelAs = "shipper" }) => {
  const tokenByActor = { shipper: shipperToken(), shipper2: shipper2Token(), admin: adminToken() };
  const token = tokenByActor[cancelAs] || superAdminToken();
  const ownerShipperKey = cancelAs === "shipper2" ? "shipper2" : "shipper";
  const owner = queueState[ownerShipperKey].userUniqueId;
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.put(
    backendURL +
      SHIPPER_REQUEST_ENDPOINTS.CANCEL_SHIPPER_REQUEST.replace(
        ":userUniqueId",
        owner,
      ),
    { shipperRequestUniqueId: orderUniqueId, cancellationReasonsTypeId: cancellationReasonsType.shipperWholeJobCancel },
    authConfig(token),
  ),
    });
  return res.data;
};

const acceptOrder = async (driverKey, shippingCostByDriver = 5500) => {
  await getDriverJourneyStatus({ userType: driverKey });
  return await acceptShipperRequest({
    userType: driverKey,
    shippingCostByDriver,
  });
};

const rejectOrderByDriver = async (driverKey) => {
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.put(
    backendURL +
      DRIVER_REQUEST_ENDPOINTS.CANCEL_DRIVER_REQUEST +
      `?ownerUserUniqueId=self&roleId=${usersRoles.driverRoleId}&cancellationReasonsTypeId=${cancellationReasonsType.driverCancel}`,
    {},
    authConfig(driverToken(driverKey)),
  ),
    });
  return res.data;
};

// ── Read-only DB assertions ────────────────────────────────────────────────────

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Poll `fn` until it returns a truthy value (or throws).
 *
 * Assignment work is not always synchronous with the request that triggers it:
 * the distance matcher and the dispatch sweeps run after the order is created,
 * so asserting immediately after the POST is a race. Every "did the bidder get
 * it?" style assertion must wait for the effect instead of sampling once.
 *
 * @param {Function} fn Polled until truthy; receives the attempt number.
 * @param {object} [options]
 * @param {number} [options.timeoutMs=15000] Give up after this long.
 * @param {number} [options.intervalMs=400] Delay between attempts.
 * @param {string} [options.label] Shown in the timeout error.
 * @returns {Promise<any>} The first truthy value.
 */
const waitFor = async (fn, { timeoutMs = 15000, intervalMs = 400, label = "condition" } = {}) => {
  const deadline = Date.now() + timeoutMs;
  let attempt = 0;
  for (;;) {
    attempt += 1;
    const value = await fn(attempt);
    if (value) return value;
    if (Date.now() >= deadline) {
      throw new Error(`timed out after ${timeoutMs}ms waiting for ${label}`);
    }
    await sleep(intervalMs);
  }
};

const dbToday = () => new Date().toISOString().slice(0, 10);

/**
 * Soft-delete every queue row this driver holds today.
 *
 * "One queue per driver per day" is enforced SYSTEM-WIDE (checkin.service.js
 * rejects a check-in into a second org), so a driver left in the line by an
 * earlier suite cannot join a throwaway org — and a best-effort checkout sweep
 * silently fails whenever the driver still holds an active job (409). Clearing
 * the day directly is what makes a suite self-contained and ORDER-INDEPENDENT:
 * run it before creating the throwaway org, never as a mid-suite rescue.
 */
const resetDriverQueueDay = async (driverKey) => {
  await pool.query(
    `UPDATE DriverQueue dq
        JOIN VehicleDriver vd ON vd.vehicleDriverUniqueId = dq.vehicleDriverUniqueId
        JOIN Users u          ON u.userUniqueId           = vd.driverUserUniqueId
       SET dq.queueDeletedAt = NOW()
     WHERE u.phoneNumber = ?
       AND dq.queueDate = ?
       AND dq.queueDeletedAt IS NULL`,
    [usersData[driverKey].phoneNumber, dbToday()],
  );
};

/**
 * Terminate every IN-FLIGHT journey this driver still holds.
 *
 * Clearing DriverQueue rows alone is not enough. checkin.service.js answers a
 * driver who is mid-journey with `200 { alreadyInJourney: true }` and NO queue
 * row (deliberate: idempotent reporting instead of throwing), so the check-in
 * looks successful while the driver never joins the line — the failure then
 * surfaces far away as "no live entry" inside a later assertion. `hasActiveJourney`
 * treats statuses 3,4,5,6,7,8 as in-flight and status 2 as an unresolved queue
 * offer; both block a fresh check-in, so both are retired here.
 *
 * BOTH tables are needed, and the order matters:
 *  - `JourneyDecisions` is what hasActiveJourney actually reads
 *    (Services/DriverQueue/helpers.js:768), and
 *  - `DriverRequest.activeRequestGuard` is a STORED GENERATED column derived
 *    from DriverRequest.journeyStatusId, so it only releases once the request
 *    itself reaches a terminal status.
 * Status 13 (cancelledByAdmin) is the terminal the other queue suites already
 * leave behind. ShipperRequest rows are intentionally left alone: they belong to
 * the throwaway org of whichever suite created them.
 */
const resetDriverJourneyDay = async (driverKey) => {
  const phone = usersData[driverKey].phoneNumber;
  await pool.query(
    `UPDATE JourneyDecisions jd
        JOIN DriverRequest dr ON dr.driverRequestId = jd.driverRequestId
        JOIN Users u          ON u.userUniqueId      = dr.userUniqueId
        SET jd.journeyStatusId = 13,
            jd.journeyDecisionUpdatedAt = NOW()
      WHERE u.phoneNumber = ?
        AND jd.journeyStatusId IN (2, 3, 4, 5, 6, 7, 8)`,
    [phone],
  );
  await pool.query(
    `UPDATE DriverRequest dr
        JOIN Users u ON u.userUniqueId = dr.userUniqueId
        SET dr.journeyStatusId = 13,
            dr.driverRequestUpdatedAt = NOW()
      WHERE u.phoneNumber = ?
        AND dr.journeyStatusId IN (2, 3, 4, 5, 6, 7, 8)`,
    [phone],
  );
};

const getQueueEntryByDriver = async ({ queueOrganizationUniqueId, driverKey, queueDate = dbToday() }) => {
  const [rows] = await pool.query(
    `SELECT dq.*
     FROM DriverQueue dq
     JOIN VehicleDriver vd ON vd.vehicleDriverUniqueId = dq.vehicleDriverUniqueId
     JOIN Users u ON u.userUniqueId = vd.driverUserUniqueId
     WHERE dq.queueOrganizationUniqueId = ? AND dq.queueDate = ?
       AND u.phoneNumber = ? AND dq.queueDeletedAt IS NULL
     ORDER BY dq.queueNumber DESC LIMIT 1`,
    [queueOrganizationUniqueId, queueDate, usersData[driverKey].phoneNumber],
  );
  return rows[0] || null;
};

const getQueueEntryByOrder = async ({ queueOrganizationUniqueId, orderUniqueId, queueDate = dbToday() }) => {
  const [rows] = await pool.query(
    `SELECT dq.*
     FROM DriverQueue dq
     WHERE dq.queueOrganizationUniqueId = ? AND dq.queueDate = ?
       AND dq.shipperRequestUniqueId = ? AND dq.queueDeletedAt IS NULL
     LIMIT 1`,
    [queueOrganizationUniqueId, queueDate, orderUniqueId],
  );
  return rows[0] || null;
};

const getLatestOrders = async (count = 1, shipperKey = "shipper") => {
  const [rows] = await pool.query(
    `SELECT shipperRequestUniqueId, journeyStatusId
     FROM ShipperRequest
     WHERE shipperRequestCreatedBy = ?
     ORDER BY shipperRequestCreatedAt DESC, shipperRequestId DESC
     LIMIT ?`,
    [queueState[shipperKey].userUniqueId, count],
  );
  return rows;
};

const getOrderByUniqueId = async (orderUniqueId) => {
  const [rows] = await pool.query(
    `SELECT sr.*, js.journeyStatusName
     FROM ShipperRequest sr
     LEFT JOIN JourneyStatus js ON js.journeyStatusId = sr.journeyStatusId
     WHERE sr.shipperRequestUniqueId = ?`,
    [orderUniqueId],
  );
  return rows[0] || null;
};

const getJourneyDecisionCount = async (orderUniqueId) => {
  const [rows] = await pool.query(
    `SELECT COUNT(*) AS total
     FROM JourneyDecisions jd
     JOIN ShipperRequest sr ON sr.shipperRequestId = jd.shipperRequestId
     WHERE sr.shipperRequestUniqueId = ?`,
    [orderUniqueId],
  );
  return rows[0].total;
};

const getCanceledJourneysForOrder = async (orderUniqueId) => {
  const order = await getOrderByUniqueId(orderUniqueId);
  const [rows] = await pool.query(
    `SELECT * FROM CanceledJourneys
     WHERE contextId = ? AND contextType = 'ShipperRequest'`,
    [order.shipperRequestId],
  );
  return rows;
};

const getActiveQueueCountForDriver = async (driverKey, queueDate = dbToday()) => {
  const [rows] = await pool.query(
    `SELECT COUNT(*) AS total
     FROM DriverQueue dq
     JOIN VehicleDriver vd ON vd.vehicleDriverUniqueId = dq.vehicleDriverUniqueId
     JOIN Users u ON u.userUniqueId = vd.driverUserUniqueId
     WHERE u.phoneNumber = ? AND dq.queueDate = ? AND dq.queueDeletedAt IS NULL
       AND dq.status IN (1, 2, 18)`,
    [usersData[driverKey].phoneNumber, queueDate],
  );
  return rows[0].total;
};

// ── Generic API-error helper ───────────────────────────────────────────────────

const expectStatus = async (promise, expectedStatuses, label) => {
  const expected = Array.isArray(expectedStatuses)
    ? expectedStatuses
    : [expectedStatuses];
  // Declare the expectation up-front so logCapture renders a matching 4xx as
  // "🛡 EXPECTED" (a guard working as designed) instead of a backend failure.
  // Callers keep ownership of the pass/fail report — this only labels traffic.
  armExpect(expected, label);
  try {
    const res = await promise;
    if (!expected.includes(res.status)) {
      throw new Error(
        `${label}: expected HTTP ${expected.join("/")}, got ${res.status}`,
      );
    }
    return res;
  } catch (error) {
    if (error.response && expected.includes(error.response.status)) {
      return error.response;
    }
    if (error.response) {
      throw new Error(
        `${label}: expected HTTP ${expected.join("/")}, got ${error.response.status}`,
      );
    }
    throw error;
  } finally {
    disarmExpect();
  }
};

module.exports = {
  superAdminToken,
  adminToken,
  shipperToken,
  shipper2Token,
  driverToken,
  ensureAdminTokens,
  getVehicleTypes,
  registerQueueDrivers,
  registerQueueOrgAdmin,
  ensureShipper,
  ensureShipper2,
  onboardQueueDriver,
  activateQueueDriver,
  createQueueOrganization,
  updateQueueOrganization,
  approveQueueOrganization,
  deleteQueueOrganization,
  getQueueOrganizations,
  checkin,
  checkinWithShipper,
  checkout,
  myPosition,
  getQueueStatus,
  manualCheckin,
  manualCheckinWithShipper,
  overrideEntry,
  removeEntry,
  manualDispatch,
  getEntryHistory,
  buildQueueOrderPayload,
  createQueueOrder,
  createQueueOrderAsShipper2,
  rejectDriverOffer,
  cancelOrder,
  acceptOrder,
  rejectOrderByDriver,
  dbToday,
  resetDriverQueueDay,
  resetDriverJourneyDay,
  sleep,
  waitFor,
  getQueueEntryByDriver,
  getQueueEntryByOrder,
  getLatestOrders,
  getOrderByUniqueId,
  getJourneyDecisionCount,
  getCanceledJourneysForOrder,
  getActiveQueueCountForDriver,
  expectStatus,
};
