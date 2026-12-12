"use strict";

const ServerResponder = require("../Utils/ServerResponder");
const systemUploadsService = require("../Services/SystemUploads.service");

/**
 * GET /api/admin/system/uploads/files
 * Lists every uploaded file as JSON (name, size, mtime and signed view URL).
 */
const listUploadedFiles = async (req, res, next) => {
  try {
    ServerResponder(res, await systemUploadsService.listFiles());
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/admin/system/uploads/files/:filename
 * Streams one uploaded file back as an attachment.
 *
 * The attachment disposition (plus nosniff) is deliberate: user-uploaded HTML
 * or SVG must never execute in the API origin.
 */
const getUploadedFile = async (req, res, next) => {
  try {
    const file = await systemUploadsService.getFile(req.params.filename);

    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.attachment(file.name);

    return res.sendFile(file.filePath, (error) => {
      // sendFile has already started/ended the response in most error cases.
      if (error && !res.headersSent) next(error);
    });
  } catch (error) {
    next(error);
  }
};

/**
 * DELETE /api/admin/system/uploads/files/:filename
 * Deletes one uploaded file.
 */
const deleteUploadedFile = async (req, res, next) => {
  try {
    ServerResponder(
      res,
      await systemUploadsService.deleteFile(req.params.filename),
    );
  } catch (error) {
    next(error);
  }
};

/**
 * DELETE /api/admin/system/uploads/files
 * Deletes every uploaded file. `.gitkeep` and subdirectories are preserved.
 */
const deleteAllUploadedFiles = async (req, res, next) => {
  try {
    ServerResponder(res, await systemUploadsService.deleteAllFiles());
  } catch (error) {
    next(error);
  }
};

module.exports = {
  listUploadedFiles,
  getUploadedFile,
  deleteUploadedFile,
  deleteAllUploadedFiles,
};
