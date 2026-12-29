"use strict";

jest.mock("dotenv", () => ({ config: jest.fn() }));

const fs = require("fs");
const path = require("path");

const readSource = (relativePath) =>
  fs.readFileSync(path.join(__dirname, "..", relativePath), "utf8");

const readExecutableSource = (relativePath) =>
  readSource(relativePath)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

const ORIGINAL_ENV = { ...process.env };
const OTP_ENV_KEYS = ["NODE_ENV", "USE_TEST_OTP", "TEST_OTP"];

function setEnv(values) {
  for (const key of OTP_ENV_KEYS) {
    delete process.env[key];
  }
  Object.assign(process.env, values);
}

function loadConfigAndGenerator() {
  jest.resetModules();
  const Config = require("../Utils/Config");
  const generateOTP = require("../Utils/GenerateOTP");
  return { Config, generateOTP };
}

beforeEach(() => {
  setEnv({});
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("fixed test OTP (101010) is never enabled by default", () => {
  test("production without opt-in issues random OTPs, never a static code", () => {
    setEnv({ NODE_ENV: "production" });
    const { Config, generateOTP } = loadConfigAndGenerator();

    expect(Config.TEST_OTP_ENABLED).toBe(false);
    const codes = Array.from({ length: 25 }, () => generateOTP());
    for (const code of codes) {
      expect(code).toMatch(/^\d{6}$/);
    }
    expect(new Set(codes).size).toBeGreaterThan(1);
    expect(codes).not.toContain("101010");
  });

  test("unset or development NODE_ENV no longer enables the static test OTP by default", () => {
    for (const env of [{}, { NODE_ENV: "development" }, { NODE_ENV: "" }]) {
      setEnv(env);
      const { Config, generateOTP } = loadConfigAndGenerator();

      expect(Config.TEST_OTP_ENABLED).toBe(false);
      expect(generateOTP()).toMatch(/^\d{6}$/);
    }
  });

  test("production refuses the static test OTP even with USE_TEST_OTP=true", () => {
    setEnv({
      NODE_ENV: "production",
      USE_TEST_OTP: "true",
      TEST_OTP: "101010",
    });
    const { Config, generateOTP } = loadConfigAndGenerator();

    expect(Config.TEST_OTP_ENABLED).toBe(false);
    expect(generateOTP()).not.toBe("101010");
    expect(generateOTP()).toMatch(/^\d{6}$/);
  });

  test("explicit dev opt-in with TEST_OTP still returns the configured code", () => {
    setEnv({
      NODE_ENV: "development",
      USE_TEST_OTP: "true",
      TEST_OTP: "101010",
    });
    const { Config, generateOTP } = loadConfigAndGenerator();

    expect(Config.TEST_OTP_ENABLED).toBe(true);
    expect(generateOTP()).toBe("101010");
  });

  test("dev opt-in without TEST_OTP falls back to a random OTP, not hardcoded 101010", () => {
    setEnv({ NODE_ENV: "development", USE_TEST_OTP: "true" });
    const { Config, generateOTP } = loadConfigAndGenerator();

    expect(Config.TEST_OTP_ENABLED).toBe(true);
    expect(generateOTP()).toMatch(/^\d{6}$/);
    expect(generateOTP()).not.toBe("101010");
  });

  test("runtime OTP modules have no hardcoded 101010 fallback and prod boot blocks TEST_OTP", () => {
    for (const file of [
      "Utils/Config.js",
      "Utils/GenerateOTP.js",
      "Utils/smsSender.js",
      "Utils/emailSender.js",
      "Services/User/auth/otp.service.js",
      "Services/DeliveryConfirmation/otp.service.js",
    ]) {
      expect(readExecutableSource(file)).not.toMatch(/101010/);
    }

    const appSource = readSource("App.js");
    expect(appSource).toContain("if (Config.TEST.OTP)");
    expect(appSource).toContain("TEST_OTP is set");
  });
});
