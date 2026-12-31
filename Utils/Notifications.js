// Utils/Notifications.js
//
// Stakeholder notification helpers — how to push live (socket.io) and offline
// (FCM) messages to shipper, company, driver and queue loading place during
// the freight flow. Every helper here returns a Promise and never throws; call
// them AFTER the DB commit (fire-and-forget with .catch(logger.error) so a
// heartbeat hiccup never breaks the REST write).

/**
 * ── Channels at a glance ────────────────────────────────────────────────────
 * Per-user socket   `getSocket("{userType}:{digitsOnlyPhone}") -> socketId`,
 *                   then `emitMessage({socketId, eventName, messageDetails})`.
 *                   Used for a single stakeholder (shipper, company member,
 *                   driver, queue staff). Redis key = userType + digits-only
 *                   phone (see Utils/WsConnectionStore.js, SocketUserTypes).
 * Org room broadcast `io.to(orgRoom(uid)) -> "queueOrg:<queueOrganizationUniqueId>"`
 *                   Any subscribed client of a queue org (drivers + staff).
 * Day room broadcast `io.to(dayRoom(uid, date)) -> "queueOrg:<uid>:<YYYY-MM-DD>"`
 *                   Queue-position changes for a specific queue day.
 * FCM               `sendFCMNotificationToUser({userUniqueId, roleId, ...})`
 *                   Background/killed apps. Pair socket + FCM for the actor
 *                   whose device must wake (e.g. shipper); queue loading place
 *                   events are socket-ONLY (live screens, offline staff poll).
 *
 * Socket user types (Utils/SocketUserTypes.js): driver · shipper · SMSSender ·
 * admin · company · queueOrgAdmin.
 *
 * ── Message envelope (what every client receives) ──────────────────────────
 *   {
 *     "message": "success",
 *     "messageTypes": { "message": "...", "details": "..." },
 *     "notification": { "title": "...", "body": "..." },      // FCM only
 *     "data": { "type": "...", ...any screen payload... }
 *   }
 *
 * ── Company-targeted flow — who hears what (socket / FCM) ───────────────────
 * Batch created (PRs deferred)        : targeted companies ← company_batch_available
 * Company submits bid                 : shipper ← company_bid_submitted;
 *                                       queue org ← company_bid_joined (room+staff)
 * Winning bid accepted                : shipper (FCM+socket); company ←
 *                                       company_bid_accepted; queue org ←
 *                                       company_selected (socket-only)
 * Losing bids                         : company ← company_bid_not_selected
 * Driver assigned                     : driver ← company_driver_assignment
 * Driver confirms (confirmed_by_driver): shipper + company ← company_driver_confirmed;
 *                                       queue loading place ←
 *                                       queue_driver_confirmed_assignment (socket-only)
 * Loading stages (5/6/7)              : queue org ← notifyQueueOrgOfLoadingStage
 *                                       (room + staff, socket-only)
 *
 * Helpers here target shipper / company / admin / driver one-at-a-time.
 * See Utils/QueueSocket.js for queue-org room + staff helpers. Message type
 * metadata lives in Utils/MessageTypes.js; FCM lives in
 * Services/Firebase.service.js (sendFCMNotificationToUser).
 */
const { emitMessage } = require("./WsServerResponder");
const { getSocket, getAllSockets } = require("./WsConnectionStore");
const logger = require("./logger");
const AppError = require("./AppError");
const { db } = require("../Services/CompanyHelper.service");
const { journeyStatusMap } = require("./ListOfSeedData");
const { SocketUserTypes } = require("./SocketUserTypes");
const { notifyQueueOrgAdmins } = require("./QueueSocket");
const messageTypes = require("./MessageTypes");
const { sendTrackingStatusEmail } = require("./CustomerEmailNotifications");

// Regular expression to validate phone numbers (only digits, between 9 and 15 digits)
const phoneNumberRegex = /^[0-9]{9,15}$/;

