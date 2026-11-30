"use strict";

jest.mock("../Utils/Config", () => ({
  REDIS: { URL: "" },
  AUTH: {
    OTP_ISSUE_COOLDOWN_SECONDS: 60,
    OTP_ISSUE_WINDOW_MINUTES: 10,
    OTP_ISSUE_MAX_PER_IDENTITY: 3,
    OTP_ISSUE_BLOCK_PENALTY_MINUTES: 15,
  },
}));

jest.mock("../Utils/DatabaseTransaction", () => ({
  executeInTransaction: jest.fn(),
}));

jest.mock("../Utils/logger", () => ({
  warn: jest.fn(),
  error: jest.fn(),
  info: jest.fn(),
  debug: jest.fn(),
}));

const { executeInTransaction } = require("../Utils/DatabaseTransaction");
const {
  consumeOtpIssuanceSlot,
  hashIdentity,
  normalizeIdentity,
} = require("../Middleware/OtpIssuanceLimiter");

const PHONE = "+251911000111";
const T0 = new Date("2026-11-30T10:00:00.000Z");
const secondsAfter = (seconds) => new Date(T0.getTime() + seconds * 1000);

// Minimal in-memory stand-in for the shared MySQL throttle row. Only one row
// per hashed identity, mirroring the PRIMARY KEY in the schema.
let storedRows;

const fakeConnection = { query: jest.fn() };

const fakeQuery = async (sql, params = []) => {
  if (sql.includes("SELECT")) {
    const row = storedRows.get(params[0]);
    return [row ? [{ ...row }] : []];
  }
  if (sql.includes("INSERT INTO")) {
    storedRows.set(params[0], {
      windowStart: params[1],
      issueCount: 1,
      lastIssuedAt: params[2],
      blockedUntil: null,
    });
    return [{ affectedRows: 1 }];
  }
  if (sql.includes("UPDATE")) {
    const identityHash = params[params.length - 1];
    const row = storedRows.get(identityHash) || {};
    if (sql.includes("blockedUntil = ?")) {
      storedRows.set(identityHash, { ...row, blockedUntil: params[0] });
    } else {
      storedRows.set(identityHash, {
        ...row,
        windowStart: params[0],
        issueCount: params[1],
        lastIssuedAt: params[2],
        blockedUntil: null,
      });
    }
    return [{ affectedRows: 1 }];
  }
  throw new Error(`Unexpected SQL: ${sql}`);
};

beforeEach(() => {
  storedRows = new Map();
  fakeConnection.query.mockImplementation(fakeQuery);
  executeInTransaction.mockImplementation(async (callback) =>
    callback(fakeConnection),
  );
});

describe("per-identity OTP issuance throttle (CWE-799)", () => {
  test("cooldown blocks a second request for the same phone", async () => {
    expect((await consumeOtpIssuanceSlot(PHONE, T0)).allowed).toBe(true);

    const second = await consumeOtpIssuanceSlot(PHONE, secondsAfter(10));
    expect(second.allowed).toBe(false);
    expect(second.reason).toBe("cooldown");
    expect(second.retryAfterSeconds).toBe(50);
  });

  test("allows one request per cooldown, then temporarily blocks at the rolling cap", async () => {
    expect((await consumeOtpIssuanceSlot(PHONE, T0)).allowed).toBe(true);
    expect((await consumeOtpIssuanceSlot(PHONE, secondsAfter(60))).allowed).toBe(true);
    expect((await consumeOtpIssuanceSlot(PHONE, secondsAfter(120))).allowed).toBe(true);

    const fourth = await consumeOtpIssuanceSlot(PHONE, secondsAfter(180));
    expect(fourth.allowed).toBe(false);
    expect(fourth.reason).toBe("window-cap");
    expect(fourth.retryAfterSeconds).toBe(900);
    expect(storedRows.get(hashIdentity(normalizeIdentity(PHONE))).blockedUntil).toBeTruthy();
  });

  test("a temporary block survives until its expiry and then resets the window", async () => {
    await consumeOtpIssuanceSlot(PHONE, T0);
    await consumeOtpIssuanceSlot(PHONE, secondsAfter(60));
    await consumeOtpIssuanceSlot(PHONE, secondsAfter(120));
    await consumeOtpIssuanceSlot(PHONE, secondsAfter(180)); // cap -> blocked 15 min

    const duringBlock = await consumeOtpIssuanceSlot(PHONE, secondsAfter(600));
    expect(duringBlock.allowed).toBe(false);
    expect(duringBlock.reason).toBe("temporary-block");
    expect(duringBlock.retryAfterSeconds).toBe(480);

    const afterBlock = await consumeOtpIssuanceSlot(PHONE, secondsAfter(1081));
    expect(afterBlock.allowed).toBe(true);
    expect(afterBlock.remaining).toBe(2);
  });

  test("different identities have independent buckets", async () => {
    expect((await consumeOtpIssuanceSlot(PHONE, T0)).allowed).toBe(true);
    expect(
      (await consumeOtpIssuanceSlot("+251911000222", T0)).allowed,
    ).toBe(true);
  });

  test("phone format variants share a single bucket", async () => {
    expect((await consumeOtpIssuanceSlot(PHONE, T0)).allowed).toBe(true);
    const variant = await consumeOtpIssuanceSlot("0911000111", T0);
    expect(variant.allowed).toBe(false);
    expect(variant.reason).toBe("cooldown");
  });

  test("email identities are normalized and share a bucket", async () => {
    expect((await consumeOtpIssuanceSlot("Driver@Example.com", T0)).allowed).toBe(true);
    expect(
      (await consumeOtpIssuanceSlot("driver@example.com", T0)).allowed,
    ).toBe(false);
  });

  test("only hashed identities are stored — never the raw phone or email", async () => {
    await consumeOtpIssuanceSlot(PHONE, T0);
    await consumeOtpIssuanceSlot("driver@example.com", T0);

    const keys = [...storedRows.keys()];
    expect(keys).toHaveLength(2);
    for (const key of keys) {
      expect(key).toMatch(/^[a-f0-9]{64}$/);
      expect(key).not.toContain(PHONE);
      expect(key).not.toContain("driver@example.com");
    }
  });
});
