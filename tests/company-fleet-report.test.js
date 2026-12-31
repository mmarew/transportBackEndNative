"use strict";

const mockQuery = jest.fn();
const mockResolveCompany = jest.fn();

jest.mock("../Services/CompanyHelper.service", () => ({
  db: () => ({ query: (...args) => mockQuery(...args) }),
}));
jest.mock("../Services/CompanyFinance/companyFinance.service", () => ({
  resolveCompanyUniqueIdForUser: (...args) => mockResolveCompany(...args),
}));

const {
  getFleetReport,
  normalizeDateRange,
  sumRouteDistances,
  haversineKm,
} = require("../Services/CompanyFleetReport.service");

const fleetRows = [
  [
    {
      companyVehicleUniqueId: "cv-1",
      vehicleUniqueId: "veh-1",
      licensePlate: "AA-001",
      vehicleTypeName: "Truck",
    },
    {
      companyVehicleUniqueId: "cv-2",
      vehicleUniqueId: "veh-2",
      licensePlate: "AA-002",
      vehicleTypeName: "Truck",
    },
  ],
];
const utilizationRows = [
  [
    { vehicleUniqueId: "veh-1", trips: 2, activeDays: 2 },
    { vehicleUniqueId: "veh-2", trips: 0, activeDays: 0 },
  ],
];
const routeRows = [
  [
    { vehicleUniqueId: "veh-1", journeyUniqueId: "j-1", latitude: 9.0, longitude: 38.7 },
    { vehicleUniqueId: "veh-1", journeyUniqueId: "j-1", latitude: 9.1, longitude: 38.7 },
    { vehicleUniqueId: "veh-1", journeyUniqueId: "j-2", latitude: 9.1, longitude: 38.7 },
    { vehicleUniqueId: "veh-1", journeyUniqueId: "j-2", latitude: 9.1, longitude: 38.8 },
  ],
];
const expenseRows = [
  [
    { vehicleUniqueId: "veh-1", fuelCost: 1000, repairCost: 500 },
    { vehicleUniqueId: "veh-2", fuelCost: 100, repairCost: 0 },
  ],
];
const maintenanceRows = [
  [{ vehicleUniqueId: "veh-1", maintenanceCost: 250 }],
];

const queueQueries = () => {
  mockQuery
    .mockResolvedValueOnce(fleetRows)
    .mockResolvedValueOnce(utilizationRows)
    .mockResolvedValueOnce(routeRows)
    .mockResolvedValueOnce(expenseRows)
    .mockResolvedValueOnce(maintenanceRows);
};

describe("CompanyFleetReport", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockResolveCompany.mockResolvedValue("company-1");
  });

  test("combines trips, GPS distance, active days and costs per vehicle", async () => {
    queueQueries();

    const result = await getFleetReport(
      {
        companyUniqueId: "company-1",
        fromDate: "2026-01-01",
        toDate: "2026-01-31",
      },
      { userUniqueId: "member-1" },
    );

    const expectedDistance =
      haversineKm(9.0, 38.7, 9.1, 38.7) + haversineKm(9.1, 38.7, 9.1, 38.8);

    expect(result.data.fromDate).toBe("2026-01-01");
    expect(result.data.toDate).toBe("2026-01-31");
    expect(result.data.vehicles).toHaveLength(2);

    const first = result.data.vehicles[0];
    expect(first).toMatchObject({
      licensePlate: "AA-001",
      trips: 2,
      activeDays: 2,
      fuelCost: 1000,
      repairCost: 500,
      maintenanceCost: 250,
      totalCost: 1750,
    });
    expect(first.distanceKm).toBeCloseTo(expectedDistance, 1);

    const second = result.data.vehicles[1];
    expect(second).toMatchObject({
      licensePlate: "AA-002",
      trips: 0,
      distanceKm: 0,
      fuelCost: 100,
      repairCost: 0,
      maintenanceCost: 0,
      totalCost: 100,
      costPerKm: null,
    });

    expect(result.data.totals).toMatchObject({
      trips: 2,
      activeDays: 2,
      fuelCost: 1100,
      repairCost: 500,
      maintenanceCost: 250,
      totalCost: 1850,
    });
    expect(result.data.totals.distanceKm).toBeCloseTo(expectedDistance, 1);
  });

  test("does not add a distance jump between different journeys", () => {
    const distance = sumRouteDistances([
      { vehicleUniqueId: "veh-1", journeyUniqueId: "j-1", latitude: 9.0, longitude: 38.7 },
      { vehicleUniqueId: "veh-1", journeyUniqueId: "j-1", latitude: 9.1, longitude: 38.7 },
      { vehicleUniqueId: "veh-1", journeyUniqueId: "j-2", latitude: 15.0, longitude: 45.0 },
      { vehicleUniqueId: "veh-1", journeyUniqueId: "j-2", latitude: 15.1, longitude: 45.0 },
    ]);
    const expected =
      haversineKm(9.0, 38.7, 9.1, 38.7) + haversineKm(15.0, 45.0, 15.1, 45.0);
    expect(distance.get("veh-1")).toBeCloseTo(expected, 5);
  });

  test("rejects a range where fromDate is after toDate", async () => {
    await expect(
      getFleetReport(
        {
          companyUniqueId: "company-1",
          fromDate: "2026-02-10",
          toDate: "2026-02-01",
        },
        { userUniqueId: "member-1" },
      ),
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test("defaults to a 30-day window ending today", () => {
    const range = normalizeDateRange({ toDate: "2026-03-31" });
    expect(range).toEqual({
      fromDate: "2026-03-02",
      toDate: "2026-03-31",
    });
  });
});