// The socket envelope has always carried only the human-readable copy
// (`messageTypes.message`), never the canonical key from MessageTypes. Clients
// were therefore forced to string-match on prose, which silently broke whenever
// the copy changed — and failed outright for a few events whose prose the client
// never matched at all. Build a reverse index from the very object the emitters
// already reference and stamp the stable key onto the envelope.
//
// Prose is not unique: "Your bid was not selected" is shared by
// `company_bid_not_selected` and `driver_bid_not_selected`. Resolution is
// therefore scoped by recipient prefix so a company socket never receives (and
// never keys on) the driver's variant.
const messageTypeKeysByProse = new Map();
for (const [key, value] of Object.entries(messageTypes)) {
  const prose = value && value.message;
  if (!prose) continue;
  const bucket = messageTypeKeysByProse.get(prose);
  if (bucket) bucket.push(key);
  else messageTypeKeysByProse.set(prose, [key]);
}

const resolveMessageTypeKey = (prose, keyPrefix) => {
  const keys = messageTypeKeysByProse.get(prose);
  if (!keys || keys.length === 0) return undefined;
  if (keys.length === 1) return keys[0];
  const scoped = keyPrefix ? keys.find((k) => k.startsWith(keyPrefix)) : undefined;
  return scoped || keys[0];
};

// Additive: the envelope keeps `messageTypes`, `message` and `data` untouched,
// so existing consumers that match on prose keep working.
const withMessageTypeKey = (message, keyPrefix) => {
  if (!message || typeof message !== "object") return message;
  if (typeof message.type === "string" && message.type) return message;
  const key = resolveMessageTypeKey(message.messageTypes?.message, keyPrefix);
  return key ? { ...message, type: key } : message;
};

// Canonical MessageTypes key per journey status, so a caller that does not hand
// us a bespoke envelope still produces a client-keyable one (the `type` stamp
// above resolves from `messageTypes.message`).
const JOURNEY_STATUS_MESSAGE_KEYS = {
  [journeyStatusMap.journeyStarted]: "driver_started_journey",
  [journeyStatusMap.journeyCompleted]: "driver_completed_journey",
};

/**
 * Always return a well-formed socket envelope.
 *
 * Callers pass `message` in three different shapes — a full envelope (object),
 * a bare success STRING (loading.service.js), or nothing at all (start/complete
 * .service.js, which relied on the `message = null` default). The senders
 * dereference it unguarded, so the null case threw
 * "Cannot read properties of null (reading 'messageTypes')" and silently cost
 * the driver and shipper their live journey update: `lane()` swallows the
 * rejection, so the journey still completed while both apps sat stale.
 *
 * Normalise all three into the documented envelope
 * ({ message, messageTypes: { message, details }, data }) using the canonical
 * MessageTypes entry for the status, keeping any caller-supplied object as-is.
 */
const buildJourneyStatusMessage = ({ message, journeyStatusId, envelope }) => {
  const key = JOURNEY_STATUS_MESSAGE_KEYS[journeyStatusId];
  const canonical = key ? messageTypes[key] : null;

  // A caller-supplied envelope is already in the right shape.
  if (message && typeof message === "object") {
    return { ...canonical, ...message };
  }

  const text = typeof message === "string" && message ? message : null;
  return {
    message: "success",
    messageTypes: canonical || { message: text || "success", details: text || "" },
    data: envelope,
  };
};

// Clean phone number by removing non-digit characters
const cleanPhoneNumber = (phoneNumber) => {
  return phoneNumber?.replace(/\D/g, "");
};

