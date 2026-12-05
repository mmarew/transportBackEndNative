"use strict";

jest.mock("axios", () => ({
  get: jest.fn(),
}));
jest.mock("../Middleware/Database.config", () => ({
  pool: {
    query: jest.fn(),
  },
}));
jest.mock("../Utils/Config", () => ({
  REDIS: { URL: "redis://localhost:6379" },
  OSRM_BASE_URL: "https://osrm.test",
  OSRM_TIMEOUT_MS: 1000,
  ROUTE_CORRIDOR_RADIUS_KM: 25,
  ROUTE_CORRIDOR_SAMPLE_KM: 25,
  ROUTE_CORRIDOR_BEHIND_KM: 25,
  NODE_ENV: "test",
}));
jest.mock("../Utils/logger", () => ({
  error: jest.fn(),
}));
jest.mock("../Utils/polyline", () => ({
  decodePolyline: jest.fn(() => [
    [0, 0],
    [1, 0],
  ]),
}));

const axios = require("axios");
const { pool } = require("../Middleware/Database.config");
const { decodePolyline } = require("../Utils/polyline");
const { getAllActiveRequests } = require("../Services/ShipperRequest/readActive.service");

describe("route-mode active jobs direction", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    axios.get.mockResolvedValue({
      data: { code: "Ok", routes: [{ geometry: "test-route" }] },
    });
    decodePolyline.mockReturnValue([
      [0, 0],
      [1, 0],
    ]);
    pool.query.mockResolvedValue([
      [
        {
          shipperRequestUniqueId: "forward",
          originLatitude: 0,
          originLongitude: 0.2,
          destinationLatitude: 0,
          destinationLongitude: 0.8,
        },
        {
          shipperRequestUniqueId: "reverse",
          originLatitude: 0,
          originLongitude: 0.8,
          destinationLatitude: 0,
          destinationLongitude: 0.2,
        },
        {
          shipperRequestUniqueId: "off-route-destination",
          originLatitude: 0,
          originLongitude: 0.2,
          destinationLatitude: 0.5,
          destinationLongitude: 0.2,
        },
      ],
    ]);
  });

  it("keeps only jobs with both endpoints on-route and in the requested direction", async () => {
    const result = await getAllActiveRequests({
      requestMode: "individual_target",
      startLat: 0,
      startLng: 0,
      endLat: 0,
      endLng: 1,
      driverLatitude: 0,
      driverLongitude: 0,
      page: 1,
      limit: 10,
    });

    expect(result.data.map((job) => job.shipperRequestUniqueId)).toEqual(["forward"]);
  });
});
