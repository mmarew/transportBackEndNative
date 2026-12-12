"use strict";

/* eslint-disable security/detect-non-literal-fs-filename -- temporary test directories. */

const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  createSystemUploadsService,
  formatBytes,
} = require("../Services/SystemUploads.service");

describe("SystemUploads.service", () => {
  let uploadsDir;
  let outsideDir;
  let service;

  beforeEach(() => {
    uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), "system-uploads-"));
    outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "outside-uploads-"));
    service = createSystemUploadsService({ uploadsDir });
  });

  afterEach(() => {
    fs.rmSync(uploadsDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  });

  it("lists only regular files, skipping .gitkeep and subdirectories", async () => {
    fs.writeFileSync(path.join(uploadsDir, ".gitkeep"), "");
    fs.writeFileSync(path.join(uploadsDir, "a.txt"), "alpha");
    fs.writeFileSync(path.join(uploadsDir, "b.bin"), Buffer.alloc(2048));
    fs.mkdirSync(path.join(uploadsDir, "nested"));

    const result = await service.listFiles();

    expect(result.data.count).toBe(2);
    expect(result.data.files.map((file) => file.name).sort()).toEqual([
      "a.txt",
      "b.bin",
    ]);
    expect(result.data.totalSizeBytes).toBe(5 + 2048);
    expect(result.data.files[0]).toMatchObject({
      sizeBytes: expect.any(Number),
      sizeLabel: expect.any(String),
      modifiedAt: expect.any(String),
    });
  });

  it("returns one file and refuses traversal, protected and missing files", async () => {
    fs.writeFileSync(path.join(uploadsDir, "a.txt"), "alpha");
    fs.writeFileSync(path.join(uploadsDir, ".gitkeep"), "");
    fs.writeFileSync(path.join(outsideDir, "secret.txt"), "secret");
    fs.symlinkSync(path.join(outsideDir, "secret.txt"), path.join(uploadsDir, "link.txt"));

    const file = await service.getFile("a.txt");
    expect(file.name).toBe("a.txt");
    expect(file.sizeBytes).toBe(5);
    expect(file.filePath).toBe(path.join(uploadsDir, "a.txt"));

    await expect(service.getFile("../secret.txt")).rejects.toMatchObject({
      statusCode: 400,
    });
    await expect(service.getFile("nested/a.txt")).rejects.toMatchObject({
      statusCode: 400,
    });
    await expect(service.getFile(".gitkeep")).rejects.toMatchObject({
      statusCode: 403,
    });
    await expect(service.getFile("link.txt")).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(service.getFile("missing.txt")).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it("deletes one file without touching the others", async () => {
    fs.writeFileSync(path.join(uploadsDir, "a.txt"), "alpha");
    fs.writeFileSync(path.join(uploadsDir, "b.txt"), "beta");

    const result = await service.deleteFile("a.txt");

    expect(result.data.filename).toBe("a.txt");
    expect(fs.existsSync(path.join(uploadsDir, "a.txt"))).toBe(false);
    expect(fs.existsSync(path.join(uploadsDir, "b.txt"))).toBe(true);
    await expect(service.deleteFile("a.txt")).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it("deletes every file while preserving .gitkeep and subdirectories", async () => {
    fs.writeFileSync(path.join(uploadsDir, ".gitkeep"), "");
    fs.writeFileSync(path.join(uploadsDir, "a.txt"), "alpha");
    fs.writeFileSync(path.join(uploadsDir, "b.txt"), "beta");
    fs.mkdirSync(path.join(uploadsDir, "nested"));

    const result = await service.deleteAllFiles();

    expect(result.data.deleted.sort()).toEqual(["a.txt", "b.txt"]);
    expect(result.data.failed).toEqual([]);
    expect(fs.existsSync(path.join(uploadsDir, "a.txt"))).toBe(false);
    expect(fs.existsSync(path.join(uploadsDir, "b.txt"))).toBe(false);
    expect(fs.existsSync(path.join(uploadsDir, ".gitkeep"))).toBe(true);
    expect(fs.existsSync(path.join(uploadsDir, "nested"))).toBe(true);
  });

  it("formats sizes for display", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(5)).toBe("5 B");
    expect(formatBytes(2048)).toBe("2.00 KB");
    expect(formatBytes(1024 * 1024)).toBe("1.00 MB");
  });
});
