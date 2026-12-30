"use strict";

const axios = require("axios");
const { v4: uuidv4 } = require("uuid");
const { backendURL, usersData, usersRoles } = require("../constants");
const { authConfig } = require("../Utils");
const { assert } = require("../Assert");
const { expectSuccess } = require("../Expect");
const { report } = require("../Reporter");
const { ensureUser } = require("../Auth/ensureUser");
const { pool } = require("../../Middleware/Database.config");

const errMsg = (err) => {
  const data = err?.response?.data;
  const e = data?.error;
  if (typeof e === "object") return JSON.stringify(e).slice(0, 300);
  if (typeof e === "string") return e;
  if (data?.message) {
    return typeof data.message === "string"
      ? data.message
      : JSON.stringify(data.message).slice(0, 200);
  }
  return err?.message || "unknown error";
};

const statusOf = (err) => err?.response?.status;

const adminToken = () => usersData?.admin?.token || usersData?.supperAdmin?.token;
const superAdminToken = () => usersData?.supperAdmin?.token;
const shipperToken = () => usersData?.shipper?.token;
const companyAdminToken = () => usersData?.companyAdmin?.token;

const ensureCore = async () => {
  await ensureUser({ userType: "supperAdmin", options: { skipCreate: true } });
  await ensureUser({ userType: "admin" });
  await ensureUser({ userType: "shipper" });
  await ensureUser({ userType: "companyAdmin" });
  await ensureUser({
    userType: "queueOrgAdmin",
    options: { fetchAccount: false },
  });
};

const getUserIdByPhone = async (phoneNumber) => {
  const [[row]] = await pool.query(
    "SELECT userUniqueId FROM Users WHERE phoneNumber = ? LIMIT 1",
    [phoneNumber],
  );
  return row?.userUniqueId || null;
};

// Resolve the canonical company-admin token plus one company it actually
// belongs to. The main E2E company flow caches `usersData.companyAdmin.companies`
// as a side effect; a standalone coverage run has not run that flow yet, so
// fall back to asking the API for this admin's companies.
const companyContext = async () => {
  const token = companyAdminToken();
  let companies = usersData?.companyAdmin?.companies;
  let companyUniqueId = companies?.[0]?.companyUniqueId;
  if (!companyUniqueId && token) {
    try {
      const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
        backendURL + "/api/company/companies",
        authConfig(token),
      ),
    });
      companies = res?.data?.data || [];
      if (Array.isArray(companies) && companies.length > 0) {
        usersData.companyAdmin.companies = companies;
        companyUniqueId = companies[0]?.companyUniqueId;
      }
    } catch {
      // No company for this admin (or the request failed) — callers skip.
    }
  }
  if (!companyUniqueId) {
    // Standalone coverage run: the canonical companyAdmin may be brand new and
    // own no company yet. Platform admins may access any company, so fall back
    // to an existing one with an admin token.
    const fallbackToken = adminToken();
    if (fallbackToken) {
      try {
        const [[row]] = await pool.query(
          "SELECT companyUniqueId FROM TransportCompany ORDER BY companyId ASC LIMIT 1",
        );
        if (row?.companyUniqueId) {
          return { token: fallbackToken, companyUniqueId: row.companyUniqueId };
        }
      } catch {
        // Fall through to the skip path.
      }
    }
  }
  return { token, companyUniqueId };
};

module.exports = {
  axios,
  uuidv4,
  backendURL,
  usersData,
  usersRoles,
  authConfig,
  report,
  ensureUser,
  pool,
  errMsg,
  statusOf,
  adminToken,
  superAdminToken,
  shipperToken,
  companyAdminToken,
  ensureCore,
  getUserIdByPhone,
  companyContext,
};
