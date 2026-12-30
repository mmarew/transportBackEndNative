"use strict";

// E2E coverage for the company admin/dispatcher "act on behalf of a driver"
// document upload. The production failure was:
//
//   POST /api/user/attachDocuments/:driverUserUniqueId
//   403 Forbidden: you can only access your own documents.
//
// This suite provisions the same-company relationships through the real API,
// uploads a driver document with the company admin's token, proves the document
// is stored against the DRIVER, and guards that an unrelated user is still
// rejected. Role 10 is exercised through the shared authorization middleware
// because role-10 users cannot be created through the public registration API.

const axios = require("axios");
const fs = require("fs");
const path = require("path");
const {
  backendURL,
  usersData,
  usersRoles,
} = require("../constants");
const { authConfig, getUserUniqueIdByPhone } = require("../Utils");
const { expectSuccess, expectGuardRejection } = require("../Expect");
const { report } = require("../Reporter");
const {
  authorizeDocumentAccess,
} = require("../../Middleware/AuthorizeDocumentAccess");

const DOCUMENT_TYPES_PATH = "/api/documentTypes";
const COMPANY_ROLES_PATH = "/api/company/roles";
const MEMBERSHIP_PATH = "/api/company/memberships";
const USER_DOCUMENTS_PATH = "/api/user/attachedDocuments";
const USER_ATTACH_PATH = "/api/user/attachDocuments";

const adminToken = () => usersData.admin?.token;
const companyAdminToken = () => usersData.companyAdmin?.token;

const resolveUserUniqueId = async (userType, roleId) => {
  const cached = usersData[userType]?.accountData?.userData?.userUniqueId;
  if (cached) return cached;

  // Admin user-filter validation only accepts a small role allow-list; roles
  // outside it (e.g. queue org admin 11, reused as the dispatcher proxy) are
  // resolved by their unique phone number instead.
  const lookup = {
    token: adminToken(),
    phoneNumber: usersData[userType]?.phoneNumber,
  };
  if (roleId !== undefined && roleId !== null) lookup.roleId = roleId;

  const found = await getUserUniqueIdByPhone(lookup);
  if (!found) {
    throw new Error(`Could not resolve userUniqueId for ${userType}`);
  }
  usersData[userType].userUniqueId = found;
  return found;
};

const getCompanyRoleUniqueId = async (name) => {
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
    `${backendURL}${COMPANY_ROLES_PATH}?limit=100`,
    authConfig(adminToken()),
  ),
    });
  const roles = res.data?.data || [];
  const role = roles.find(
    (entry) =>
      String(entry.companyRoleName).toLowerCase() === name.toLowerCase(),
  );
  if (!role?.companyRoleUniqueId) {
    throw new Error(`Seeded company role "${name}" was not found`);
  }
  return role.companyRoleUniqueId;
};

const getCompanyMemberships = async (companyUniqueId, userUniqueId) => {
  const query = new URLSearchParams({
    companyUniqueId,
    userUniqueId,
    limit: "100",
  }).toString();
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
    `${backendURL}${MEMBERSHIP_PATH}?${query}`,
    authConfig(adminToken()),
  ),
    });
  return Array.isArray(res.data?.data) ? res.data.data : [];
};

const ensureCompanyMembership = async ({
  label,
  userUniqueId,
  companyRoleUniqueId,
}) => {
  const companyUniqueId = usersData.companyAdmin.companies[0].companyUniqueId;
  const memberships = await getCompanyMemberships(
    companyUniqueId,
    userUniqueId,
  );
  const existing = memberships.find((row) => !row.membershipDeletedAt);

  if (existing) {
    if (existing.companyRoleUniqueId !== companyRoleUniqueId) {
      await expectSuccess({
        label: `${label}: align existing company membership role`,
        run: () =>
          axios.patch(
            `${backendURL}${MEMBERSHIP_PATH}/${existing.membershipUniqueId}`,
            { companyRoleUniqueId },
            authConfig(adminToken()),
          ),
      });
    } else {
      report.pass(`${label}: company membership already active`);
    }
    return existing.membershipUniqueId;
  }

  const created = await expectSuccess({
    label: `${label}: create company membership`,
    allowed: [200, 201],
    run: () =>
      axios.post(
        `${backendURL}${MEMBERSHIP_PATH}/${userUniqueId}`,
        {
          companyUniqueId,
          companyRoleUniqueId,
          membershipStartDate: "2026-01-01",
        },
        authConfig(companyAdminToken()),
      ),
  });
  return (
    created.data?.data?.membershipUniqueId ||
    created.data?.membershipUniqueId
  );
};

