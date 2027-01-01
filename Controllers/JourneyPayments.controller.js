const journeyPaymentsService = require("../Services/JourneyPayments.service");
const ServerResponder = require("../Utils/ServerResponder");
const { usersRoles } = require("../Utils/ListOfSeedData");
const { executeInTransaction } = require("../Utils/DatabaseTransaction");

// Create a new journey payment
exports.createJourneyPayment = async (req, res, next) => {
  try {
    const {
      journeyDecisionUniqueId,
      amount,
      paymentMethodUniqueId,
      paymentStatusUniqueId,
    } = req.body;

    const result = await executeInTransaction(async () => {
      return await journeyPaymentsService.createJourneyPayment({
        journeyDecisionUniqueId,
        amount,
        paymentMethodUniqueId,
        paymentStatusUniqueId,
        user: req.user,
      });
    });

    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};


const isPlatformAdmin = (user) =>
  [usersRoles.adminRoleId, usersRoles.supperAdminRoleId].includes(
    Number(user?.roleId),
  );

// Get all journey payments with pagination and filtering
exports.getAllJourneyPayments = async (req, res, next) => {
  try {
    const {
      page,
      limit,
      sortBy,
      sortOrder,
      journeyDecisionUniqueId,
      paymentMethodUniqueId,
      paymentStatusUniqueId,
      amountMin,
      amountMax,
      paymentTimeFrom,
      paymentTimeTo,
      driverUniqueId: requestedDriverUniqueId,
      shipperUniqueId: requestedShipperUniqueId,
    } = req.query;

    const isAdmin = isPlatformAdmin(req?.user);
    const driverUniqueId = isAdmin ? requestedDriverUniqueId : undefined;
    const shipperUniqueId = isAdmin ? requestedShipperUniqueId : undefined;
    const viewerUniqueId = isAdmin ? undefined : req?.user?.userUniqueId;

    const result = await journeyPaymentsService.getAllJourneyPayments({
      page,
      limit,
      sortBy,
      sortOrder,
      journeyDecisionUniqueId,
      paymentMethodUniqueId,
      paymentStatusUniqueId,
      amountMin,
      amountMax,
      paymentTimeFrom,
      paymentTimeTo,
      driverUniqueId,
      shipperUniqueId,
      viewerUniqueId,
    });

    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

// Get a specific journey payment by ID
exports.getJourneyPaymentById = async (req, res, next) => {
  try {
    const { paymentUniqueId } = req.params;

    const result =
      await journeyPaymentsService.getJourneyPaymentById(paymentUniqueId);

    if (!isPlatformAdmin(req?.user) && result?.data) {
      const { pool } = require("../Middleware/Database.config");
      const [[owner]] = await pool.query(
        `SELECT dr.userUniqueId AS driverUserUniqueId,
                sr.userUniqueId AS shipperUserUniqueId
         FROM JourneyDecisions jd
         JOIN DriverRequest dr ON dr.driverRequestId = jd.driverRequestId
         JOIN ShipperRequest sr ON sr.shipperRequestId = jd.shipperRequestId
         WHERE jd.journeyDecisionUniqueId = ?
         LIMIT 1`,
        [result.data.journeyDecisionUniqueId],
      );
      const callerId = req?.user?.userUniqueId;
      if (
        !owner ||
        (owner.driverUserUniqueId !== callerId &&
          owner.shipperUserUniqueId !== callerId)
      ) {
        const AppError = require("../Utils/AppError");
        throw new AppError("Access denied", AppError.FORBIDDEN);
      }
    }

    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

// Update a specific journey payment by ID
exports.updateJourneyPayment = async (req, res, next) => {
  try {
    const { paymentUniqueId } = req.params;
    const { amount, paymentMethodUniqueId, paymentStatusUniqueId } = req.body;

    const result = await executeInTransaction(async () => {
      return await journeyPaymentsService.updateJourneyPayment({
        paymentUniqueId,
        amount,
        paymentMethodUniqueId,
        paymentStatusUniqueId,
        user: req.user,
      });
    });

    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};

// Delete a specific journey payment by ID
exports.deleteJourneyPayment = async (req, res, next) => {
  try {
    const { paymentUniqueId } = req.params;

    const result = await executeInTransaction(async () => {
      return await journeyPaymentsService.deleteJourneyPayment(paymentUniqueId);
    });

    ServerResponder(res, result);
  } catch (error) {
    next(error);
  }
};
