const axios = require("axios");
const { backendURL, usersData } = require("../constants");
const {
  COMPANY_BID_ENDPOINTS,
} = require("../../Routes/EndPoints/companyBid.endpoints");
const { authConfig } = require("../Utils");
const { assert } = require("../Assert");
const { expectSuccess } = require("../Expect");
const { report } = require("../Reporter");

const logCompanyError = (message, error) => {
  console.error(
    `CompanyFlowError: ${message}`,
    error?.response?.data?.error || error?.message || error,
  );
};

const getBids = async ({
  userType = "companyAdmin",
  bidStatus = "submitted",
}) => {
  const token = usersData?.[userType]?.token;
  if (!token) {
    logCompanyError("Company getBids failed, no token found.");
    return null;
  }
  const company = usersData?.[userType]?.companies?.[0];
  if (!company) {
    logCompanyError("No company found to get bids for.");
    return null;
  }
  const baseUrl =
    backendURL +
    COMPANY_BID_ENDPOINTS.GET_BIDS +
    `?companyUniqueId=${company.companyUniqueId}&bidStatus=${bidStatus}`;
  const resultsOfBids = await axios.get(baseUrl, {
    ...authConfig(token),
  });
  // console.log("🚀 ~ getBids ~ resultsOfBids:", resultsOfBids?.data);
  //set bid data to usersData companyAdmin bid bid status
  usersData.companyAdmin.bids[bidStatus] = resultsOfBids?.data?.data;
};
const getAvailableBids = async ({
  userType = "companyAdmin",
}) => {
  const token = usersData?.[userType]?.token;
  if (!token) {
    logCompanyError("Company admin token missing for available bids.");
    return null;
  }
  const company = usersData?.[userType]?.companies?.[0];
  if (!company) {
    logCompanyError("Company record missing for available bids.");
    return null;
  }
  const url =
    backendURL +
    COMPANY_BID_ENDPOINTS.GET_BIDS +
    `?target=available&companyUniqueId=${company.companyUniqueId}`;
  const config = {
    ...authConfig(token),
  };
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.get(url, config),
    });
    if (usersData[userType]) usersData[userType].availableBids = res.data.data;
    return res.data.data;
  } catch (error) {
    logCompanyError("Failed to fetch available bids.", error);
    return null;
  }
};
const participateInBid = async ({ userType = "companyAdmin" }) => {
  const token = usersData?.[userType]?.token;
  if (!token) {
    logCompanyError("Company admin token missing for bid participation.");
    return null;
  }
  const bid = usersData?.[userType]?.availableBids?.[0];
  if (!bid) {
    logCompanyError("No available bid found for participation.");
    return null;
  }
  const url = backendURL + COMPANY_BID_ENDPOINTS.CREATE_BID;
  const payload = {
    shipperRequestBatchUniqueId: bid.shipperRequestBatchUniqueId,
    companyUniqueId: usersData?.[userType]?.companies?.[0]?.companyUniqueId,
    proposedCostPerVehicle: "90000",
  };
  const config = {
    ...authConfig(token),
  };
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.post(url, payload, config),
    });
    return res.data.data;
  } catch (error) {
    logCompanyError("Failed to participate in bid.", error);
    return null;
  }
};

const acceptCompanyOffer = async ({ userType = "shipper", bid }) => {
  const token = usersData?.[userType]?.token;
  if (!token) {
    logCompanyError("Shipper token missing for accepting company offer.");
    return null;
  }
  if (!bid) {
    logCompanyError("No company bid passed to accept.");
    return null;
  }

  const url =
    backendURL +
    COMPANY_BID_ENDPOINTS.UPDATE_BID_STATUS.replace(
      ":companyBidRequestUniqueId",
      bid.companyBidRequestUniqueId,
    );
  const config = {
    ...authConfig(token),
  };
  try {
    const res = await expectSuccess({
      label: "request succeeded",
      run: () => axios.patch(
      url,
      { bidStatus: "accepted_by_shipper" },
      config,
    ),
    });
    return res.data.data;
  } catch (error) {
    logCompanyError("Failed to accept company offer.", error);
    return null;
  }
};
const bidStatus = {
  SUBMITTED: "submitted",
  ACCEPTED_BY_SHIPPER: "accepted_by_shipper",
  REJECTED_BY_SHIPPER: "rejected_by_shipper",
  CANCELLED_BY_COMPANY: "cancelled_by_company",
  EXPIRED: "expired",
};

