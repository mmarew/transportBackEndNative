"use strict";

// CWE-770 regression coverage for the auth rate-limit primitives.
//
// The production route wiring is in Routes/auth/auth.routes.js; these tests
// exercise the shared factories directly so they can use small windows and
// assert the exact 429 body/headers without slowing the suite down.

const express = require("express");
const request = require("supertest");
const {
  createIpLimiter,
  createIdentityIpLimiter,
  hashIdentity,
  verificationIdentityKey,
} = require("../Middleware/AuthRateLimiters");

const MESSAGE = "Too many attempts, please try again later";
const WINDOW_MS = 60 * 1000;

const buildApp = (limiter) => {
  const app = express();
  app.set("trust proxy", true);
  app.use(express.json());
  app.post("/probe", limiter, (req, res) => res.status(200).json({ ok: true }));
  return app;
};

const post = (app, { ip = "203.0.113.10", body = {} } = {}) =>
  request(app).post("/probe").set("X-Forwarded-For", ip).send(body);

describe("auth rate limiting (CWE-770)", () => {
  describe("per-IP limiter", () => {
    it("returns 429 after the configured number of attempts", async () => {
      const app = buildApp(
        createIpLimiter({ max: 3, windowMs: WINDOW_MS, message: MESSAGE }),
      );

      for (let attempt = 0; attempt < 3; attempt += 1) {
        const res = await post(app);
        expect(res.status).toBe(200);
      }

      const blocked = await post(app);
      expect(blocked.status).toBe(429);
      expect(blocked.body).toEqual({ status: "error", error: MESSAGE });
      expect(blocked.headers["retry-after"]).toBeDefined();
      expect(blocked.headers["ratelimit-remaining"]).toBe("0");
    });

    it("keeps separate buckets for different client IPs", async () => {
      const app = buildApp(
        createIpLimiter({ max: 1, windowMs: WINDOW_MS, message: MESSAGE }),
      );

      expect((await post(app, { ip: "198.51.100.1" })).status).toBe(200);
      expect((await post(app, { ip: "198.51.100.1" })).status).toBe(429);
      // A different source address is not punished for the first one.
      expect((await post(app, { ip: "198.51.100.2" })).status).toBe(200);
    });
  });

  describe("per-identity + per-IP limiter", () => {
    const phoneA = "+251911000111";
    const phoneB = "+251911000222";

    it("blocks repeated attempts for one identity from one IP", async () => {
      const app = buildApp(
        createIdentityIpLimiter({
          max: 2,
          windowMs: WINDOW_MS,
          message: MESSAGE,
        }),
      );

      expect((await post(app, { body: { phoneNumber: phoneA } })).status).toBe(200);
      expect((await post(app, { body: { phoneNumber: phoneA } })).status).toBe(200);

      const blocked = await post(app, { body: { phoneNumber: phoneA } });
      expect(blocked.status).toBe(429);
      expect(blocked.body).toEqual({ status: "error", error: MESSAGE });
      // The raw phone number must never appear in the response or headers.
      expect(JSON.stringify(blocked.body)).not.toContain(phoneA);
      expect(JSON.stringify(blocked.headers)).not.toContain(phoneA);
    });

    it("gives a different identity its own bucket on the same IP", async () => {
      const app = buildApp(
        createIdentityIpLimiter({
          max: 1,
          windowMs: WINDOW_MS,
          message: MESSAGE,
        }),
      );

      expect((await post(app, { body: { phoneNumber: phoneA } })).status).toBe(200);
      expect((await post(app, { body: { phoneNumber: phoneA } })).status).toBe(429);
      expect((await post(app, { body: { phoneNumber: phoneB } })).status).toBe(200);
    });

    it("gives the same identity its own bucket on another IP", async () => {
      const app = buildApp(
        createIdentityIpLimiter({
          max: 1,
          windowMs: WINDOW_MS,
          message: MESSAGE,
        }),
      );

      expect(
        (await post(app, { ip: "198.51.100.10", body: { phoneNumber: phoneA } }))
          .status,
      ).toBe(200);
      expect(
        (await post(app, { ip: "198.51.100.10", body: { phoneNumber: phoneA } }))
          .status,
      ).toBe(429);
      expect(
        (await post(app, { ip: "198.51.100.11", body: { phoneNumber: phoneA } }))
          .status,
      ).toBe(200);
    });

    it("collapses phone spelling variants into one bucket", async () => {
      const app = buildApp(
        createIdentityIpLimiter({
          max: 1,
          windowMs: WINDOW_MS,
          message: MESSAGE,
        }),
      );

      expect(
        (await post(app, { body: { phoneNumber: "+251911000333" } })).status,
      ).toBe(200);
      // Same number written locally must not earn a fresh bucket.
      const blocked = await post(app, { body: { phoneNumber: "0911000333" } });
      expect(blocked.status).toBe(429);
    });
  });

  describe("identity hashing", () => {
    it("produces a stable, truncated digest without the raw value", () => {
      const phone = "+251911000444";
      const hashed = hashIdentity(phone);
      expect(hashed).toHaveLength(32);
      expect(hashed).toBe(hashIdentity(phone));
      expect(hashed).not.toContain(phone);
      expect(hashed).toMatch(/^[a-f0-9]{32}$/);
    });

    it("hashes the normalized body identity for the limiter key", () => {
      const key = verificationIdentityKey({
        body: { phoneNumber: "+251911000555" },
      });
      expect(key).toHaveLength(32);
      expect(key).not.toContain("251911000555");
    });

    it("buckets a missing identity instead of skipping throttling", () => {
      expect(verificationIdentityKey({ body: {} })).toBe(hashIdentity("unknown"));
    });
  });
});
