"use strict";

module.exports = {
  ...require("./taxProfile.service"),
  ...require("./taxRate.service"),
  ...require("./receipt.service"),
};
