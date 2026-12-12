"use strict";

/* eslint-disable security/detect-non-literal-fs-filename -- every filesystem
   path below is validated and confined to the configured uploads root. */

/**
 * Local uploads-folder management.
 *
 * Uploaded files are written flat into `<projectRoot>/uploads/` (see
 * Utils/FTPHandler.js). This service lists them, opens one for download and
 * deletes one or all of them. Every operation is confined to the uploads root:
 * path separators, `..`, NUL bytes, symlinks and the protected `.gitkeep`
 * marker are rejected so a filename can never escape the folder.
 *
 * Route access is admin-only (see Routes/Admin.routes.js).
 */

const fs = require("fs");
const fsp = fs.promises;
const path = require("path");
const logger = require("../Utils/logger");
const AppError = require("../Utils/AppError");
const { DOMAIN } = require("../Utils/Constants");
const { resolveDocumentUrl } = require("../Utils/FTPHandler");

const DEFAULT_UPLOADS_DIR = path.join(__dirname, "..", "uploads");

// Keep the folder present in git, but never list, download or delete it.
const PROTECTED_FILENAMES = new Set([".gitkeep"]);
const MAX_FILENAME_LENGTH = 255;
const CONTROL_CODE_MAX = 0x1f;
const CONTROL_CODE_DELETE = 0x7f;

const hasControlCharacters = (value) =>
  Array.from(value).some((character) => {
    const code = character.codePointAt(0);
    return code <= CONTROL_CODE_MAX || code === CONTROL_CODE_DELETE;
  });

const formatBytes = (bytes) => {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return "0 KB";
  const KB = 1024;
  if (value < KB) return `${value} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let size = value / KB;
  let unitIndex = 0;
  while (size >= KB && unitIndex < units.length - 1) {
    size /= KB;
    unitIndex += 1;
  }
  return `${size.toFixed(DOMAIN.DECIMAL_PLACES)} ${units[unitIndex]}`;
};

/**
 * Builds an uploads service bound to one directory. The default instance uses
 * the real uploads folder; tests can pass a temporary directory.
 */
const createSystemUploadsService = ({
  uploadsDir = DEFAULT_UPLOADS_DIR,
} = {}) => {
  const rootDir = path.resolve(uploadsDir);

  const ensureRootDir = async () => {
    await fsp.mkdir(rootDir, { recursive: true });
  };

  /**
   * Validates a client-supplied filename and returns the original value.
   * Throws 400 for anything that is not a single, plain filename.
   */
  const assertSafeFilename = (filename) => {
    if (typeof filename !== "string") {
      throw new AppError("A file name is required", AppError.BAD_REQUEST);
    }
    if (
      filename.length === 0 ||
      filename.length > MAX_FILENAME_LENGTH ||
      filename !== filename.trim()
    ) {
      throw new AppError("Invalid file name", AppError.BAD_REQUEST);
    }
    if (
      hasControlCharacters(filename) ||
      filename.includes("/") ||
      filename.includes("\\") ||
      filename === "." ||
      filename === ".."
    ) {
      throw new AppError("Invalid file name", AppError.BAD_REQUEST);
    }
    if (PROTECTED_FILENAMES.has(filename)) {
      throw new AppError("This file cannot be accessed", AppError.FORBIDDEN);
    }

    const resolvedPath = path.resolve(rootDir, filename);
    if (path.dirname(resolvedPath) !== rootDir) {
      throw new AppError("Invalid file name", AppError.BAD_REQUEST);
    }
    return filename;
  };

  const toFileInfo = (filename, stats) => ({
    name: filename,
    sizeBytes: stats.size,
    sizeLabel: formatBytes(stats.size),
    modifiedAt: stats.mtime.toISOString(),
    url: resolveDocumentUrl(`/uploads/${filename}`),
  });

  /** Lists every regular file directly inside the uploads folder. */
  const listFiles = async () => {
    await ensureRootDir();
    const entries = await fsp.readdir(rootDir, { withFileTypes: true });
    const files = [];

    for (const entry of entries) {
      if (!entry.isFile() || PROTECTED_FILENAMES.has(entry.name)) continue;
      try {
        const stats = await fsp.lstat(path.join(rootDir, entry.name));
        // Never follow a symlink out of the uploads folder.
        if (!stats.isFile() || stats.isSymbolicLink()) continue;
        files.push(toFileInfo(entry.name, stats));
      } catch (error) {
        // The file disappeared between readdir and lstat; skip it.
        if (error.code !== "ENOENT") throw error;
      }
    }

    files.sort((a, b) => new Date(b.modifiedAt) - new Date(a.modifiedAt));
    const totalSizeBytes = files.reduce((sum, file) => sum + file.sizeBytes, 0);

    return {
      message: "Uploaded files fetched successfully",
      data: {
        count: files.length,
        totalSizeBytes,
        totalSizeLabel: formatBytes(totalSizeBytes),
        files,
      },
    };
  };

  /** Resolves one file, refusing directories, symlinks and missing files. */
  const getFile = async (filename) => {
    const safeName = assertSafeFilename(filename);
    const filePath = path.join(rootDir, safeName);

    let stats;
    try {
      stats = await fsp.lstat(filePath);
    } catch (error) {
      if (error.code === "ENOENT") {
        throw new AppError("File not found", AppError.NOT_FOUND);
      }
      throw error;
    }

    if (!stats.isFile() || stats.isSymbolicLink()) {
      throw new AppError("File not found", AppError.NOT_FOUND);
    }

    return {
      ...toFileInfo(safeName, stats),
      filePath,
    };
  };

  /** Deletes one file. Missing files return 404, already-deleted is explicit. */
  const deleteFile = async (filename) => {
    const file = await getFile(filename);
    try {
      await fsp.unlink(file.filePath);
    } catch (error) {
      if (error.code === "ENOENT") {
        throw new AppError("File not found", AppError.NOT_FOUND);
      }
      throw error;
    }

    logger.info("Uploaded file deleted", { filename: file.name });
    return {
      message: "Uploaded file deleted successfully",
      data: { filename: file.name },
    };
  };

  /**
   * Deletes every regular file directly inside the uploads folder.
   * `.gitkeep` and subdirectories are kept; failures are reported per file
   * instead of aborting midway.
   */
  const deleteAllFiles = async () => {
    await ensureRootDir();
    const entries = await fsp.readdir(rootDir, { withFileTypes: true });
    const deleted = [];
    const failed = [];

    for (const entry of entries) {
      if (!entry.isFile() || PROTECTED_FILENAMES.has(entry.name)) continue;

      const filePath = path.join(rootDir, entry.name);
      try {
        const stats = await fsp.lstat(filePath);
        if (!stats.isFile() || stats.isSymbolicLink()) continue;
        await fsp.unlink(filePath);
        deleted.push(entry.name);
      } catch (error) {
        if (error.code === "ENOENT") continue;
        failed.push({ name: entry.name, error: error.message });
      }
    }

    logger.info("All uploaded files deleted", {
      deletedCount: deleted.length,
      failedCount: failed.length,
    });

    return {
      message: "All uploaded files deleted successfully",
      data: {
        deletedCount: deleted.length,
        deleted,
        failed,
      },
    };
  };

  return {
    rootDir,
    listFiles,
    getFile,
    deleteFile,
    deleteAllFiles,
  };
};

const systemUploadsService = createSystemUploadsService();

module.exports = {
  ...systemUploadsService,
  createSystemUploadsService,
  DEFAULT_UPLOADS_DIR,
  PROTECTED_FILENAMES,
  formatBytes,
};