// 🔔 Notify a specific driver by phone number
const sendSocketIONotificationToDriver = async ({
  message,
  phoneNumber,
  eventName,
  userType = SocketUserTypes.DRIVER,
}) => {
  const cleanedPhoneNumber = cleanPhoneNumber(phoneNumber);
  if (!cleanedPhoneNumber || !phoneNumberRegex.test(cleanedPhoneNumber)) {
    logger.warn("Skipping driver notification: invalid or missing phone number", {
      phoneNumber: cleanedPhoneNumber,
    });
    return {
      status: "error",
      message: "Invalid phone number format",
      skipped: true,
    };
  }

  try {
    // Defensive: this used to throw "Cannot read properties of null (reading
    // 'messageTypes')" and, because lane() swallows rejections, the driver
    // silently missed the update. A missing envelope is a caller bug, not a
    // reason to lose the notification outright.
    if (!message || typeof message !== "object") {
      logger.warn("Skipping driver notification: message envelope missing", {
        phoneNumber: cleanedPhoneNumber,
      });
      return {
        status: "error",
        message: "Message envelope missing",
        skipped: true,
      };
    }

    logger.debug("@sendSocketIONotificationToDriver", {
      messageTypes: message.messageTypes,
      phoneNumber,
    });

    const socketId = await getSocket(userType, cleanedPhoneNumber);
    if (!socketId) {
      logger.warn("No active driver socket found for notification", {
        phoneNumber: cleanedPhoneNumber,
      });
      return {
        status: "success",
        message: "success",
        data: "Notification skipped: Driver offline",
      };
    }

    const res = await emitMessage({
      eventName: eventName || "messages",
      messageDetails: JSON.stringify(message),
      socketId,
    });

    if (res.status === "success" || res.message === "success") {
      return { status: "success", data: "Message sent to driver" };
    } else {
      logger.error("Failed to send message to driver", { res });
      return { status: "error", message: "Failed to send message to driver" };
    }
  } catch (error) {
    logger.warn("Error sending notification to driver", {
      error: error.message,
      stack: error.stack,
    });
    return {
      status: "error",
      message: "Request can't be sent to driver",
    };
  }
};

// 🔔 Notify a specific shipper by phone number
const sendSocketIONotificationToShipper = async ({
  message,
  phoneNumber,
  eventName,
  userType = SocketUserTypes.SHIPPER,
}) => {
  const cleanedPhoneNumber = cleanPhoneNumber(phoneNumber);
  if (!cleanedPhoneNumber || !phoneNumberRegex.test(cleanedPhoneNumber)) {
    logger.warn("Skipping shipper notification: invalid or missing phone number", {
      phoneNumber: cleanedPhoneNumber,
    });
    return {
      status: "error",
      message: "Invalid phone number format",
      skipped: true,
    };
  }

  try {
    logger.debug("@sendSocketIONotificationToShipper", {
      phoneNumber,
      eventName: eventName || "messages",
    });
    const socketId = await getSocket(userType, cleanedPhoneNumber);
    if (!socketId) {
      logger.warn("No active shipper socket found for notification", {
        phoneNumber: cleanedPhoneNumber,
      });
      return {
        status: "success",
        message: "success",
        data: "Notification skipped: Shipper offline",
      };
    }
    logger.debug("@sendSocketIONotificationToShipper: found socket, emitting", {
      socketId,
      phoneNumber: cleanedPhoneNumber,
    });
    const res = await emitMessage({
      eventName: eventName || "messages",
      messageDetails: JSON.stringify(withMessageTypeKey(message, "shipper_")),
      socketId,
    });

    if (res.status === "success" || res.message === "success") {
      return { status: "success", data: "Message sent to shipper" };
    } else {
      logger.error("Failed to send message to shipper", { res });
      return {
        status: "error",
        message: "Failed to send message to shipper",
      };
    }
  } catch (error) {
    logger.warn("Error sending notification to shipper", {
      error: error.message,
      stack: error.stack,
    });
    return {
      status: "error",
      message: "Message can't be sent to shipper",
    };
  }
};

const sendSocketIONotificationToAdmin = async ({ message, eventName }) => {
  try {
    // Resolve admin socket ids from the connection store (in-memory first,
    // Redis only as a secondary source). Avoids `redis.keys(...)` which scans
    // the whole Upstash keyspace and counts every key against the daily quota.
    const matches = await getAllSockets();

    if (!matches || matches.length === 0) {
      logger.warn("No admin sockets connected for admin notification");
      return { status: "error", message: "No admin sockets connected" };
    }

    const keys = matches
      .filter(
        ({ key, socketId }) =>
          key.startsWith(`${SocketUserTypes.ADMIN}:`) && socketId,
      )
      .map(({ key, socketId }) => ({ key, socketId }));

    const successList = [];
    const errorList = [];

    for (const { socketId } of keys) {

      if (!socketId) {
        continue;
      }

      try {
        const res = await emitMessage({
          eventName: eventName || "messages",
          messageDetails: JSON.stringify(withMessageTypeKey(message)),
          socketId,
        });

        if (res.status === "success" || res.message === "success") {
          successList.push({
            socketId,
            status: "success",
            detail: "Message sent to admin",
          });
        } else {
          errorList.push({
            socketId,
            status: "error",
            detail: "Failed to send message to admin",
          });
        }
      } catch (err) {
        logger.error("Exception while sending to admin", {
          socketId,
          error: err.message,
          stack: err.stack,
        });
        errorList.push({
          socketId,
          status: "error",
          detail: "Exception while sending to admin",
        });
      }
    }

    if (successList.length === 0) {
      logger.warn("No admin message was sent", { errorList });
      return { status: "error", message: "No admin message was sent" };
    }

    return {
      status: "success",
    };
  } catch (error) {
    logger.error("Internal error sending notifications", {
      error: error.message,
      stack: error.stack,
    });
    return {
      status: "error",
      message: "Internal error sending notifications",
    };
  }
};

