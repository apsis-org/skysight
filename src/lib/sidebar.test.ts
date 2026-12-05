import { describe, expect, it } from "vitest";
import {
  DEFAULT_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  SIDEBAR_FIT_SPACE,
  clampSidebarWidth,
  fitSidebarWidth,
  parseSidebarWidth,
} from "./sidebar";

describe("fitSidebarWidth", () => {
  it("adds padding to the width where names and counts just stop overlapping, and rounds to an integer", () => {
    expect(fitSidebarWidth(200)).toBe(200 + SIDEBAR_FIT_SPACE);
    expect(fitSidebarWidth(200.2)).toBe(201 + SIDEBAR_FIT_SPACE);
  });
});

describe("clampSidebarWidth", () => {
  it("clamps between the minimum and maximum and rounds to an integer", () => {
    expect(clampSidebarWidth(10, 400)).toBe(MIN_SIDEBAR_WIDTH);
    expect(clampSidebarWidth(999, 400)).toBe(400);
    expect(clampSidebarWidth(300.6, 400)).toBe(301);
  });

  it("does not cap the width if the maximum hasn't been measured yet", () => {
    expect(clampSidebarWidth(999, null)).toBe(999);
  });

  it("keeps the minimum even if the maximum is smaller", () => {
    expect(clampSidebarWidth(300, 100)).toBe(MIN_SIDEBAR_WIDTH);
  });

  it("uses the default width for non-numeric input", () => {
    expect(clampSidebarWidth(Number.NaN, null)).toBe(DEFAULT_SIDEBAR_WIDTH);
  });
});

describe("parseSidebarWidth", () => {
  it("reads the saved width", () => {
    expect(parseSidebarWidth("320")).toBe(320);
  });

  it("raises widths below the minimum to the minimum", () => {
    expect(parseSidebarWidth("50")).toBe(MIN_SIDEBAR_WIDTH);
  });

  it("null when missing, malformed, or non-numeric", () => {
    expect(parseSidebarWidth(null)).toBeNull();
    expect(parseSidebarWidth("{")).toBeNull();
    expect(parseSidebarWidth('"wide"')).toBeNull();
    expect(parseSidebarWidth("null")).toBeNull();
  });
});
