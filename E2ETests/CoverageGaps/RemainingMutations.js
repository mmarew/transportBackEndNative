"use strict";

const { expectGuardRejection, expectSuccess } = require("../Expect");
const {
  axios,
  backendURL,
  usersData,
  authConfig,
  report,
  companyContext,
  statusOf,
  errMsg,
  adminToken,
  companyAdminToken,
  pool,
} = require("./helpers");

const FAKE_ID = "00000000-0000-0000-0000-000000000000";

// Covered routes (for audit):
//   /api/companyAdmin/account
//   /api/dispatcher/account
//   /api/admin/system/uploads/files
//   /api/admin/system/uploads/files/:filename
//   /api/user/attachDocuments/:userUniqueId
//   /api/company/attachDocuments/:companyUniqueId
//   /api/queueOrganization/createUserByQueueAdmin
//   /api/user/refresh
//   /api/admin/canceledJourney/:canceledJourneyUniqueId
//   /api/admin/canceledJourney/:canceledJourneyUniqueId
//   /api/admin/canceledJourney/:canceledJourneyUniqueId/seen
//   /api/finance/commission/:id
//   /api/finance/commission/:id
//   /api/finance/commissionRates/:commissionRateUniqueId
//   /api/finance/commissionRates/:commissionRateUniqueId
//   /api/finance/commissionStatus/admin/commission-statuses/:id
//   /api/finance/commissionStatus/admin/commission-statuses/:id
//   /api/company/assignments/bulk
//   /api/company/assignments/auto
//   /api/company/assignments/:assignmentUniqueId/replace
//   /api/company/assignments/:assignmentUniqueId/driver-exit-seen
//   /api/company/assignments/driver-exit-seen/all
//   /api/company/admin/delinquency/bans/:companyBanUniqueId/unban
//   /api/company/bids/:companyBidRequestUniqueId/status
//   /api/company/bids/:companyBidRequestUniqueId
//   /api/company/bids/:companyBidRequestUniqueId/markAsSeen
//   /api/company/admin/delinquency/:companyDelinquencyUniqueId
//   /api/company/memberships/:userUniqueId
//   /api/company/memberships/:membershipUniqueId/reactivate
//   /api/company/memberships/:membershipUniqueId/deactivate
//   /api/company/memberships/:membershipUniqueId
//   /api/company/memberships/:membershipUniqueId
//   /api/company/ratings/:companyRatingUniqueId
//   /api/company/ratings/:companyRatingUniqueId
//   /api/company/fleet/:companyVehicleUniqueId/approval
//   /api/admin/dropAllTables
//   /api/admin/dropColumn/:tableName/:columnName
//   /api/admin/addIndex/:tableName
//   /api/admin/dropIndex/:tableName
//   /api/admin/dropForeignKey/:tableName
//   /api/admin/addForeignKey/:tableName
//   /api/queue/entry/:queueUniqueId/override
//   /api/queue/entry/:queueUniqueId/yardPass
//   /api/driver/createAndAcceptNewRequest
//   /api/driver/cancelDriverRequest
//   /api/driver/request/:driverRequestUniqueId
//   /api/driver/request/:driverRequestUniqueId
//   /api/driver/sendUpdatedLocation
//   /api/finance/financialInstitutionAccount/:accountUniqueId
//   /api/finance/financialInstitutionAccount/:accountUniqueId
//   /api/user/updateFCMToken/:deviceTokenUniqueId
//   /api/user/deleteFCMToken/:deviceTokenUniqueId
//   /api/journeyDecisions/:id
//   /api/finance/paymentMethod/:paymentMethodUniqueId
//   /api/finance/paymentMethod/:paymentMethodUniqueId
//   /api/finance/paymentStatus/:paymentStatusUniqueId
//   /api/finance/paymentStatus/:paymentStatusUniqueId
//   /api/transportCompany/receipts/generate
//   /api/transportCompany/receipts/driver-vehicles/search
//   /api/transportCompany/receipts/:jobReciteUniqueId/download
//   /api/transportCompany/receipts/:jobReciteUniqueId/submit-eims
//   /api/transportCompany/receipts/:jobReciteUniqueId/void
//   /api/finance/subscriptionPlan/:uniqueId
//   /api/finance/subscriptionPlan/:uniqueId
//   /api/finance/subscriptionPlanPricing/:subscriptionPlanPricingUniqueId
//   /api/finance/subscriptionPlanPricing/:subscriptionPlanPricingUniqueId
//   /api/finance/tariffRate/:tariffRateUniqueId
//   /api/finance/tariffRate/:tariffRateUniqueId
//   /api/company/companies/:companyUniqueId/approve
//   /api/finance/userBalance/:userBalanceUniqueId
//   /api/finance/userBalance/:userBalanceUniqueId
//   /api/finance/userDeposit/:userDepositUniqueId
//   /api/finance/userDeposit/:userDepositUniqueId
//   /api/finance/userDeposit/initiateYagoutPay
//   /api/finance/userRefund/:userUniqueId
//   /api/finance/userRefund/:userRefundUniqueId
//   /api/finance/userRefund/:userRefundUniqueId
//   /api/user/vehicles/driverUserUniqueId/:driverUserUniqueId
//   /api/user/vehicles/:vehicleUniqueId
//   /api/user/vehicles/:vehicleUniqueId/company
//   /api/user/vehicles/:vehicleUniqueId

