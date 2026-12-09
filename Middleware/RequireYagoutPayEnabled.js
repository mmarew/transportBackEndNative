"use strict";

const AppError = require("../Utils/AppError");
const Config = require("../Utils/Config");

/**
 * YagoutPay is switched off for now: SantimPay is the only live deposit rail.
 * The gateway code stays in the tree, but its routes stay closed until
 * YAGOUTPAY_ENABLED=true. Closing the routes (instead of only leaving the keys
 * empty) means no caller can create a pending deposit that can never settle.
 */
function requireYagoutPayEnabled(req, res, next) {
  if (Config.YAGOUTPAY.ENABLED) {
    return next();
  }
  return next(new AppError("YagoutPay is disabled", AppError.NOT_FOUND));
}

module.exports = { requireYagoutPayEnabled };
