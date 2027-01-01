"use strict";

const disputeService = require("../Services/UserDelinquencyDispute.service");
const ServerResponder = require("../Utils/ServerResponder");
const AppError = require("../Utils/AppError");
const { usersRoles } = require("../Utils/ListOfSeedData");
const { pool } = require("../Middleware/Database.config");
const { executeInTransaction } = require("../Utils/DatabaseTransaction");

const isPlatformAdmin = (user) =>
  [usersRoles.adminRoleId, usersRoles.supperAdminRoleId].includes(
    Number(user?.roleId),
  );

const assertDisputeOwnerOrAdmin = async (
  userDelinquencyResponseUniqueId,
  user,
) => {
  if (isPlatformAdmin(user)) return;
  const [[row]] = await pool.query(
    `SELECT ud.userUniqueId
     FROM UserDelinquencyResponse udr
     JOIN UserDelinquency ud ON ud.userDelinquencyUniqueId = udr.userDelinquencyUniqueId
     WHERE udr.userDelinquencyResponseUniqueId = ?
       AND udr.userDelinquencyResponseDeletedAt IS NULL
     LIMIT 1`,
    [userDelinquencyResponseUniqueId],
  );
  if (!row || row.userUniqueId !== user?.userUniqueId) {
    throw new AppError("Access denied", AppError.FORBIDDEN);
  }
};

// POST /api/user/delinquency-response/response
const createDelinquencyResponse = async (req, res, next) => {
  try {
    const result = await executeInTransaction(async () =>
      disputeService.createDelinquencyResponse({
        ...req.body,
        createdBy: req.user.userUniqueId,
      }),
    );
    ServerResponder(res, result);
  } catch (error) { next(error); }
};

// GET /api/user/delinquency-response/response
const getDelinquencyResponses = async (req, res, next) => {
  try {
    const query = { ...req.query };
    if (!isPlatformAdmin(req?.user)) {
      if (query.userUniqueId && query.userUniqueId !== req?.user?.userUniqueId) {
        throw new AppError("Access denied", AppError.FORBIDDEN);
      }
      query.userUniqueId = req?.user?.userUniqueId;
    }
    const result = await disputeService.getDelinquencyResponses(query);
    ServerResponder(res, result);
  } catch (error) { next(error); }
};

// PUT /:userDelinquencyResponseUniqueId
const updateDelinquencyResponses = async (req, res, next) => {
  try {
    await assertDisputeOwnerOrAdmin(
      req.params.userDelinquencyResponseUniqueId,
      req.user,
    );
    const result = await executeInTransaction(async () =>
      disputeService.updateDelinquencyResponse({
        userDelinquencyResponseUniqueId: req.params.userDelinquencyResponseUniqueId,
        userDelinquencyResponse: req.body.userDelinquencyResponse,
        updatedBy: req.user.userUniqueId,
      }),
    );
    ServerResponder(res, result);
  } catch (error) { next(error); }
};

// DELETE /:userDelinquencyResponseUniqueId
const deleteDelinquencyResponses = async (req, res, next) => {
  try {
    await assertDisputeOwnerOrAdmin(
      req.params.userDelinquencyResponseUniqueId,
      req.user,
    );
    const result = await executeInTransaction(async () =>
      disputeService.deleteDelinquencyResponse({
        userDelinquencyResponseUniqueId: req.params.userDelinquencyResponseUniqueId,
        deletedBy: req.user.userUniqueId,
      }),
    );
    ServerResponder(res, result);
  } catch (error) { next(error); }
};

module.exports = {
  createDelinquencyResponse,
  getDelinquencyResponses,
  updateDelinquencyResponses,
  deleteDelinquencyResponses,
};
