"use strict";

const mockQuery = jest.fn();
const mockAssertCompanyAccess = jest.fn();

jest.mock("../Services/CompanyHelper.service", () => ({
  db: () => ({ query: (...args) => mockQuery(...args) }),
  assertCompanyAccess: (...args) => mockAssertCompanyAccess(...args),
}));
jest.mock("../Config/redis.config", () => ({ redis: null }));

const locationStore = require("../Utils/CompanyVehicleLocationStore");
const {
  getFleetVehicleLocation,
  recordCompanyVehicleLocationFromJourney,
  clearJourneyCacheForTests,
} = require("../Services/CompanyFleetLocation.service");

const fleetRows = [
  [
    {
      companyVehicleUniqueId: "cv-1",
      companyUniqueId: "company-1",
      vehicleUniqueId: "veh-1",
    },
  ],
];

describe("CompanyFleetLocation", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    locationStore.clearForTests();
    clearJourneyCacheForTests();
  });

  test("denies a caller who is not a member of the fleet company", async () => {
    mockQuery.mockResolvedValueOnce(fleetRows);
    mockAssertCompanyAccess.mockRejectedValueOnce(
      Object.assign(new Error("Access Denied"), { statusCode: 403 }),
    );

    await expect(
      getFleetVehicleLocation("cv-1", { userUniqueId: "outsider" }),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(mockAssertCompanyAccess).toHaveBeenCalledWith(
      { userUniqueId: "outsider" },
      "company-1",
    );
  });

  test("returns null data when the vehicle has no stored location", async () => {
    mockQuery.mockResolvedValueOnce(fleetRows);
    mockAssertCompanyAccess.mockResolvedValueOnce("company-1");

    const result = await getFleetVehicleLocation("cv-1", {
      userUniqueId: "member-1",
    });

    expect(result.data).toBeNull();
  });

  test("returns fresh location with stale=false", async () => {
    mockQuery.mockResolvedValueOnce(fleetRows);
    mockAssertCompanyAccess.mockResolvedValueOnce("company-1");
    await locationStore.saveCompanyVehicleLocation({
      companyVehicleUniqueId: "cv-1",
      latitude: 9.03,
      longitude: 38.74,
      journeyDecisionUniqueId: "jd-1",
    });

    const result = await getFleetVehicleLocation("cv-1", {
      userUniqueId: "member-1",
    });

    expect(result.data).toMatchObject({
      companyVehicleUniqueId: "cv-1",
      latitude: 9.03,
      longitude: 38.74,
      stale: false,
    });
    expect(result.data.ageSeconds).toBeGreaterThanOrEqual(0);
  });

  test("marks a 6-minute-old fix as stale", async () => {
    mockQuery.mockResolvedValueOnce(fleetRows);
    mockAssertCompanyAccess.mockResolvedValueOnce("company-1");
    await locationStore.saveCompanyVehicleLocation({
      companyVehicleUniqueId: "cv-1",
      latitude: 9.03,
      longitude: 38.74,
      recordedAt: new Date(Date.now() - 6 * 60 * 1000).toISOString(),
    });

    const result = await getFleetVehicleLocation("cv-1", {
      userUniqueId: "member-1",
    });

    expect(result.data.stale).toBe(true);
    expect(result.data.ageSeconds).toBeGreaterThanOrEqual(360);
  });

  test("stores a journey fix under the assigned company fleet vehicle", async () => {
    mockQuery.mockResolvedValueOnce([[{ companyVehicleUniqueId: "cv-1" }]]);

    const stored = await recordCompanyVehicleLocationFromJourney({
      journeyDecisionUniqueId: "jd-1",
      latitude: 9.03,
      longitude: 38.74,
    });

    expect(stored).toBe(true);
    const record = await locationStore.getCompanyVehicleLocation("cv-1");
    expect(record).toMatchObject({
      companyVehicleUniqueId: "cv-1",
      journeyDecisionUniqueId: "jd-1",
      latitude: 9.03,
      longitude: 38.74,
    });
  });

  test("does nothing for an individual-driver journey", async () => {
    mockQuery.mockResolvedValueOnce([[]]);

    const stored = await recordCompanyVehicleLocationFromJourney({
      journeyDecisionUniqueId: "jd-individual",
      latitude: 9.03,
      longitude: 38.74,
    });

    expect(stored).toBe(false);
  });
});
