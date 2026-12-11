"use strict";



// import uuidv4
// import uuidv4


const services = require("../../Services/User.service");
const AppError = require("../../Utils/AppError");

const ServerResponder = require("../../Utils/ServerResponder");









//in create user fullname must be existe for driver roles.


const getUserByFilterDetailed = async (req, res, next) => {
  try {
    const userUniqueId = req?.query?.userUniqueId;
    if (userUniqueId === "self") {
      req.query.userUniqueId = req?.user?.userUniqueId;
    }

    // Accept filters via query string, and optional pagination
    const filters = req.query || {};

    // Reject wildcard characters in free-text search filters.
    const wildcardFields = ["search", "fullName", "email", "phoneNumber"];
    for (const field of wildcardFields) {
      const value = filters[field];
      const values = Array.isArray(value) ? value : [value];
      for (const item of values) {
        if (typeof item === "string" && /[*%_]/.test(item)) {
          return next(
            new AppError(
              `${field} must not contain wildcard characters (*, %, _)`,
              AppError.BAD_REQUEST,
            ),
          );
        }
      }
    }

    const page = req.query.page || 1;
    const limit = req.query.limit || PAGINATION.DEFAULT_PAGE_SIZE;
    // include role/status information by default (do not expect includeRoles from client)
    const response = await services.getUserByFilterDetailed(filters, page, limit);
    ServerResponder(res, response);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getUserByFilterDetailed
};

const { getUserHistory } = require("../../Utils/UserProfileHistory");
const { PAGINATION } = require("../../Utils/Constants");

const getUserProfileHistory = async (req, res, next) => {
  try {
    const { userUniqueId } = req.params;
    const { page, limit, fieldName, source } = req.query;
    const result = await getUserHistory(userUniqueId, {
      page,
      limit,
      fieldName,
      source,
    });
    res.json(result);
  } catch (e) {
    next(e);
  }
};

module.exports.getUserProfileHistory = getUserProfileHistory;
