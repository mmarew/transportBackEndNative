"use strict";

// CWE-306 regression: uploaded files must not be anonymously readable. These
// tests cover the signed-URL capability and the /uploads access guard.

jest.mock("../Utils/Config", () => ({
  ...jest.requireActual("../Utils/Config"),
  SECRET_KEY: "unit-test-upload-secret",
  UPLOAD_URL_TTL_SECONDS: 3600,
}));

jest.mock("../Middleware/VerifyToken", () => ({
  verifyTokenOfAxios: jest.fn(),
}));

const AppError = require("../Utils/AppError");
const {
  signUploadUrl,
  verifyUploadSignature,
} = require("../Utils/SignedUploadUrl");
const {
  verifyUploadAccess,
  getRelativeUploadPath,
} = require("../Middleware/VerifyUploadAccess");
const { verifyTokenOfAxios } = require("../Middleware/VerifyToken");

const BASE_URL = "https://api.example.test";

const queryFromSignedUrl = (url) => {
  const parsed = new URL(url);
  return {
    relativePath: parsed.pathname.replace(/^\/uploads\//, ""),
    exp: parsed.searchParams.get("exp"),
    sig: parsed.searchParams.get("sig"),
  };
};

describe("signed /uploads URLs", () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date("2026-12-08T00:00:00Z"));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("mints an expiring signature for a stored relative path", () => {
    const url = signUploadUrl(`${BASE_URL}/uploads/1_abc.pdf`);
    const parsed = new URL(url);

    expect(parsed.pathname).toBe("/uploads/1_abc.pdf");
    expect(parsed.searchParams.get("exp")).toBe(
      String(Math.floor(Date.parse("2026-12-08T00:00:00Z") / 1000) + 3600),
    );
    expect(parsed.searchParams.get("sig")).toMatch(/^[a-f0-9]{64}$/);
    expect(verifyUploadSignature(queryFromSignedUrl(url))).toBe(true);
  });

  it("rebases legacy full URLs before signing", () => {
    const url = signUploadUrl(
      `${BASE_URL}/uploads/1_abc.pdf?utm=old`,
    );
    expect(url.split("?")[0]).toBe(`${BASE_URL}/uploads/1_abc.pdf`);
    expect(verifyUploadSignature(queryFromSignedUrl(url))).toBe(true);
  });

  it("rejects a signature after it expires", () => {
    const url = signUploadUrl(`${BASE_URL}/uploads/1_abc.pdf`);
    const query = queryFromSignedUrl(url);

    jest.setSystemTime(new Date("2026-12-08T02:00:01Z"));
    expect(verifyUploadSignature(query)).toBe(false);
  });

  it("rejects a tampered filename", () => {
    const url = signUploadUrl(`${BASE_URL}/uploads/1_abc.pdf`);
    const query = queryFromSignedUrl(url);

    expect(
      verifyUploadSignature({ ...query, relativePath: "1_other.pdf" }),
    ).toBe(false);
  });

  it("rejects a tampered signature", () => {
    const url = signUploadUrl(`${BASE_URL}/uploads/1_abc.pdf`);
    const query = queryFromSignedUrl(url);
    const flipped = `${query.sig.slice(0, -1)}${query.sig.endsWith("0") ? "1" : "0"}`;

    expect(verifyUploadSignature({ ...query, sig: flipped })).toBe(false);
  });

  it("rejects unsigned requests, duplicate params and path traversal", () => {
    expect(verifyUploadSignature({ relativePath: "1_abc.pdf" })).toBe(false);
    expect(
      verifyUploadSignature({
        relativePath: "1_abc.pdf",
        exp: ["1", "2"],
        sig: "a".repeat(64),
      }),
    ).toBe(false);
    expect(
      verifyUploadSignature({
        relativePath: "../../etc/passwd",
        exp: "9999999999",
        sig: "a".repeat(64),
      }),
    ).toBe(false);
  });

  it("returns non-upload URLs untouched", () => {
    expect(signUploadUrl("https://cdn.example.test/logo.png")).toBe(
      "https://cdn.example.test/logo.png",
    );
  });

  it("normalises the mounted request path before verification", () => {
    expect(getRelativeUploadPath({ path: "/folder/1_abc%20file.pdf" })).toBe(
      "folder/1_abc file.pdf",
    );
    expect(getRelativeUploadPath({ path: "/%E0%A4%A" })).toBeNull();
  });
});

describe("/uploads access guard", () => {
  const runGuard = (req) => {
    const next = jest.fn();
    verifyUploadAccess(req, {}, next);
    return next;
  };

  beforeEach(() => {
    verifyTokenOfAxios.mockImplementation((req, res, next) => next(null));
  });

  it("allows a request with a valid signature without consulting the session", () => {
    const url = signUploadUrl(`${BASE_URL}/uploads/1_abc.pdf`);
    const parsed = new URL(url);
    const next = runGuard({
      path: parsed.pathname,
      query: {
        exp: parsed.searchParams.get("exp"),
        sig: parsed.searchParams.get("sig"),
      },
    });

    expect(next).toHaveBeenCalledWith();
    expect(verifyTokenOfAxios).not.toHaveBeenCalled();
  });

  it("allows an unsigned request only when a session is valid", () => {
    const next = runGuard({ path: "/1_abc.pdf", query: {} });

    expect(verifyTokenOfAxios).toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith();
  });

  it("rejects anonymous unsigned requests with 401", () => {
    verifyTokenOfAxios.mockImplementation((req, res, next) =>
      next(new AppError("Authorization header missing", AppError.UNAUTHORIZED)),
    );

    const next = runGuard({ path: "/1_abc.pdf", query: {} });
    const error = next.mock.calls[0][0];

    expect(error).toBeInstanceOf(AppError);
    expect(error.statusCode).toBe(AppError.UNAUTHORIZED);
    expect(error.message).toBe(
      "Authentication required to access uploaded files",
    );
  });

  it("keeps a banned authenticated session at 403", () => {
    verifyTokenOfAxios.mockImplementation((req, res, next) =>
      next(new AppError("This account is suspended or banned.", AppError.FORBIDDEN)),
    );

    const next = runGuard({ path: "/1_abc.pdf", query: {} });
    const error = next.mock.calls[0][0];

    expect(error.statusCode).toBe(AppError.FORBIDDEN);
    expect(error.message).toBe("You are not allowed to access uploaded files");
  });
});