// 🔔 Notify company admin(s) via WebSocket
const sendSocketIONotificationToCompany = async ({
  companyUniqueId,
  phoneNumber,
  message,
  eventName,
  userType = SocketUserTypes.COMPANY,
}) => {
  try {
    const targets = [];

    if (phoneNumber) {
      targets.push(phoneNumber);
    } else if (companyUniqueId) {
      const [members] = await db().query(
        `SELECT u.phoneNumber
         FROM CompanyMembership cm
         JOIN Users u ON cm.userUniqueId = u.userUniqueId
         WHERE cm.companyUniqueId = ?
           AND cm.membershipStatus = 'active'
           AND cm.membershipDeletedAt IS NULL`,
        [companyUniqueId],
      );
      if (members && members.length > 0) {
        targets.push(...members.map((m) => m.phoneNumber));
      }
    }

    if (targets.length === 0) {
      logger.debug("No targets found for company notification", {
        companyUniqueId,
        phoneNumber,
      });
      return { status: "success", data: "No targets to notify" };
    }

    const results = [];
    for (const targetPhone of targets) {
      try {
        const cleaned = cleanPhoneNumber(targetPhone);
        if (!phoneNumberRegex.test(cleaned)) continue;

        const socketId = await getSocket(userType, cleaned);
        if (!socketId) continue;

        const res = await emitMessage({
          eventName: eventName || "messages",
          messageDetails: JSON.stringify(withMessageTypeKey(message, "company_")),
          socketId,
        });

        if (res.status === "success" || res.message === "success") {
          results.push({ status: "success", phoneNumber: cleaned });
        }
      } catch (err) {
        logger.error("Error sending to company member", {
          phoneNumber: targetPhone,
          error: err.message,
        });
      }
    }

    return { status: "success", data: results };
  } catch (error) {
    logger.error("Error sending notification to company members", {
      companyUniqueId,
      error: error.message,
    });
    return { status: "error", message: error.message };
  }
};

/**
 * 🔔 Broadcast a journeyStatusId change (the 3 → 9 window) to every stakeholder
 * of the SAME journey page in real time:
 *
 *   • Shipper owner of the goods    — targeted per-user socket push
 *   • Transport company room        — ALL active company members (role-agnostic),
 *                                     matching decision #1 (whole company room).
 *                                     ONLY when this journey is genuinely held by
 *                                     that company (caller resolves the winning
 *                                     bid's company — a company not in the bid is
 *                                     NEVER paged, per stakeholder-involvement).
 *   • Queue loading-place staff     — org room broadcast + per-member admin push
 *                                     for the WHOLE journey, not just pre-loading.
 *                                     ONLY for a real queue order (caller resolves
 *                                     the batch → queueOrganizationUniqueId link;
 *                                     a non-queue order is NEVER paged).
 *   • Assigned driver               — targeted per-user socket push
 *
 * INVOLVEMENT RULE (enforced at every call-site): notifyQueueOrgAdmins is given
 * a queueOrganizationUniqueId ONLY when the order's batch header actually links
 * a queue org (same "Not a queue-org job → skipped" contract); the company room
 * is given a companyUniqueId ONLY when that company holds the journey's bid.
 * No id → lane silently skipped → a stakeholder with no stake never hears it.
 *
 * Fire-and-forget, AFTER the DB commit; never throws. Each helper below is the
 * canonical per-channel funnel reused by the 7 driver/bid mutation endpoints.
 */
