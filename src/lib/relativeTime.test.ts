import { describe, expect, it } from "vitest";
import { relativeAgo, relativeTime } from "./relativeTime";

const now = new Date("2026-12-03T12:00:00Z");

describe("relativeTime", () => {
  it("now for under a minute", () => {
    expect(relativeTime("2026-12-03T11:59:30Z", now)).toBe("now");
  });

  it("now for future times too (clock skew)", () => {
    expect(relativeTime("2026-12-03T12:00:10Z", now)).toBe("now");
  });

  it("minutes, hours, and days", () => {
    expect(relativeTime("2026-12-03T11:50:00Z", now)).toBe("10m");
    expect(relativeTime("2026-12-03T09:00:00Z", now)).toBe("3h");
    expect(relativeTime("2026-11-28T12:00:00Z", now)).toBe("5d");
  });

  it("boundaries", () => {
    expect(relativeTime("2026-12-03T11:00:00Z", now)).toBe("1h");
    expect(relativeTime("2026-12-02T12:00:00Z", now)).toBe("1d");
    expect(relativeTime("2026-11-03T12:00:01Z", now)).toBe("29d");
  });

  it("a date for 30+ days ago", () => {
    const old = new Date(2026, 0, 2, 12, 0, 0);
    expect(relativeTime(old.toISOString(), now)).toBe("26.01.02");
  });

  it("uses a 2-digit year (padding single-digit years in the 2000s)", () => {
    expect(relativeTime(new Date(2025, 11, 31, 12).toISOString(), now)).toBe("25.12.31");
    expect(relativeTime(new Date(2009, 4, 6, 12).toISOString(), now)).toBe("09.05.06");
  });

  it("empty string for an invalid date", () => {
    expect(relativeTime("not a date", now)).toBe("");
  });
});

describe("relativeAgo", () => {
  it("reads naturally in a sentence", () => {
    expect(relativeAgo("2026-12-03T11:59:30Z", now)).toBe("just now");
    expect(relativeAgo("2026-12-03T09:00:00Z", now)).toBe("3h ago");
    expect(relativeAgo("2026-10-01T12:00:00Z", now)).toBe("on 26.10.01");
    expect(relativeAgo("not a date", now)).toBe("");
  });
});
