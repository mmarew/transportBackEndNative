"use strict";

const { expectSuccess } = require("../Expect");
// Coverage-gap tests for the company-status reference/current endpoints:
//   GET/POST            /api/admin/companyStatuses
//   PUT/DELETE          /api/admin/companyStatuses/:statusUniqueId
//   GET                 /api/admin/companyStatusCurrent
//   GET                 /api/admin/companyStatusCurrent/:companyUniqueId
//   GET                 /api/admin/companyStatusCurrent/:companyUniqueId/history
//   POST                /api/admin/companyStatusCurrent/:companyUniqueId/refresh
//
// Built-in statuses are immutable; the suite therefore creates and deletes its
// own throwaway status and only probes the built-in guard (rename/delete -> 403).

const {
  axios,
  backendURL,
  authConfig,
  report,
  adminToken,
  companyContext,
  errMsg,
  statusOf,
  pool,
} = require("./helpers");

const adminStatusPath = "/api/admin/companyStatuses";
const currentPath = "/api/admin/companyStatusCurrent";

const resolveCompanyId = async () => {
  const { companyUniqueId } = await companyContext();
  if (companyUniqueId) return companyUniqueId;
  const [[row]] = await pool.query(
    "SELECT companyUniqueId FROM TransportCompany ORDER BY companyId ASC LIMIT 1",
  );
  return row?.companyUniqueId || null;
};

const expectStatus = async (label, run, allowed) => {
  const allowedArr = Array.isArray(allowed) ? allowed : [allowed];
  try {
    const res = await run();
    if (allowedArr.includes(res.status)) {
      report.pass(label);
      return res;
    }
    report.fail(label, `expected ${allowedArr.join("/")}, got ${res.status}`);
    return null;
  } catch (err) {
    if (allowedArr.includes(statusOf(err))) {
      report.guard(label, statusOf(err));
      return err.response;
    }
    report.fail(
      label,
      `expected ${allowedArr.join("/")}, got ${statusOf(err)} (${errMsg(err)})`,
    );
    return null;
  }
};

