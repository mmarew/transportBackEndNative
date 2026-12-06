"use strict";
const service = require("../Services/CompanyMembership.service");
const ServerResponder = require("../Utils/ServerResponder");
const { executeInTransaction } = require("../Utils/DatabaseTransaction");
const { HTTP_STATUS } = require("../Utils/Constants");

exports.addMember = async (req, res, next) => {
  try {
    let userUniqueId = req.params.userUniqueId;
    if (userUniqueId === "self") {
      userUniqueId = req.user.userUniqueId;
    }
    const result = await executeInTransaction(() =>
      service.addMember({
        ...req.body,
        userUniqueId,
        createdByUserUniqueId: req.user.userUniqueId,
        actor: req.user,
        // Never let a request body opt out of the authorization check.
        systemInitiated: false,
      }),
    );
    ServerResponder(res, result, HTTP_STATUS.CREATED);
  } catch (e) {
    next(e);
  }
};

exports.getMembers = async (req, res, next) => {
  try {
    const user = req.user;
    // Check query instead of params for userUniqueId
    if (req.query.userUniqueId === "self") {
      req.query.userUniqueId = user.userUniqueId;
    }
    ServerResponder(res, await service.getMembers(req.query, req.user));
  } catch (e) {
    next(e);
  }
};

exports.activateMember = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      service.activateMember(
        req.params.membershipUniqueId,
        req.user.userUniqueId,
        req.user,
      ),
    );
    ServerResponder(res, result);
  } catch (e) {
    next(e);
  }
};

exports.deactivateMember = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      service.deactivateMember(
        req.params.membershipUniqueId,
        req.user.userUniqueId,
        req.user,
      ),
    );
    ServerResponder(res, result);
  } catch (e) {
    next(e);
  }
};

exports.updateMember = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      service.updateMember(req.params.membershipUniqueId, req.body, req.user),
    );
    ServerResponder(res, result);
  } catch (e) {
    next(e);
  }
};

exports.deleteMember = async (req, res, next) => {
  try {
    const result = await executeInTransaction(() =>
      service.deleteMember(
        req.params.membershipUniqueId,
        req.user.userUniqueId,
        req.user,
      ),
    );
    ServerResponder(res, result);
  } catch (e) {
    next(e);
  }
};
