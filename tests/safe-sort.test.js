"use strict";

const { pickSortColumn, pickSortOrder } = require("../Utils/SafeSort");

describe("SafeSort", () => {
  describe("pickSortColumn", () => {
    const allowed = ["createdAt", "name"];

    it("accepts an allow-listed column", () => {
      expect(pickSortColumn("name", allowed, "createdAt")).toBe("name");
    });

    it("trims surrounding whitespace before matching", () => {
      expect(pickSortColumn("  name  ", allowed, "createdAt")).toBe("name");
    });

    it("rejects SQL fragments", () => {
      expect(
        pickSortColumn("name; DROP TABLE Users", allowed, "createdAt"),
      ).toBe("createdAt");
    });

    it("falls back for non-string input", () => {
      expect(pickSortColumn({ $ne: null }, allowed, "createdAt")).toBe(
        "createdAt",
      );
    });

    it("supports object maps that translate aliases to columns", () => {
      const map = { createdAt: "userCreatedAt", name: "fullName" };
      expect(pickSortColumn("createdAt", map, "userCreatedAt")).toBe(
        "userCreatedAt",
      );
      expect(pickSortColumn("fullName", map, "userCreatedAt")).toBe(
        "userCreatedAt",
      );
    });

    it("supports Map instances", () => {
      const map = new Map([["name", "u.fullName"]]);
      expect(pickSortColumn("name", map, "u.createdAt")).toBe("u.fullName");
      expect(pickSortColumn("other", map, "u.createdAt")).toBe("u.createdAt");
    });
  });

  describe("pickSortOrder", () => {
    it("accepts ASC and DESC in any case", () => {
      expect(pickSortOrder("asc")).toBe("ASC");
      expect(pickSortOrder("DESC")).toBe("DESC");
    });

    it("rejects injected ORDER BY payloads", () => {
      expect(pickSortOrder("ASC; DROP TABLE Users")).toBe("DESC");
      expect(pickSortOrder("", "ASC")).toBe("ASC");
    });
  });
});