const runCompanyStatusCoverageTests = async () => {
  console.log("\n── Coverage gap: company statuses ──");
  const token = adminToken();
  if (!token) {
    report.skip("Company status suites", "no admin token");
    return;
  }
  const config = authConfig(token);
  const uniqueName = `E2E Coverage ${Date.now()}`;
  let createdStatusUniqueId = null;
  let systemStatus = null;

  // List + create.
  try {
    const listRes = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL + adminStatusPath + "?page=1&limit=50",
      config,
    ),
    });
    const rows = listRes?.data?.data;
    if (listRes.status === 200 && Array.isArray(rows) && rows.length > 0) {
      report.pass(`GET /api/admin/companyStatuses — ${rows.length} row(s)`);
      systemStatus = rows.find((r) => Number(r.statusId) <= 7) || rows[0];
    } else {
      report.fail(
        "GET /api/admin/companyStatuses",
        "expected a non-empty status list",
      );
    }
  } catch (err) {
    report.fail(
      "GET /api/admin/companyStatuses",
      `${statusOf(err)} ${errMsg(err)}`,
    );
  }

  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
      backendURL + adminStatusPath,
      { statusName: uniqueName, statusDescription: "Coverage-gap throwaway" },
      config,
    ),
    });
    createdStatusUniqueId = res?.data?.data?.statusUniqueId || null;
    if (res.status === 200 && createdStatusUniqueId) {
      report.pass(`POST /api/admin/companyStatuses — ${uniqueName}`);
    } else {
      report.fail(
        "POST /api/admin/companyStatuses",
        `unexpected payload: ${JSON.stringify(res?.data).slice(0, 200)}`,
      );
    }
  } catch (err) {
    report.fail(
      "POST /api/admin/companyStatuses",
      `${statusOf(err)} ${errMsg(err)}`,
    );
  }

  if (createdStatusUniqueId) {
    await expectStatus(
      "PUT /api/admin/companyStatuses/:statusUniqueId — update description",
      () =>
        axios.put(
          backendURL + `${adminStatusPath}/${createdStatusUniqueId}`,
          { statusDescription: "Updated by coverage-gap suite" },
          config,
        ),
      200,
    );
  } else {
    report.skip(
      "PUT /api/admin/companyStatuses/:statusUniqueId",
      "throwaway status was not created",
    );
  }

  // Built-in statuses may not be renamed.
  if (systemStatus?.statusUniqueId) {
    await expectStatus(
      "PUT built-in company status rename is refused",
      () =>
        axios.put(
          backendURL + `${adminStatusPath}/${systemStatus.statusUniqueId}`,
          { statusName: `Renamed ${Date.now()}` },
          config,
        ),
      403,
    );
    await expectStatus(
      "DELETE built-in company status is refused",
      () =>
        axios.delete(
          backendURL + `${adminStatusPath}/${systemStatus.statusUniqueId}`,
          config,
        ),
      403,
    );
  } else {
    report.skip(
      "Built-in company status guards",
      "no built-in status found in the list",
    );
  }

  if (createdStatusUniqueId) {
    const del = await expectStatus(
      "DELETE /api/admin/companyStatuses/:statusUniqueId",
      () =>
        axios.delete(
          backendURL + `${adminStatusPath}/${createdStatusUniqueId}`,
          config,
        ),
      200,
    );
    if (del) {
      try {
        const res = await axios.get(
          backendURL + adminStatusPath + `?search=${encodeURIComponent(uniqueName)}`,
          config,
        );
        const rows = res?.data?.data || [];
        if (!rows.some((r) => r.statusUniqueId === createdStatusUniqueId)) {
          report.pass("Deleted company status no longer appears in the list");
        } else {
          report.fail(
            "Deleted company status no longer appears in the list",
            "row still returned",
          );
        }
      } catch (err) {
        report.fail(
          "Deleted company status no longer appears in the list",
          errMsg(err),
        );
      }
    }
  } else {
    report.skip(
      "DELETE /api/admin/companyStatuses/:statusUniqueId",
      "throwaway status was not created",
    );
  }

  // Current-status endpoints.
  const companyUniqueId = await resolveCompanyId();
  if (!companyUniqueId) {
    report.skip(
      "CompanyStatusCurrent suite",
      "no company exists to read status for",
    );
    return;
  }

  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL + currentPath + "?page=1&limit=5",
      config,
    ),
    });
    const rows = res?.data?.data;
    if (res.status === 200 && Array.isArray(rows)) {
      report.pass(
        `GET /api/admin/companyStatusCurrent — ${rows.length} row(s)`,
      );
    } else {
      report.fail(
        "GET /api/admin/companyStatusCurrent",
        `unexpected payload: ${JSON.stringify(res?.data).slice(0, 200)}`,
      );
    }
  } catch (err) {
    report.fail(
      "GET /api/admin/companyStatusCurrent",
      `${statusOf(err)} ${errMsg(err)}`,
    );
  }

  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL + `${currentPath}/${companyUniqueId}`,
      config,
    ),
    });
    const data = res?.data?.data;
    if (
      res.status === 200 &&
      data?.companyUniqueId === companyUniqueId &&
      typeof data?.status === "string"
    ) {
      report.pass(
        `GET /api/admin/companyStatusCurrent/:id — ${data.status}`,
      );
    } else {
      report.fail(
        "GET /api/admin/companyStatusCurrent/:id",
        `unexpected payload: ${JSON.stringify(data).slice(0, 200)}`,
      );
    }
  } catch (err) {
    report.fail(
      "GET /api/admin/companyStatusCurrent/:id",
      `${statusOf(err)} ${errMsg(err)}`,
    );
  }

  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(
      backendURL + `${currentPath}/${companyUniqueId}/history?page=1&limit=5`,
      config,
    ),
    });
    const rows = res?.data?.data;
    if (res.status === 200 && Array.isArray(rows)) {
      report.pass(
        `GET /api/admin/companyStatusCurrent/:id/history — ${rows.length} row(s)`,
      );
    } else {
      report.fail(
        "GET /api/admin/companyStatusCurrent/:id/history",
        `unexpected payload: ${JSON.stringify(res?.data).slice(0, 200)}`,
      );
    }
  } catch (err) {
    report.fail(
      "GET /api/admin/companyStatusCurrent/:id/history",
      `${statusOf(err)} ${errMsg(err)}`,
    );
  }

  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(
      backendURL + `${currentPath}/${companyUniqueId}/refresh`,
      {},
      config,
    ),
    });
    const data = res?.data?.data || res?.data;
    if (
      res.status === 200 &&
      data?.companyUniqueId === companyUniqueId &&
      typeof data?.status === "string"
    ) {
      report.pass(
        `POST /api/admin/companyStatusCurrent/:id/refresh — ${data.status}`,
      );
    } else {
      report.fail(
        "POST /api/admin/companyStatusCurrent/:id/refresh",
        `unexpected payload: ${JSON.stringify(data).slice(0, 200)}`,
      );
    }
  } catch (err) {
    report.fail(
      "POST /api/admin/companyStatusCurrent/:id/refresh",
      `${statusOf(err)} ${errMsg(err)}`,
    );
  }
};

module.exports = { runCompanyStatusCoverageTests };
