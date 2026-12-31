import { describe, expect, it } from "vitest";
import { findActiveTab, parseActiveKind, parseActiveTab } from "./activeTab";

describe("parseActiveTab", () => {
  it("reads the saved tab", () => {
    expect(parseActiveTab('"harbor-works"')).toBe("harbor-works");
  });

  it("is null when nothing is saved", () => {
    expect(parseActiveTab(null)).toBeNull();
  });

  it("treats malformed values as nothing saved", () => {
    for (const json of ["", "broken", '""', "1", "null", "{}", '["a"]']) {
      expect(parseActiveTab(json)).toBeNull();
    }
  });
});

describe("parseActiveKind", () => {
  it("reads the saved kind", () => {
    expect(parseActiveKind('"prs"')).toBe("prs");
    expect(parseActiveKind('"issues"')).toBe("issues");
  });

  it("is issues when nothing is saved", () => {
    expect(parseActiveKind(null)).toBe("issues");
  });

  it("treats malformed values as nothing saved", () => {
    for (const json of ["", "prs", '"PRS"', '"other"', "1", "null", '["prs"]']) {
      expect(parseActiveKind(json)).toBe("issues");
    }
  });
});

describe("findActiveTab", () => {
  const tabs = [{ id: "me" }, { id: "Harbor-Works" }, { id: "b" }];

  it("finds the requested tab", () => {
    expect(findActiveTab(tabs, "b")).toBe(tabs[2]);
  });

  it("ignores case", () => {
    expect(findActiveTab(tabs, "harbor-works")).toBe(tabs[1]);
    expect(findActiveTab(tabs, "HARBOR-WORKS")).toBe(tabs[1]);
  });

  it("falls back to the first tab when none is requested or it isn't in the list", () => {
    expect(findActiveTab(tabs, null)).toBe(tabs[0]);
    expect(findActiveTab(tabs, "gone")).toBe(tabs[0]);
  });

  it("is null when there are no tabs", () => {
    expect(findActiveTab([], null)).toBeNull();
    expect(findActiveTab([], "me")).toBeNull();
  });
});