const getDocumentTypes = async () => {
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
    `${backendURL}${DOCUMENT_TYPES_PATH}?limit=100`,
    authConfig(adminToken()),
  ),
    });
  const types = res.data?.data;
  if (!Array.isArray(types) || types.length === 0) {
    throw new Error("No document types are available");
  }
  return types;
};

const getDriverDocumentTypeIds = async (driverUniqueId) => {
  const query = new URLSearchParams({
    userUniqueId: driverUniqueId,
    limit: "100",
  }).toString();
  const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
    `${backendURL}${USER_DOCUMENTS_PATH}?${query}`,
    authConfig(companyAdminToken()),
  ),
    });
  const docs = Array.isArray(res.data?.data) ? res.data.data : [];
  return new Set(docs.map((doc) => String(doc.documentTypeId)));
};

// Use a driver-personal document that onboarding does not upload, so the
// duplicate guard cannot mask the authorization result.
const pickDocumentType = (types, existingTypeIds) => {
  const candidates = [
    "Tax Identification Number",
    "Delegation of Vehicle Use",
    "National ID",
  ];
  for (const name of candidates) {
    const type = types.find(
      (entry) =>
        String(entry.documentTypeName).toLowerCase() === name.toLowerCase(),
    );
    if (type && !existingTypeIds.has(String(type.documentTypeId))) {
      return type;
    }
  }
  throw new Error(
    "No unused driver-personal document type is available for the E2E upload",
  );
};

const buildDocumentForm = (documentType) => {
  const form = new FormData();
  const field = "companyDriverE2eDocument";
  const fileBuffer = fs.readFileSync(path.join(__dirname, "../dummy.png"));

  form.append(
    field,
    new Blob([fileBuffer], { type: "image/png" }),
    "dummy.png",
  );
  form.append(
    `${field}TypeId`,
    documentType.documentTypeId,
  );

  if (Number(documentType.isExpirationDateRequired) === 1) {
    form.append(`${field}ExpirationDate`, "2030-12-31");
  }
  if (Number(documentType.isFileNumberRequired) === 1) {
    form.append(`${field}FileNumber`, `E2E-${Date.now()}`);
  }
  if (Number(documentType.isDescriptionRequired) === 1) {
    form.append(
      `${field}Description`,
      "Uploaded by a company admin on behalf of the driver",
    );
  }
  return form;
};

// Mirrors the INSA CWE-209 probe: a .php file sent with an image/svg+xml MIME.
const buildUnsupportedFileForm = (documentType) => {
  const form = new FormData();
  const field = "driversLicense";
  const fileBuffer = fs.readFileSync(path.join(__dirname, "../dummy.png"));

  form.append(
    field,
    new Blob([fileBuffer], { type: "image/svg+xml" }),
    "xss.php",
  );
  form.append(`${field}TypeId`, documentType.documentTypeId);
  return form;
};

const authorizeRequest = (roleId, userUniqueId, targetUniqueId) =>
  new Promise((resolve) => {
    authorizeDocumentAccess()(
      {
        user: { roleId, userUniqueId },
        ownerType: "user",
        params: { userUniqueId: targetUniqueId },
      },
      {},
      (error) => resolve(error),
    );
  });

