import { describe, expect, it } from "vitest";
import { matchesTitle, numberQuery, sortByNumber } from "./titleFilter";

const item = { title: "Safari の日本語変換中キーを無視する", number: 405 };

describe("matchesTitle", () => {
  it("an empty query matches everything", () => {
    expect(matchesTitle(item, "")).toBe(true);
    expect(matchesTitle(item, "   ")).toBe(true);
  });

  it("matches substrings case-insensitively", () => {
    expect(matchesTitle(item, "safari")).toBe(true);
    expect(matchesTitle(item, "日本語")).toBe(true);
    expect(matchesTitle(item, "chrome")).toBe(false);
  });

  it("requires every whitespace-separated term to match", () => {
    expect(matchesTitle(item, "safari 変換")).toBe(true);
    expect(matchesTitle(item, "safari chrome")).toBe(false);
  });

  it("matches numbers by prefix with #number", () => {
    expect(matchesTitle(item, "#405")).toBe(true);
    expect(matchesTitle(item, "#40")).toBe(true);
    expect(matchesTitle(item, "#4")).toBe(true);
    expect(matchesTitle(item, "#05")).toBe(false);
    expect(matchesTitle(item, "#4050")).toBe(false);
  });
});

describe("numberQuery", () => {
  it("returns the digits of the first #number, or null if none", () => {
    expect(numberQuery("#3")).toBe("3");
    expect(numberQuery("safari #405")).toBe("405");
    expect(numberQuery("safari")).toBeNull();
    expect(numberQuery("#")).toBeNull();
    expect(numberQuery("")).toBeNull();
  });
});

describe("sortByNumber", () => {
  it("sorts fewer digits first, then smaller numbers within the same digit count", () => {
    const items = [340, 3, 372, 30, 339, 39].map((number) => ({ number }));
    expect(sortByNumber(items).map((i) => i.number)).toEqual([3, 30, 39, 339, 340, 372]);
  });

  it("keeps the original order for rows with the same number", () => {
    const items = [
      { number: 3, repo: "b" },
      { number: 30, repo: "a" },
      { number: 3, repo: "a" },
    ];
    expect(sortByNumber(items).map((i) => `${i.repo}#${i.number}`)).toEqual(["b#3", "a#3", "a#30"]);
  });
});
