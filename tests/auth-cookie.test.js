"use strict";

jest.mock("../Utils/SessionPolicy", () => ({
  getSessionTtlMs: jest.fn(() => 1234),
  getAccessTokenTtlMs: jest.fn(() => 1234),
}));

const {
  clearAuthCookie,
  cookieIsPresent,
  getAuthCookieName,
  getTokenFromRequest,
  setAuthCookie,
} = require("../Utils/AuthCookie");
const { getSessionTtlMs, getAccessTokenTtlMs } = require("../Utils/SessionPolicy");

describe("origin-scoped auth cookies", () => {
  const accountOrigin = "https://account.dynamicsroute.tech";
  const companyOrigin = "https://company.dynamicsroute.tech";

  beforeEach(() => {
    getSessionTtlMs.mockReturnValue(1234);
    getAccessTokenTtlMs.mockReturnValue(1234);
  });

  it("uses a distinct cookie name for each allowed frontend origin", () => {
    expect(getAuthCookieName({ headers: { origin: accountOrigin } })).toBe(
      "token_account_dynamicsroute_tech",
    );
    expect(getAuthCookieName({ headers: { origin: companyOrigin } })).toBe(
      "token_company_dynamicsroute_tech",
    );
  });

  it("does not fall back to another app's legacy cookie for known origins", () => {
    const req = {
      headers: { origin: companyOrigin },
      cookies: { token: "legacy-admin-token" },
    };

    expect(getTokenFromRequest(req)).toBeNull();
    expect(cookieIsPresent(req)).toBe(false);
  });

  it("prefers the Bearer token over the origin-scoped cookie", () => {
    const req = {
      headers: {
        origin: companyOrigin,
        authorization: "Bearer company-bearer-token",
      },
      cookies: {
        token_company_dynamicsroute_tech: "company-cookie-token",
      },
    };

    expect(getTokenFromRequest(req)).toBe("company-bearer-token");
  });

  it("sets and clears only the cookie associated with the request origin", () => {
    const res = {
      req: { headers: { origin: companyOrigin }, secure: true },
      cookie: jest.fn(),
      clearCookie: jest.fn(),
    };

    setAuthCookie(res, "signed-token");
    clearAuthCookie(res);

    expect(res.cookie).toHaveBeenCalledWith(
      "token_company_dynamicsroute_tech",
      "signed-token",
      expect.objectContaining({
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        path: "/",
        maxAge: 1234,
      }),
    );
    expect(res.clearCookie).toHaveBeenCalledWith(
      "token_company_dynamicsroute_tech",
      expect.objectContaining({
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        path: "/",
      }),
    );
  });

  it("retains the legacy cookie name for non-browser clients without an origin", () => {
    expect(getAuthCookieName({ headers: {} })).toBe("token");
    expect(
      getTokenFromRequest({
        headers: {},
        cookies: { token: "legacy-mobile-token" },
      }),
    ).toBe("legacy-mobile-token");
  });

  it("finds a scoped cookie when Origin and Referer are suppressed", () => {
    const req = {
      headers: {},
      cookies: {
        token_account_dynamicsroute_tech: "suppressed-referrer-token",
      },
    };

    expect(getTokenFromRequest(req)).toBe("suppressed-referrer-token");
    expect(cookieIsPresent(req)).toBe(true);
  });

  it("fails closed when several app cookies exist without an origin", () => {
    const req = {
      headers: {},
      cookies: {
        token_account_dynamicsroute_tech: "account-token",
        token_company_dynamicsroute_tech: "company-token",
      },
    };

    expect(getTokenFromRequest(req)).toBeNull();
    expect(cookieIsPresent(req)).toBe(false);
  });
});
