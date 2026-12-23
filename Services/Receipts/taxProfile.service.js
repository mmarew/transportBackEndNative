"use strict";

const { v4: uuidv4 } = require("uuid");
const { getData } = require("../../CRUD/Read/ReadData");
const { insertData } = require("../../CRUD/Create/CreateData");
const { updateData } = require("../../CRUD/Update/Data.update");
const { currentDate } = require("../../Utils/CurrentDate");
const AppError = require("../../Utils/AppError");
const { usersRoles } = require("../../Utils/ListOfSeedData");

const DEFAULT_PROFILE = {
  vatRate: 15.0,
  vatMode: "exclusive",
  defaultCurrency: "ETB",
};

function assertAdmin(user) {
  const roleId = Number(user?.roleId);
  if (
    roleId !== Number(usersRoles.adminRoleId) &&
    roleId !== Number(usersRoles.supperAdminRoleId)
  ) {
    throw new AppError("Only system admin can manage the tax profile", AppError.FORBIDDEN);
  }
}

function validateProfileValues({ vatRate, vatMode, defaultCurrency, issuerTin }) {
  if (vatRate !== undefined && ![0, 15].includes(Number(vatRate))) {
    throw new AppError("vatRate must be 0 or 15", AppError.BAD_REQUEST);
  }
  if (vatMode !== undefined && !["inclusive", "exclusive"].includes(vatMode)) {
    throw new AppError("vatMode must be inclusive or exclusive", AppError.BAD_REQUEST);
  }
  if (defaultCurrency !== undefined && !/^[A-Z]{3}$/.test(String(defaultCurrency))) {
    throw new AppError("defaultCurrency must be a 3-letter currency code", AppError.BAD_REQUEST);
  }

  if (issuerTin !== undefined && issuerTin !== null && String(issuerTin).trim() !== "" && !/^[A-Za-z0-9-]{3,50}$/.test(String(issuerTin).trim())) {
    throw new AppError("issuerTin format is invalid", AppError.BAD_REQUEST);
  }
}

async function getPlatformTaxProfile() {
  const rows = await getData({
    tableName: "PlatformTaxProfile",
    conditions: {},
    limit: 1,
    orderBy: "platformTaxProfileId",
    orderDirection: "ASC",
  });
  if (rows?.[0]) return rows[0];
  return { ...DEFAULT_PROFILE, platformTaxProfileUniqueId: null };
}

async function upsertPlatformTaxProfile(data, userUniqueId) {
  validateProfileValues(data);
  const existing = await getData({
    tableName: "PlatformTaxProfile",
    conditions: {},
    limit: 1,
    orderBy: "platformTaxProfileId",
    orderDirection: "ASC",
  });
  const current = existing?.[0] || null;

  const payload = {
    vatRate: data.vatRate ?? current?.vatRate ?? DEFAULT_PROFILE.vatRate,
    vatMode: data.vatMode ?? current?.vatMode ?? DEFAULT_PROFILE.vatMode,
    defaultCurrency:
      data.defaultCurrency ?? current?.defaultCurrency ?? DEFAULT_PROFILE.defaultCurrency,
    issuerName: data.issuerName ?? current?.issuerName ?? null,
    issuerTin: data.issuerTin ?? current?.issuerTin ?? null,
    issuerVatRegistrationNumber:
      data.issuerVatRegistrationNumber ?? current?.issuerVatRegistrationNumber ?? null,
    issuerAddress: data.issuerAddress ?? current?.issuerAddress ?? null,
    issuerPhone: data.issuerPhone ?? current?.issuerPhone ?? null,
    updatedBy: userUniqueId || null,
    updatedAt: currentDate(),
  };

  if (current) {
    await updateData({
      tableName: "PlatformTaxProfile",
      conditions: { platformTaxProfileUniqueId: current.platformTaxProfileUniqueId },
      updateValues: payload,
    });
    const rows = await getData({
      tableName: "PlatformTaxProfile",
      conditions: { platformTaxProfileUniqueId: current.platformTaxProfileUniqueId },
      limit: 1,
    });
    return rows?.[0] || { ...current, ...payload };
  }

  const createPayload = {
    platformTaxProfileUniqueId: uuidv4(),
    ...payload,
    createdBy: userUniqueId || null,
    createdAt: currentDate(),
  };
  await insertData({ tableName: "PlatformTaxProfile", colAndVal: createPayload });
  const rows = await getData({
    tableName: "PlatformTaxProfile",
    conditions: { platformTaxProfileUniqueId: createPayload.platformTaxProfileUniqueId },
    limit: 1,
  });
  return rows?.[0] || createPayload;
}

async function getTaxProfileForAdmin(user) {
  assertAdmin(user);
  const profile = await getPlatformTaxProfile();
  return { message: "success", data: profile };
}

async function updateTaxProfileForAdmin(data, user) {
  assertAdmin(user);
  const profile = await upsertPlatformTaxProfile(data, user?.userUniqueId);
  return { message: "success", data: profile };
}

module.exports = {
  getPlatformTaxProfile,
  upsertPlatformTaxProfile,
  getTaxProfileForAdmin,
  updateTaxProfileForAdmin,
};
