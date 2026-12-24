const VEHICLE_ENDPOINTS = {
  CREATE_VEHICLE: "/api/user/vehicles/driverUserUniqueId/:driverUserUniqueId",
  GET_ALL_VEHICLES: "/api/vehicles",
  UPDATE_VEHICLE: "/api/user/vehicles/:vehicleUniqueId",
  UPDATE_VEHICLE_COMPANY: "/api/user/vehicles/:vehicleUniqueId/company",
  DELETE_VEHICLE: "/api/user/vehicles/:vehicleUniqueId",
};

module.exports = {
  VEHICLE_ENDPOINTS,
};
