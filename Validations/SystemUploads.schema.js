"use strict";

const Joi = require("joi");
const { DOMAIN } = require("../Utils/Constants");

// Filenames in the uploads folder are flat: no path separators, traversal
// segments or NUL bytes. The service re-validates before touching the disk.
exports.uploadFilenameParams = Joi.object({
  filename: Joi.string()
    .min(1)
    .max(DOMAIN.MAX_VARCHAR_LENGTH)
    .pattern(/^[^/\\\0]+$/)
    .required(),
}).unknown(true);