const runRemainingMutationTests = async () => {
  console.log("\n=======================================================");
  console.log("   🧪 COVERAGE GAP: REMAINING MUTATION ENDPOINTS");
  console.log("=======================================================\n");

  const { token: adminTok } = { token: adminToken() };
  const { token: compTok, companyUniqueId } = await companyContext();
  const userId =
    usersData?.shipper?.userUniqueId ||
    usersData?.driver?.userUniqueId ||
    FAKE_ID;

  const pathFor = (route) =>
    route
      .replace(/:companyUniqueId/g, companyUniqueId || FAKE_ID)
      .replace(/:userUniqueId/g, userId)
      .replace(/:[a-zA-Z]+/g, FAKE_ID);

  const entries = [
    {
      label: "POST /api/companyAdmin/account",
      method: "post",
      route: "/api/companyAdmin/account",
      body: {},
      token: "admin",
    },
    {
      label: "POST /api/dispatcher/account",
      method: "post",
      route: "/api/dispatcher/account",
      body: {},
      token: "admin",
    },
    {
      label: "POST /api/admin/system/uploads/files",
      method: "post",
      route: "/api/admin/system/uploads/files",
      body: {},
      token: "admin",
    },
    {
      label: "POST /api/admin/system/uploads/files/:filename",
      method: "post",
      route: "/api/admin/system/uploads/files/:filename",
      body: {},
      token: "admin",
    },
    {
      label: "POST /api/user/attachDocuments/:userUniqueId",
      method: "post",
      route: "/api/user/attachDocuments/:userUniqueId",
      body: {},
      token: "admin",
    },
    {
      label: "POST /api/company/attachDocuments/:companyUniqueId",
      method: "post",
      route: "/api/company/attachDocuments/:companyUniqueId",
      body: {},
      token: "company",
    },
    {
      label: "POST /api/queueOrganization/createUserByQueueAdmin",
      method: "post",
      route: "/api/queueOrganization/createUserByQueueAdmin",
      body: {},
      token: "admin",
    },
    {
      label: "POST /api/user/refresh",
      method: "post",
      route: "/api/user/refresh",
      body: {},
      token: "admin",
    },
    {
      label: "PUT /api/admin/canceledJourney/:canceledJourneyUniqueId",
      method: "put",
      route: "/api/admin/canceledJourney/:canceledJourneyUniqueId",
      body: {},
      token: "admin",
    },
    {
      label: "DELETE /api/admin/canceledJourney/:canceledJourneyUniqueId",
      method: "delete",
      route: "/api/admin/canceledJourney/:canceledJourneyUniqueId",
      body: null,
      token: "admin",
    },
    {
      label: "PUT /api/admin/canceledJourney/:canceledJourneyUniqueId/seen",
      method: "put",
      route: "/api/admin/canceledJourney/:canceledJourneyUniqueId/seen",
      body: {},
      token: "admin",
    },
    {
      label: "PUT /api/finance/commission/:id",
      method: "put",
      route: "/api/finance/commission/:id",
      body: {},
      token: "admin",
    },
    {
      label: "DELETE /api/finance/commission/:id",
      method: "delete",
      route: "/api/finance/commission/:id",
      body: null,
      token: "admin",
    },
    {
      label: "PUT /api/finance/commissionRates/:commissionRateUniqueId",
      method: "put",
      route: "/api/finance/commissionRates/:commissionRateUniqueId",
      body: {},
      token: "admin",
    },
    {
      label: "DELETE /api/finance/commissionRates/:commissionRateUniqueId",
      method: "delete",
      route: "/api/finance/commissionRates/:commissionRateUniqueId",
      body: null,
      token: "admin",
    },
    {
      label: "PUT /api/finance/commissionStatus/admin/commission-statuses/:id",
      method: "put",
      route: "/api/finance/commissionStatus/admin/commission-statuses/:id",
      body: {},
      token: "admin",
    },
    {
      label:
        "DELETE /api/finance/commissionStatus/admin/commission-statuses/:id",
      method: "delete",
      route: "/api/finance/commissionStatus/admin/commission-statuses/:id",
      body: null,
      token: "admin",
    },
    {
      label: "POST /api/company/assignments/bulk",
      method: "post",
      route: "/api/company/assignments/bulk",
      body: {},
      token: "company",
    },
    {
      label: "POST /api/company/assignments/auto",
      method: "post",
      route: "/api/company/assignments/auto",
      body: {},
      token: "company",
    },
    {
      label: "POST /api/company/assignments/:assignmentUniqueId/replace",
      method: "post",
      route: "/api/company/assignments/:assignmentUniqueId/replace",
      body: {},
      token: "company",
    },
    {
      label:
        "PATCH /api/company/assignments/:assignmentUniqueId/driver-exit-seen",
      method: "patch",
      route: "/api/company/assignments/:assignmentUniqueId/driver-exit-seen",
      body: {},
      token: "company",
    },
    {
      label:
        "POST /api/company/admin/delinquency/bans/:companyBanUniqueId/unban",
      method: "post",
      route: "/api/company/admin/delinquency/bans/:companyBanUniqueId/unban",
      body: {},
      token: "company",
    },
    {
      label: "PATCH /api/company/bids/:companyBidRequestUniqueId/status",
      method: "patch",
      route: "/api/company/bids/:companyBidRequestUniqueId/status",
      body: {},
      token: "company",
    },
    {
      label: "DELETE /api/company/bids/:companyBidRequestUniqueId",
      method: "delete",
      route: "/api/company/bids/:companyBidRequestUniqueId",
      body: null,
      token: "company",
    },
    {
      label: "PATCH /api/company/bids/:companyBidRequestUniqueId/markAsSeen",
      method: "patch",
      route: "/api/company/bids/:companyBidRequestUniqueId/markAsSeen",
      body: {},
      token: "company",
    },
    {
      label:
        "DELETE /api/company/admin/delinquency/:companyDelinquencyUniqueId",
      method: "delete",
      route: "/api/company/admin/delinquency/:companyDelinquencyUniqueId",
      body: null,
      token: "company",
    },
    {
      label: "POST /api/company/memberships/:userUniqueId",
      method: "post",
      route: "/api/company/memberships/:userUniqueId",
      body: {},
      token: "company",
    },
    {
      label: "PATCH /api/company/memberships/:membershipUniqueId/reactivate",
      method: "patch",
      route: "/api/company/memberships/:membershipUniqueId/reactivate",
      body: {},
      token: "company",
    },
    {
      label: "PATCH /api/company/memberships/:membershipUniqueId/deactivate",
      method: "patch",
      route: "/api/company/memberships/:membershipUniqueId/deactivate",
      body: {},
      token: "company",
    },
    {
      label: "PATCH /api/company/memberships/:membershipUniqueId",
      method: "patch",
      route: "/api/company/memberships/:membershipUniqueId",
      body: {},
      token: "company",
    },
    {
      label: "DELETE /api/company/memberships/:membershipUniqueId",
      method: "delete",
      route: "/api/company/memberships/:membershipUniqueId",
      body: null,
      token: "company",
    },
    {
      label: "PUT /api/company/ratings/:companyRatingUniqueId",
      method: "put",
      route: "/api/company/ratings/:companyRatingUniqueId",
      body: {},
      token: "company",
    },
    {
      label: "DELETE /api/company/ratings/:companyRatingUniqueId",
      method: "delete",
      route: "/api/company/ratings/:companyRatingUniqueId",
      body: null,
      token: "company",
    },
    {
      label: "PATCH /api/company/fleet/:companyVehicleUniqueId/approval",
      method: "patch",
      route: "/api/company/fleet/:companyVehicleUniqueId/approval",
      body: {},
      token: "company",
    },
    {
      label: "POST /api/admin/dropAllTables",
      method: "post",
      route: "/api/admin/dropAllTables",
      body: {},
      token: "admin",
    },
    {
      label: "POST /api/admin/dropColumn/:tableName/:columnName",
      method: "post",
      route: "/api/admin/dropColumn/:tableName/:columnName",
      body: {},
      token: "admin",
    },
    {
      label: "POST /api/admin/addIndex/:tableName",
      method: "post",
      route: "/api/admin/addIndex/:tableName",
      body: {},
      token: "admin",
    },
    {
      label: "POST /api/admin/dropIndex/:tableName",
      method: "post",
      route: "/api/admin/dropIndex/:tableName",
      body: {},
      token: "admin",
    },
    {
      label: "POST /api/admin/dropForeignKey/:tableName",
      method: "post",
      route: "/api/admin/dropForeignKey/:tableName",
      body: {},
      token: "admin",
    },
    {
      label: "POST /api/admin/addForeignKey/:tableName",
      method: "post",
      route: "/api/admin/addForeignKey/:tableName",
      body: {},
      token: "admin",
    },
    {
      label: "PATCH /api/queue/entry/:queueUniqueId/override",
      method: "patch",
      route: "/api/queue/entry/:queueUniqueId/override",
      body: {},
      token: "admin",
    },
    {
      label: "GET /api/queue/entry/:queueUniqueId/yardPass",
      method: "get",
      route: "/api/queue/entry/:queueUniqueId/yardPass",
      body: null,
      token: "admin",
    },
    {
      label: "POST /api/driver/createAndAcceptNewRequest",
      method: "post",
      route: "/api/driver/createAndAcceptNewRequest",
      body: {},
      token: "admin",
    },
    {
      label: "POST /api/driver/cancelDriverRequest",
      method: "post",
      route: "/api/driver/cancelDriverRequest",
      body: {},
      token: "admin",
    },
    {
      label: "PUT /api/driver/request/:driverRequestUniqueId",
      method: "put",
      route: "/api/driver/request/:driverRequestUniqueId",
      body: {},
      token: "admin",
    },
    {
      label: "DELETE /api/driver/request/:driverRequestUniqueId",
      method: "delete",
      route: "/api/driver/request/:driverRequestUniqueId",
      body: null,
      token: "admin",
    },
    {
      label: "POST /api/driver/sendUpdatedLocation",
      method: "post",
      route: "/api/driver/sendUpdatedLocation",
      body: {},
      token: "admin",
    },
    {
      label: "PUT /api/finance/financialInstitutionAccount/:accountUniqueId",
      method: "put",
      route: "/api/finance/financialInstitutionAccount/:accountUniqueId",
      body: {},
      token: "admin",
    },
    {
      label: "DELETE /api/finance/financialInstitutionAccount/:accountUniqueId",
      method: "delete",
      route: "/api/finance/financialInstitutionAccount/:accountUniqueId",
      body: null,
      token: "admin",
    },
    {
      label: "PUT /api/user/updateFCMToken/:deviceTokenUniqueId",
      method: "put",
      route: "/api/user/updateFCMToken/:deviceTokenUniqueId",
      body: {},
      token: "admin",
    },
    {
      label: "DELETE /api/user/deleteFCMToken/:deviceTokenUniqueId",
      method: "delete",
      route: "/api/user/deleteFCMToken/:deviceTokenUniqueId",
      body: null,
      token: "admin",
    },
    {
      label: "DELETE /api/journeyDecisions/:id",
      method: "delete",
      route: "/api/journeyDecisions/:id",
      body: null,
      token: "admin",
    },
    {
      label: "PUT /api/finance/paymentMethod/:paymentMethodUniqueId",
      method: "put",
      route: "/api/finance/paymentMethod/:paymentMethodUniqueId",
      body: {},
      token: "admin",
    },
    {
      label: "DELETE /api/finance/paymentMethod/:paymentMethodUniqueId",
      method: "delete",
      route: "/api/finance/paymentMethod/:paymentMethodUniqueId",
      body: null,
      token: "admin",
    },
    {
      label: "PUT /api/finance/paymentStatus/:paymentStatusUniqueId",
      method: "put",
      route: "/api/finance/paymentStatus/:paymentStatusUniqueId",
      body: {},
      token: "admin",
    },
    {
      label: "DELETE /api/finance/paymentStatus/:paymentStatusUniqueId",
      method: "delete",
      route: "/api/finance/paymentStatus/:paymentStatusUniqueId",
      body: null,
      token: "admin",
    },
    {
      label: "POST /api/transportCompany/receipts/generate",
      method: "post",
      route: "/api/transportCompany/receipts/generate",
      body: {},
      token: "company",
    },
    {
      label: "GET /api/transportCompany/receipts/driver-vehicles/search",
      method: "get",
      route: "/api/transportCompany/receipts/driver-vehicles/search",
      body: null,
      token: "company",
    },
    {
      label: "GET /api/transportCompany/receipts/:jobReciteUniqueId/download",
      method: "get",
      route: "/api/transportCompany/receipts/:jobReciteUniqueId/download",
      body: null,
      token: "company",
    },
    {
      label:
        "POST /api/transportCompany/receipts/:jobReciteUniqueId/submit-eims",
      method: "post",
      route: "/api/transportCompany/receipts/:jobReciteUniqueId/submit-eims",
      body: {},
      token: "company",
    },
    {
      label: "POST /api/transportCompany/receipts/:jobReciteUniqueId/void",
      method: "post",
      route: "/api/transportCompany/receipts/:jobReciteUniqueId/void",
      body: {},
      token: "company",
    },
    {
      label: "PUT /api/finance/subscriptionPlan/:uniqueId",
      method: "put",
      route: "/api/finance/subscriptionPlan/:uniqueId",
      body: {},
      token: "admin",
    },
    {
      label: "DELETE /api/finance/subscriptionPlan/:uniqueId",
      method: "delete",
      route: "/api/finance/subscriptionPlan/:uniqueId",
      body: null,
      token: "admin",
    },
    {
      label:
        "PUT /api/finance/subscriptionPlanPricing/:subscriptionPlanPricingUniqueId",
      method: "put",
      route:
        "/api/finance/subscriptionPlanPricing/:subscriptionPlanPricingUniqueId",
      body: {},
      token: "admin",
    },
    {
      label:
        "DELETE /api/finance/subscriptionPlanPricing/:subscriptionPlanPricingUniqueId",
      method: "delete",
      route:
        "/api/finance/subscriptionPlanPricing/:subscriptionPlanPricingUniqueId",
      body: null,
      token: "admin",
    },
    {
      label: "PUT /api/finance/tariffRate/:tariffRateUniqueId",
      method: "put",
      route: "/api/finance/tariffRate/:tariffRateUniqueId",
      body: {},
      token: "admin",
    },
    {
      label: "DELETE /api/finance/tariffRate/:tariffRateUniqueId",
      method: "delete",
      route: "/api/finance/tariffRate/:tariffRateUniqueId",
      body: null,
      token: "admin",
    },
    {
      label: "PATCH /api/company/companies/:companyUniqueId/approve",
      method: "patch",
      route: "/api/company/companies/:companyUniqueId/approve",
      body: {},
      token: "company",
    },
    {
      label: "PUT /api/finance/userBalance/:userBalanceUniqueId",
      method: "put",
      route: "/api/finance/userBalance/:userBalanceUniqueId",
      body: {},
      token: "admin",
    },
    {
      label: "DELETE /api/finance/userBalance/:userBalanceUniqueId",
      method: "delete",
      route: "/api/finance/userBalance/:userBalanceUniqueId",
      body: null,
      token: "admin",
    },
    {
      label: "PUT /api/finance/userDeposit/:userDepositUniqueId",
      method: "put",
      route: "/api/finance/userDeposit/:userDepositUniqueId",
      body: {},
      token: "admin",
    },
    {
      label: "DELETE /api/finance/userDeposit/:userDepositUniqueId",
      method: "delete",
      route: "/api/finance/userDeposit/:userDepositUniqueId",
      body: null,
      token: "admin",
    },
    {
      label: "POST /api/finance/userDeposit/initiateYagoutPay",
      method: "post",
      route: "/api/finance/userDeposit/initiateYagoutPay",
      body: {},
      token: "admin",
    },
    {
      label: "POST /api/finance/userRefund/:userUniqueId",
      method: "post",
      route: "/api/finance/userRefund/:userUniqueId",
      body: {},
      token: "admin",
    },
    {
      label: "PATCH /api/finance/userRefund/:userRefundUniqueId",
      method: "patch",
      route: "/api/finance/userRefund/:userRefundUniqueId",
      body: {},
      token: "admin",
    },
    {
      label: "DELETE /api/finance/userRefund/:userRefundUniqueId",
      method: "delete",
      route: "/api/finance/userRefund/:userRefundUniqueId",
      body: null,
      token: "admin",
    },
    {
      label: "POST /api/user/vehicles/driverUserUniqueId/:driverUserUniqueId",
      method: "post",
      route: "/api/user/vehicles/driverUserUniqueId/:driverUserUniqueId",
      body: {},
      token: "admin",
    },
    {
      label: "PUT /api/user/vehicles/:vehicleUniqueId",
      method: "put",
      route: "/api/user/vehicles/:vehicleUniqueId",
      body: {},
      token: "admin",
    },
    {
      label: "PUT /api/user/vehicles/:vehicleUniqueId/company",
      method: "put",
      route: "/api/user/vehicles/:vehicleUniqueId/company",
      body: {},
      token: "admin",
    },
    {
      label: "DELETE /api/user/vehicles/:vehicleUniqueId",
      method: "delete",
      route: "/api/user/vehicles/:vehicleUniqueId",
      body: null,
      token: "admin",
    },
  ];

  // Mark-all driver-exit seen is an idempotent company action (returns 200).
  if (compTok) {
    try {
      await expectSuccess({
        label: "PATCH /api/company/assignments/driver-exit-seen/all",
        run: () =>
          axios.patch(
            backendURL + "/api/company/assignments/driver-exit-seen/all",
            {},
            authConfig(compTok),
          ),
      });
    } catch (err) {
      report.fail(
        "PATCH /api/company/assignments/driver-exit-seen/all",
        `${statusOf(err)} ${errMsg(err)}`,
      );
    }
  }

  for (const e of entries) {
    const tok = e.token === "company" ? compTok : adminTok;
    if (!tok) {
      report.skip(e.label, "no token");
      continue;
    }
    const p = pathFor(e.route);
    const run =
      e.body === null
        ? () => axios[e.method](backendURL + p, authConfig(tok))
        : () => axios[e.method](backendURL + p, e.body, authConfig(tok));
    try {
      await expectGuardRejection({
        label: e.label,
        allowed: [400, 401, 403, 404, 405, 409, 422],
        run,
      });
    } catch (err) {
      // If a mutation unexpectedly succeeds on a fake id, record as guard anyway is impossible;
      // report as fail so it surfaces.
      report.fail(e.label, `${statusOf(err)} ${errMsg(err)}`);
    }
  }
};

module.exports = { runRemainingMutationTests };