const initiateCompanyBiddingWorkFlow = async ({
  userType = "companyAdmin",
}) => {
  try {
    // get available bids to participate in
    const availableBids = await getAvailableBids({ userType });
    if (!availableBids || availableBids.length === 0) {
      logCompanyError("No available bids found for company participation.");
      return null;
    }

    const bidResult = await participateInBid({ userType });
    if (!bidResult) {
      logCompanyError("Company bid participation failed.");
      return null;
    }

    // fetch submitted bids to be accepted by shipper
    await getBids({ userType, bidStatus: bidStatus.SUBMITTED });
    const bids = usersData.companyAdmin.bids;
    const submittedBids = bids?.[bidStatus.SUBMITTED];
    const firstSubmittedBid = submittedBids?.[0];
    const bidToAccept = firstSubmittedBid?.offers?.[0] || firstSubmittedBid;

    if (!bidToAccept) {
      logCompanyError("No submitted company bid found to accept.");
      return null;
    }

    return bidToAccept;
  } catch (error) {
    logCompanyError("Company bidding workflow failed.", error);
    return null;
  }
};
const updateBidStatus = async ({
  userType = "companyAdmin",
  companyBidRequestUniqueId,
  bidStatus = "cancelled_by_company",
} = {}) => {
  const token = usersData?.[userType]?.token;
  if (!token) { logCompanyError("No token for bid status update"); return null; }
  if (!companyBidRequestUniqueId) { logCompanyError("No companyBidRequestUniqueId"); return null; }

  const url = backendURL + COMPANY_BID_ENDPOINTS.UPDATE_BID_STATUS.replace(
    ":companyBidRequestUniqueId", companyBidRequestUniqueId,
  );

  try {
    const res = await axios.patch(url, { bidStatus }, authConfig(token));
    console.log(`✅ Bid status updated to ${bidStatus}`);
    return res.data.data;
  } catch (error) {
    logCompanyError("Failed to update bid status", error);
    return null;
  }
};

const deleteBid = async ({
  userType = "companyAdmin",
  companyBidRequestUniqueId,
} = {}) => {
  const token = usersData?.[userType]?.token;
  if (!token) { logCompanyError("No token for bid deletion"); return null; }
  if (!companyBidRequestUniqueId) { logCompanyError("No companyBidRequestUniqueId"); return null; }

  const url = backendURL + COMPANY_BID_ENDPOINTS.DELETE_BID.replace(
    ":companyBidRequestUniqueId", companyBidRequestUniqueId,
  );

  try {
    const res = await axios.delete(url, authConfig(token));
    console.log("✅ Bid deleted");
    return res.data.data;
  } catch (error) {
    logCompanyError("Failed to delete bid", error);
    return null;
  }
};

const markBidAsSeen = async ({
  userType = "companyAdmin",
  companyBidRequestUniqueId,
} = {}) => {
  const token = usersData?.[userType]?.token;
  if (!token) { logCompanyError("No token for markAsSeen"); return null; }
  if (!companyBidRequestUniqueId) { logCompanyError("No companyBidRequestUniqueId"); return null; }

  const url = backendURL + COMPANY_BID_ENDPOINTS.MARK_AS_SEEN.replace(
    ":companyBidRequestUniqueId", companyBidRequestUniqueId,
  );

  try {
    const res = await axios.patch(url, {}, authConfig(token));
    console.log("✅ Bid marked as seen");
    return res.data.data;
  } catch (error) {
    logCompanyError("Failed to mark bid as seen", error);
    return null;
  }
};

const testBidCRUDWorkflow = async ({ userType = "companyAdmin" } = {}) => {
  console.log("\n── Bid CRUD Workflow ──");
  const bid = usersData?.[userType]?.bids?.submitted?.[0]?.offers?.[0]
    || usersData?.[userType]?.bids?.submitted?.[0];
  if (!bid?.companyBidRequestUniqueId) {
    console.log("⚠ No submitted bid available for CRUD tests");
    return;
  }
  const { companyBidRequestUniqueId } = bid;
  await updateBidStatus({ userType, companyBidRequestUniqueId, bidStatus: "cancelled_by_company" });
  await markBidAsSeen({ userType, companyBidRequestUniqueId });
  await getBids({ userType, bidStatus: "cancelled_by_company" });
  await deleteBid({ userType, companyBidRequestUniqueId });
  console.log("── Bid CRUD Workflow complete ──\n");
};

// ── Company-scope isolation for bids ─────────────────────────────────────────
// A bid belongs to the company that submitted it. A non-member (the shipper
// who owns the batch, or any other authenticated role) must not be able to
// create a bid in that company's name or delete the company's existing bid.
const testBidCompanyScope = async ({
  companyUniqueId,
  companyBidRequestUniqueId,
  shipperRequestBatchUniqueId,
} = {}) => {
  const label = "AUTHZ company bid scope";
  const outsiderToken = usersData?.shipper?.token;
  const company = companyUniqueId || usersData?.companyAdmin?.companies?.[0]?.companyUniqueId;

  if (!outsiderToken || !company) {
    return report.skip(label, "shipper token or companyUniqueId missing");
  }

  const probe = (method, path, data) =>
    axios.request({
      method,
      url: backendURL + path,
      headers: { Authorization: "Bearer " + outsiderToken },
      data,
      validateStatus: () => true,
    });

  if (shipperRequestBatchUniqueId) {
    const submit = await probe(
      "post",
      COMPANY_BID_ENDPOINTS.CREATE_BID,
      {
        shipperRequestBatchUniqueId,
        companyUniqueId: company,
        proposedCostPerVehicle: "90000",
      },
    );
    if ([401, 403].includes(submit.status)) {
      report.guard(
        `${label} — shipper cannot submit a bid for the company`,
        submit.status,
      );
    } else {
      report.fail(
        `${label} — shipper bid submission unexpectedly returned ${submit.status}`,
      );
    }
  }

  if (companyBidRequestUniqueId) {
    const del = await probe(
      "delete",
      COMPANY_BID_ENDPOINTS.DELETE_BID.replace(
        ":companyBidRequestUniqueId",
        companyBidRequestUniqueId,
      ),
    );
    if ([401, 403].includes(del.status)) {
      report.guard(
        `${label} — shipper cannot delete the company's bid`,
        del.status,
      );
    } else {
      report.fail(
        `${label} — shipper bid deletion unexpectedly returned ${del.status}`,
      );
    }
  }
};

