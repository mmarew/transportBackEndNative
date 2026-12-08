const { testShipperOnboardingFlow } = require("../Shipper/Index");
const { createCompanyAdminFlow } = require("../Company");
const {
  initiateCompanyBiddingWorkFlow,
  acceptCompanyOffer,
  getBids,
  testBidCompanyScope,
} = require("../Company/BidManagement");
const { assignVehicleToCompany } = require("../Company/CompanyVehicle");
const { assignDrivers } = require("../Company/AssignDrivers");
const {
  getDriverJourneyStatus,
  acceptCompanyAssignment,
  startJourney,
  completeJourney,
} = require("../Driver/DriverJourneyStatus");
const { usersData } = require("../constants");

const runCompanyFlow = async () => {
  console.log("\n=======================================================");
  console.log("   🏢 STARTING COMPANY TARGET FLOW");
  console.log("=======================================================\n");

  await testShipperOnboardingFlow({
    userType: "shipper",
    requestMode: "company_target",
  });
  if (!usersData?.shipper?.token) throw new Error("Shipper token missing");

  await createCompanyAdminFlow({});

  // Fleet capacity gate: submitBid() now requires ≥1 active vehicle matching
  // the batch's vehicle type. Assign the vehicle BEFORE calling the bid workflow
  // so the test company passes the gate. Without this, the bid submission
  // returns 400 ("no active vehicles of the required type").
  await assignVehicleToCompany({});

  const bidToAccept = await initiateCompanyBiddingWorkFlow({
    userType: "companyAdmin",
  });
  if (!bidToAccept)
    throw new Error("Company failed to find or participate in a bid.");

  // Security regression: only active members of the bidding company may create
  // or delete its bids. The shipper who owns the batch is a non-member.
  await testBidCompanyScope({
    companyUniqueId: usersData?.companyAdmin?.companies?.[0]?.companyUniqueId,
    companyBidRequestUniqueId: bidToAccept?.companyBidRequestUniqueId,
    shipperRequestBatchUniqueId:
      bidToAccept?.shipperRequestBatchUniqueId || bidToAccept?.batchUniqueId,
  });

  await acceptCompanyOffer({ userType: "shipper", bid: bidToAccept });

  await getBids({ userType: "companyAdmin", bidStatus: "accepted_by_shipper" });
  const acceptedBid = usersData.companyAdmin.bids["accepted_by_shipper"]?.[0];
  if (!acceptedBid)
    throw new Error("No accepted company bid found to assign drivers.");

  await assignDrivers({ bid: acceptedBid });

  await getDriverJourneyStatus({ userType: "driver" });
  await acceptCompanyAssignment({ userType: "driver" });

  let driverStatus = await getDriverJourneyStatus({ userType: "driver" });
  if (driverStatus?.status === 4) {
    await startJourney({ userType: "driver" });
    driverStatus = await getDriverJourneyStatus({ userType: "driver" });
  }
  // Journey is "in transit" once it leaves acceptedByShipper (4). Complete it
  // (status 5-8 → 9) so delivery-confirmation tests run against a completed
  // journey instead of one stuck at journeyStarted (8).
  if ([5, 6, 7, 8].includes(driverStatus?.status)) {
    const jdId =
      usersData.driver.journeyStatus?.uniqueIds?.journeyDecisionUniqueId;
    if (jdId) usersData.driver.lastJourneyDecisionUniqueId = jdId;

    const jId =
      usersData.driver.journeyStatus?.uniqueIds?.journeyUniqueId;
    if (jId) usersData.driver.lastJourneyUniqueId = jId;

    const srId =
      usersData.driver.journeyStatus?.uniqueIds?.shipperRequestUniqueId;
    if (srId) usersData.driver.lastShipperRequestUniqueId = srId;

    await completeJourney({ userType: "driver" });
    driverStatus = await getDriverJourneyStatus({ userType: "driver" });
  }

  console.log("\n✅ COMPANY TARGET FLOW COMPLETED\n");
};

module.exports = { runCompanyFlow };