const runCompanyDriverDocumentUploadTests = async () => {
  console.log("\n── Company Admin Uploads a Driver Document ──");
  if (!adminToken() || !companyAdminToken()) {
    throw new Error("Admin and company admin tokens are required");
  }
  const company = usersData.companyAdmin?.companies?.[0];
  if (!company?.companyUniqueId) {
    throw new Error("No company exists for the company admin");
  }

  const driverUniqueId = await resolveUserUniqueId(
    "driver",
    usersRoles.driverRoleId,
  );
  const shipperUniqueId = await resolveUserUniqueId(
    "shipper",
    usersRoles.shipperRoleId,
  );
  // Role 10 cannot be created through the public registration API, so the
  // dispatcher authorization branch is exercised with the shared middleware
  // using a real role-10 token shape and a real dispatcher company membership.
  const dispatcherUniqueId = await resolveUserUniqueId("queueOrgAdmin");

  const [driverRoleUniqueId, dispatcherRoleUniqueId] = await Promise.all([
    getCompanyRoleUniqueId("driver"),
    getCompanyRoleUniqueId("dispatcher"),
  ]);

  await ensureCompanyMembership({
    label: "CD-01 driver",
    userUniqueId: driverUniqueId,
    companyRoleUniqueId: driverRoleUniqueId,
  });
  await ensureCompanyMembership({
    label: "CD-02 dispatcher",
    userUniqueId: dispatcherUniqueId,
    companyRoleUniqueId: dispatcherRoleUniqueId,
  });

  const documentTypes = await getDocumentTypes();
  const existingTypeIds = await getDriverDocumentTypeIds(driverUniqueId);
  const documentType = pickDocumentType(documentTypes, existingTypeIds);

  await expectSuccess({
    label:
      "CD-03 POST /api/user/attachDocuments/:driverUserUniqueId succeeds for company admin",
    allowed: [200, 201],
    run: () =>
      axios.post(
        `${backendURL}${USER_ATTACH_PATH}/${driverUniqueId}`,
        buildDocumentForm(documentType),
        authConfig(companyAdminToken()),
      ),
  });

  const afterTypeIds = await getDriverDocumentTypeIds(driverUniqueId);
  if (!afterTypeIds.has(String(documentType.documentTypeId))) {
    throw new Error(
      `Uploaded document type ${documentType.documentTypeId} was not stored against the driver`,
    );
  }
  report.pass("CD-04 uploaded document is stored against the driver");

  await expectGuardRejection({
    label: "CD-05 company admin cannot upload for an unrelated user",
    allowed: [403],
    urlIncludes: `${USER_ATTACH_PATH}/${shipperUniqueId}`,
    run: () =>
      axios.post(
        `${backendURL}${USER_ATTACH_PATH}/${shipperUniqueId}`,
        buildDocumentForm(documentType),
        authConfig(companyAdminToken()),
      ),
  });

  const dispatcherError = await authorizeRequest(
    usersRoles.dispatcherRoleId,
    dispatcherUniqueId,
    driverUniqueId,
  );
  if (dispatcherError) {
    throw new Error(
      `CD-06 dispatcher was denied for a company driver: ${dispatcherError.message}`,
    );
  }
  report.pass("CD-06 dispatcher can manage the same company driver");

  const dispatcherUnrelatedError = await authorizeRequest(
    usersRoles.dispatcherRoleId,
    dispatcherUniqueId,
    shipperUniqueId,
  );
  if (!dispatcherUnrelatedError || dispatcherUnrelatedError.statusCode !== 403) {
    throw new Error("CD-07 dispatcher was not blocked for an unrelated user");
  }
  report.guard("CD-07 dispatcher cannot manage an unrelated user", 403);

  // CWE-209: unsupported uploads must be a clean 400. The response must not
  // contain a stack trace, the raw error object, or internals such as
  // /app/Config/MulterConfig.js, multer/lib/make-middleware.js, or busboy.
  const unsupported = await expectGuardRejection({
    label: "CD-08 unsupported file type returns 400 without disclosing internals",
    allowed: [400],
    urlIncludes: `${USER_ATTACH_PATH}/${driverUniqueId}`,
    run: () =>
      axios.post(
        `${backendURL}${USER_ATTACH_PATH}/${driverUniqueId}`,
        buildUnsupportedFileForm(documentType),
        authConfig(companyAdminToken()),
      ),
  });
  const unsupportedBody = unsupported.data || {};
  const serializedBody = JSON.stringify(unsupportedBody);
  const leakedMarkers = [
    "stack",
    "/app/",
    "MulterConfig",
    "make-middleware",
    "busboy",
    "node_modules",
    "fileFilter",
  ].filter((marker) => serializedBody.includes(marker));
  if (leakedMarkers.length) {
    throw new Error(
      `CD-08 upload rejection leaked internals: ${leakedMarkers.join(", ")}`,
    );
  }
  if (typeof unsupportedBody.error !== "string") {
    throw new Error(
      "CD-08 upload rejection must return a plain error string",
    );
  }
  report.pass("CD-08 upload rejection contains no stack or internal paths");

  console.log("── Company Admin Uploads a Driver Document complete ──\n");
};

module.exports = { runCompanyDriverDocumentUploadTests };
