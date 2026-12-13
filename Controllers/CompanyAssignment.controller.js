"use strict";
const service = require("../Services/CompanyAssignment");
const ServerResponder = require("../Utils/ServerResponder");
const { executeInTransaction } = require("../Utils/DatabaseTransaction");
const { HTTP_STATUS } = require("../Utils/Constants");

exports.createAssignment = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      service.createAssignment({
        ...req.body,
        createdByUserUniqueId: req.user.userUniqueId,
        // Full user (userUniqueId + roleId) — assertCompanyAccess needs roleId to
        // let platform admins through instead of 403ing them on membership.
        user: req.user,
      }),
    );
    ServerResponder(res, result, HTTP_STATUS.CREATED);
  } catch (e) {
    next(e);
  }
};

exports.createBulkAssignments = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      service.createBulkAssignments({
        ...req.body,
        createdByUserUniqueId: req.user.userUniqueId,
        user: req.user,
      }),
    );
    ServerResponder(res, result, HTTP_STATUS.CREATED);
  } catch (e) {
    next(e);
  }
};

exports.autoAssignBatch = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      service.autoAssignBatch({
        ...req.body,
        createdByUserUniqueId: req.user.userUniqueId,
        user: req.user,
      }),
    );
    ServerResponder(res, result, HTTP_STATUS.CREATED);
  } catch (e) {
    next(e);
  }
};

exports.getAssignments = async (req, res, next) => {
  try {
    ServerResponder(
      res,
      await service.getAssignments({ ...req.query, user: req.user }),
    );
  } catch (e) {
    next(e);
  }
};

exports.getDriverExitAssignments = async (req, res, next) => {
  try {
    ServerResponder(
      res,
      await service.getDriverExitAssignments({ ...req.query, user: req.user }),
    );
  } catch (e) {
    next(e);
  }
};

exports.getAssignmentCounts = async (req, res, next) => {
  try {
    ServerResponder(
      res,
      await service.getAssignmentCounts({ ...req.query, user: req.user }),
    );
  } catch (e) {
    next(e);
  }
};

exports.updateAssignmentStatus = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      service.updateAssignmentStatus(
        req.params.assignmentUniqueId,
        req.body.assignmentStatus,
        req.user.userUniqueId,
        req.body,
      ),
    );
    ServerResponder(res, result);
  } catch (e) {
    next(e);
  }
};

exports.deleteAssignment = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      service.deleteAssignment(
        req.params.assignmentUniqueId,
        // Full user (userUniqueId + roleId) — the service runs
        // assertCompanyAccess so a member of another company cannot recall
        // this assignment, and platform admins pass through.
        req.user,
      ),
    );
    ServerResponder(res, result);
  } catch (e) {
    next(e);
  }
};

exports.replaceAssignment = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      service.replaceAssignment({
        assignmentUniqueId: req.params.assignmentUniqueId,
        vehicleUniqueId: req.body.vehicleUniqueId,
        driverUserUniqueId: req.body.driverUserUniqueId,
        createdByUserUniqueId: req.user.userUniqueId,
        user: req.user,
      }),
    );
    ServerResponder(res, result, HTTP_STATUS.CREATED);
  } catch (e) {
    next(e);
  }
};

exports.getAssignmentAvailability = async (req, res, next) => {
  try {
    ServerResponder(
      res,
      await service.getAssignmentAvailability({
        ...req.query,
        user: req.user,
      }),
    );
  } catch (e) {
    next(e);
  }
};

exports.markDriverExitAsSeen = async (req, res, next) => {
  try {
    const result = await service.markDriverExitAsSeen({
      assignmentUniqueId: req.params.assignmentUniqueId,
      userUniqueId: req.user.userUniqueId,
    });
    ServerResponder(res, result);
  } catch (e) {
    next(e);
  }
};

exports.markAllDriverExitAsSeen = async (req, res, next) => {
  try {
    const result = await service.markAllDriverExitAsSeen({
      userUniqueId: req.user.userUniqueId,
      companyBidRequestUniqueId: req.body?.companyBidRequestUniqueId,
    });
    ServerResponder(res, result);
  } catch (e) {
    next(e);
  }
};
