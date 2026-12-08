"use strict";

// CWE-306 regression: uploaded files must not be readable without credentials.
//
// Before the fix, GET /uploads/<filename> was served by a bare express.static()
// mount, so anyone with a URL could download compliance documents, licences and
// signatures. The API now requires either a signed, expiring URL or a valid
// authenticated session.

const fs = require("fs");
const path = require("path");
const axios = require("axios");
const { backendURL, usersData } = require("../constants");
const { authConfig } = require("../Utils");
const { report } = require("../Reporter");
const { expectGuardRejection, expectSuccess } = require("../Expect");

const uploadsDir = path.join(__dirname, "../../uploads");

/** Re-point an API-generated absolute URL at the E2E backend. */
const toServerUrl = (absoluteUrl) => {
  const parsed = new URL(absoluteUrl);
  return `${backendURL}${parsed.pathname}${parsed.search}`;
};

/** Find a document returned by the API whose file actually exists on disk. */
const findUploadedDocument = async () => {
  // /api/user/attachedDocuments defaults to the caller's own documents, so try
  // roles that actually upload files during the E2E run.
  const tokens = [
    usersData?.driver?.token,
    usersData?.companyAdmin?.token,
    usersData?.admin?.token,
  ].filter(Boolean);

  for (const token of tokens) {
    const res = await axios.get(
      `${backendURL}/api/user/attachedDocuments?limit=50`,
      authConfig(token),
    );
    const docs = Array.isArray(res.data?.data) ? res.data.data : [];

    for (const doc of docs) {
      const raw = doc?.attachedDocumentName;
      if (typeof raw !== "string" || !raw.includes("/uploads/")) continue;

      let filename;
      try {
        filename = decodeURIComponent(
          new URL(raw).pathname.replace(/^\/uploads\//, ""),
        );
      } catch {
        continue;
      }
      if (!filename || filename.includes("..") || filename.startsWith("/")) {
        continue;
      }
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- filename is validated above
      if (!fs.existsSync(path.join(uploadsDir, filename))) continue;

      return { raw, filename, token };
    }
  }
  return null;
};

const tamperSignature = (signedUrl) => {
  const parsed = new URL(signedUrl);
  const sig = parsed.searchParams.get("sig") || "";
  const flipped = `${sig.slice(0, -1)}${sig.endsWith("0") ? "1" : "0"}`;
  parsed.searchParams.set("sig", flipped);
  return parsed.toString();
};

const runUploadAccessTests = async () => {
  console.log("\n── /uploads — authentication required (CWE-306) ──");

  let found;
  try {
    found = await findUploadedDocument();
  } catch (error) {
    report.fail("find uploaded document for /uploads probe", error.message);
    return;
  }

  if (!found) {
    report.skip("/uploads authentication", "no uploaded document on disk");
    return;
  }

  const signedUrl = toServerUrl(found.raw);
  const unsignedUrl = signedUrl.split("?")[0];
  const sessionToken = found.token || usersData?.admin?.token;

  // 1. The reported bug: anonymous fetch of the bare path.
  try {
    await expectGuardRejection({
      label: "anonymous client cannot read /uploads without a signature",
      allowed: [401, 403],
      urlIncludes: unsignedUrl,
      run: () => axios.get(unsignedUrl),
    });
  } catch (error) {
    report.fail(
      "anonymous client cannot read /uploads without a signature",
      error.message,
    );
  }

  // 2. Tampering with the signature must not grant access either.
  try {
    await expectGuardRejection({
      label: "tampered /uploads signature is rejected",
      allowed: [401, 403],
      urlIncludes: unsignedUrl,
      run: () => axios.get(tamperSignature(signedUrl)),
    });
  } catch (error) {
    report.fail("tampered /uploads signature is rejected", error.message);
  }

  // 3. The signed URL returned to an authorized caller still serves the file.
  try {
    await expectSuccess({
      label: "signed /uploads URL serves the file without a session",
      run: () => axios.get(signedUrl),
    });
  } catch (error) {
    report.fail("signed /uploads URL serves the file without a session", error.message);
  }

  // 4. A valid authenticated session keeps legacy raw paths working.
  if (sessionToken) {
    try {
      await expectSuccess({
        label: "authenticated session can read a legacy raw /uploads path",
        run: () => axios.get(unsignedUrl, authConfig(sessionToken)),
      });
    } catch (error) {
      report.fail(
        "authenticated session can read a legacy raw /uploads path",
        error.message,
      );
    }
  }
};

module.exports = { runUploadAccessTests };