const broadcastJourneyStatusChanged = async ({
  journeyUniqueId,
  journeyStatusId,
  journeyUniqueUniqueId,
  shipperPhoneNumber,
  shipperRequestUniqueId,
  driverPhoneNumber,
  companyUniqueId,
  eventName = "messages",
  message = null,
  data = null,
}) => {
  const results = [];
  const envelope = { journeyUniqueId, journeyStatusId, data };
  // Never forward the raw `message` argument to the senders: it defaults to null
  // and two of the three callers omit it. See buildJourneyStatusMessage.
  const journeyStatusMessage = buildJourneyStatusMessage({
    message,
    journeyStatusId,
    envelope,
  });

  const lane = (label, fn) =>
    fn()
      .then((r) => results.push({ lane: label, status: r.status, detail: r.message }))
      .catch((err) => {
        logger.error(`journey-status broadcast failed (${label})`, {
          error: err.message,
          stack: err.stack,
          journeyUniqueId,
          journeyStatusId,
        });
        results.push({ lane: label, status: "error", detail: err.message });
      });

  // Resolve the queue loading place ONLY when the journey is actually a queue
  // order (org lives on the batch header, the canonical link — same join the
  // rest of the codebase uses, see Utils/QueueSocket.js notifyQueueOrgOfLoadingStage).
  // Not a queue order → queue staff must NOT be paged (skip-lane by design).
  let queueOrganizationUniqueId = null;
  if (shipperRequestUniqueId) {
    try {
      const [rows] = await db().query(
        `SELECT srb.queueOrganizationUniqueId
         FROM ShipperRequest sr
         JOIN ShipperRequestBatch srb
           ON srb.shipperRequestBatchUniqueId = sr.shipperRequestBatchUniqueId
         WHERE sr.shipperRequestUniqueId = ?
           AND sr.shipperRequestDeletedAt IS NULL
         LIMIT 1`,
        [shipperRequestUniqueId],
      );
      queueOrganizationUniqueId = rows[0]?.queueOrganizationUniqueId || null;
    } catch (resolveError) {
      logger.error("journey-status broadcast: queue-org resolve failed", {
        error: resolveError.message,
        stack: resolveError.stack,
        shipperRequestUniqueId,
        journeyUniqueId,
      });
    }
  }

  if (driverPhoneNumber) {
    await lane("driver", () =>
      sendSocketIONotificationToDriver({
        message: journeyStatusMessage,
        phoneNumber: driverPhoneNumber,
        eventName,
      }),
    );
  }
  if (shipperPhoneNumber) {
    await lane("shipper", () =>
      sendSocketIONotificationToShipper({
        message: journeyStatusMessage,
        phoneNumber: shipperPhoneNumber,
        eventName,
      }),
    );
  }
  if (companyUniqueId) {
    // Transport company lane — only when the company is genuinely part of this
    // journey (caller passes the bid-winning company's id, or omits it when the
    // journey has no company involvement). Skipping here = never page a company
    // that has no stake in this journey's bid.
    await lane("company", () =>
      sendSocketIONotificationToCompany({
        message: journeyStatusMessage,
        companyUniqueId,
        eventName,
      }),
    );
  }
  if (queueOrganizationUniqueId) {
    await lane("queueOrg", () =>
      notifyQueueOrgAdmins({
        queueOrganizationUniqueId,
        eventName,
        messageType: "journey_status_changed",
        message: JSON.stringify(envelope),
      }),
    );
  }

  // Offline customer tracking email — intentionally not awaited so SMTP latency
  // never slows down the socket/fan-out lanes. Skips placeholder addresses and
  // non-milestone statuses inside CustomerEmailNotifications.
  if (shipperRequestUniqueId && journeyUniqueId && journeyStatusId) {
    lane("shipperEmail", () =>
      sendTrackingStatusEmail({
        shipperRequestUniqueId,
        journeyUniqueId,
        journeyStatusId,
        message: journeyStatusMessage?.messageTypes?.message || null,
      }),
    );
  }

  return { status: "success", data: results };
};

module.exports = {
  sendSocketIONotificationToAdmin,
  sendSocketIONotificationToDriver,
  sendSocketIONotificationToShipper,
  sendSocketIONotificationToCompany,
  broadcastJourneyStatusChanged,
};
