"use strict";

// POST body validation contract.
//
// The shared validator rejects an empty POST body by default (a request with no
// payload is usually a client bug). Owner-scoped actions such as "reconcile
// everything for this company" legitimately take no fields, so those routes opt
// out — without weakening the default for every other POST.

const fs = require("fs");
const path = require("path");
const Joi = require("joi");

const { validator } = require("../Middleware/Validator");
const AppError = require("../Utils/AppError");

const ROOT = path.join(__dirname, "..");

const runValidator = (middleware, req) =>
  new Promise((resolve) => {
    middleware(req, {}, (error) => resolve(error));
  });

const postRequest = (body) => ({
  method: "POST",
  path: "/api/test",
  body,
});

describe("empty POST body validation", () => {
  it("rejects an empty body by default, even when every field is optional", async () => {
    const middleware = validator(Joi.object({ id: Joi.string().optional() }));

    const error = await runValidator(middleware, postRequest({}));

    expect(error).toBeInstanceOf(AppError);
    expect(error.statusCode).toBe(AppError.BAD_REQUEST);
    expect(error.message).toContain("Request body cannot be empty");
  });

  it("accepts an empty body when the route opts in and the schema allows it", async () => {
    const middleware = validator(
      Joi.object({ id: Joi.string().optional() }),
      "body",
      { allowEmptyBody: true },
    );
    const req = postRequest({});

    const error = await runValidator(middleware, req);

    expect(error).toBeUndefined();
    expect(req.body).toEqual({});
  });

  it("still enforces required fields when the empty-body allowance is on", async () => {
    const middleware = validator(
      Joi.object({ id: Joi.string().required() }),
      "body",
      { allowEmptyBody: true },
    );

    const error = await runValidator(middleware, postRequest({}));

    expect(error).toBeInstanceOf(AppError);
    expect(error.message).toContain("id");
  });

  it("wires the empty-body allowance to the company reconcile route only", () => {
    const source = fs.readFileSync(
      path.join(ROOT, "Routes/finance/CompanyFinance.routes.js"),
      "utf8",
    );
    const block = source.slice(
      source.indexOf("RECONCILE_COMPANY_DEPOSITS"),
      source.indexOf("RECONCILE_COMPANY_DEPOSITS") + 400,
    );

    expect(block).toContain('validator(schema.reconcileCompanyDeposits, "body"');
    expect(block).toContain("allowEmptyBody: true");
  });
});