/**
 * Read the three bidding tab counts in one request.
 * The bidding page uses this for its tab badges.
 */
const getBidTabCounts = async ({ userType = "companyAdmin" } = {}) => {
  const token = usersData?.[userType]?.token;
  const company = usersData?.[userType]?.companies?.[0];
  if (!token || !company) return null;
  const url =
    backendURL +
    COMPANY_BID_ENDPOINTS.GET_BIDS_COUNTS +
    `?companyUniqueId=${company.companyUniqueId}`;
  const res = await axios.get(url, authConfig(token));
  return res.data?.data;
};

/**
 * The badge counter must come from the backend, not from counting rows.
 * Checks the shape, then that a shipper cancellation raises `cancelledUnseen`
 * by one and marking that bid as seen lowers it again.
 */
const testBidTabCounts = async () => {
  const label = "GET /api/company/bids/counts";
  console.log("\n── GET /api/company/bids/counts ──");

  try {
    const before = await getBidTabCounts();
    const fields = ["available", "submitted", "cancelledUnseen"];
    const shapeOk =
      before && fields.every((key) => typeof before[key] === "number");
    if (!shapeOk) {
      report.fail(`${label} — one request returns the three tab counts`);
      return;
    }
    report.pass(`${label} — one request returns the three tab counts`);

    // Use a submitted bid when one exists. Otherwise bid on an open load, so
    // the delta check always runs.
    const readSubmittedBid = async () => {
      await getBids({ bidStatus: "submitted" });
      const group = usersData.companyAdmin?.bids?.submitted?.[0];
      return group?.offers?.[0] || group;
    };

    let bid = await readSubmittedBid();
    if (!bid?.companyBidRequestUniqueId) {
      await getAvailableBids({});
      const created = await participateInBid({});
      if (!created) {
        report.skip(
          `${label} — cancellation delta`,
          "no submitted or available bid to cancel",
        );
        return;
      }
      bid = await readSubmittedBid();
    }
    if (!bid?.companyBidRequestUniqueId) {
      report.skip(
        `${label} — cancellation delta`,
        "no submitted bid to cancel",
      );
      return;
    }

    const cancelled = await updateBidStatus({
      companyBidRequestUniqueId: bid.companyBidRequestUniqueId,
      bidStatus: "cancelled_by_company",
    });
    if (!cancelled) {
      report.skip(`${label} — cancellation delta`, "cancel call failed");
      return;
    }

    const afterCancel = await getBidTabCounts();
    if (afterCancel?.cancelledUnseen === before.cancelledUnseen + 1) {
      report.pass(`${label} — cancellation raises cancelledUnseen by 1`);
    } else {
      report.fail(
        `${label} — cancellation count ${afterCancel?.cancelledUnseen}, expected ${before.cancelledUnseen + 1}`,
      );
    }

    await markBidAsSeen({
      companyBidRequestUniqueId: bid.companyBidRequestUniqueId,
    });
    const afterSeen = await getBidTabCounts();
    if (afterSeen?.cancelledUnseen === before.cancelledUnseen) {
      report.pass(`${label} — Seen lowers cancelledUnseen by 1`);
    } else {
      report.fail(
        `${label} — seen count ${afterSeen?.cancelledUnseen}, expected ${before.cancelledUnseen}`,
      );
    }

    // Clean up the probe bid so a re-run starts from the same state.
    await deleteBid({
      companyBidRequestUniqueId: bid.companyBidRequestUniqueId,
    });
  } catch (error) {
    report.fail(label, error);
  }
};

const testGetCompanyBids = async () => {
  const token = usersData?.companyAdmin?.token;
  if (!token) {
    console.log("⏩ GET /api/company/bids: no company admin token");
    return;
  }
  console.log("\n── GET /api/company/bids ──");
  try {
    const res = await axios.get(
      backendURL + "/api/company/bids",
      authConfig(token),
    );
    console.log(`✅ GET /api/company/bids — ${res.data?.message || "ok"}`);
  } catch (error) {
    console.error("❌ GET /api/company/bids:", error.response?.data?.error || error.message);
  }
};

module.exports = {
  getBids,
  getAvailableBids,
  participateInBid,
  acceptCompanyOffer,
  initiateCompanyBiddingWorkFlow,
  updateBidStatus,
  deleteBid,
  markBidAsSeen,
  testBidCRUDWorkflow,
  testBidCompanyScope,
  testBidTabCounts,
  testGetCompanyBids,
};
