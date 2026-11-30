"use strict";

process.env.DOTENV_CONFIG_QUIET = "true";
require("dotenv").config();

process.env.NODE_ENV = process.env.NODE_ENV || "test";
