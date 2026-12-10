"use strict";

/**
 * Deposit status push notifications.
 *
 * A deposit reaches a terminal state when the gateway webhook settles it, when
 * the reconciler repairs a missed webhook, or when an admin approves/rejects a
 * manual bank transfer (PUT /api/finance/userDeposit/:id). Either way the wallet
 * screen would keep showing the old row until the user refreshed, so this helper
 * pushes a small `deposit_status` event to the owner's live sockets:
 *
 *   { type: "deposit_status", data: { ownerType, ownerUniqueId,
 *     userDepositUniqueId, status } }
 *
 * Only the backend knows the owner (the webhook body carries the deposit id),
 * so target resolution mirrors Utils/Notifications.js:
 * - COMPANY: every active member of the company (company:<digits> keys);
 * - DRIVER:  the driver's own socket (driver:<digits> key).
 *
 * The caller fires this after the DB commit and never awaits it, so a socket
 * hiccup cannot break a payment. Delivery failures are logged at debug level
 * only (no socket is a normal condition, e.g. web client closed).
 */

const { emitMessage } = require("./WsServerResponder");
const { getSocket } = require("./WsConnectionStore");
const { db } = require("../Services/CompanyHelper.service");
const { SocketUserTypes } = require("./SocketUserTypes");
const logger = require("./logger");

const DEPOSIT_STATUS_EVENT = "deposit_status";
const PHONE_PATTERN = /^[0-9]{9,15}$/;

const toDigits = (value) => String(value ?? "").replace(/\D/g, "");

const resolveOwnerPhones = async (ownerType, ownerUniqueId) => {
  if (ownerType === "COMPANY") {
    const [rows] = await db().query(
      `SELECT u.phoneNumber
         FROM CompanyMembership cm
         JOIN Users u ON u.userUniqueId = cm.userUniqueId
        WHERE cm.companyUniqueId = ?
          AND cm.membershipStatus = 'active'
          AND cm.membershipDeletedAt IS NULL`,
      [ownerUniqueId],
    );
    return (rows || []).map((row) => row.phoneNumber);
  }

  const [rows] = await db().query(
    "SELECT phoneNumber FROM Users WHERE userUniqueId = ? LIMIT 1",
    [ownerUniqueId],
  );
  return (rows || []).map((row) => row.phoneNumber);
};

/**
 * @param {Object} params
 * @param {string} params.ownerType - COMPANY or DRIVER.
 * @param {string} params.ownerUniqueId - companyUniqueId or driver userUniqueId.
 * @param {string} params.userDepositUniqueId - the row that changed.
 * @param {string} [params.status] - new depositStatus.
 * @returns {Promise<{ sent: number }>}
 */
const notifyDepositStatusChanged = async ({
  ownerType,
  ownerUniqueId,
  userDepositUniqueId,
  status,
}) => {
  const normalizedOwnerType = String(ownerType || "")
    .trim()
    .toUpperCase();

  if (
    !ownerUniqueId ||
    !userDepositUniqueId ||
    !["COMPANY", "DRIVER"].includes(normalizedOwnerType)
  ) {
    return { sent: 0 };
  }

  const socketUserType =
    normalizedOwnerType === "COMPANY"
      ? SocketUserTypes.COMPANY
      : SocketUserTypes.DRIVER;

  const messageDetails = JSON.stringify({
    type: DEPOSIT_STATUS_EVENT,
    data: {
      ownerType: normalizedOwnerType,
      ownerUniqueId,
      userDepositUniqueId,
      status: status ? String(status).toUpperCase() : undefined,
    },
  });

  let sent = 0;
  const phones = await resolveOwnerPhones(normalizedOwnerType, ownerUniqueId);

  for (const phone of phones) {
    const cleaned = toDigits(phone);
    if (!PHONE_PATTERN.test(cleaned)) {
      continue;
    }
    try {
      const socketId = await getSocket(socketUserType, cleaned);
      if (!socketId) {
        continue;
      }
      emitMessage({
        socketId,
        eventName: DEPOSIT_STATUS_EVENT,
        messageDetails,
      });
      sent += 1;
    } catch (error) {
      logger.debug("Deposit socket delivery skipped", {
        ownerType: normalizedOwnerType,
        userDepositUniqueId,
        error: error.message,
      });
    }
  }

  return { sent };
};

/**
 * Fire-and-forget wrapper: never throws, so callers can use `void`.
 */
const notifyDepositStatusChangedSafely = async (params) => {
  try {
    return await notifyDepositStatusChanged(params);
  } catch (error) {
    logger.warn("Deposit socket notification failed", {
      ownerType: params?.ownerType,
      userDepositUniqueId: params?.userDepositUniqueId,
      error: error?.message || String(error),
    });
    return { sent: 0 };
  }
};

module.exports = {
  DEPOSIT_STATUS_EVENT,
  notifyDepositStatusChanged,
  notifyDepositStatusChangedSafely,
};
