import { describe, expect, it } from "vitest";
import type { LinkedItem } from "../bindings";
import { detailState, linkedRef, linkedTitle, linkedTone, stateLabel } from "./linked";

const linked = (overrides: Partial<LinkedItem> = {}): LinkedItem => ({
  number: 12,
  title: "Fix login",
  url: "https://github.com/o/r/pull/12",
  state: "OPEN",
  isDraft: false,
  repository: "o/r",
  ...overrides,
});

describe("linkedRef", () => {
  it("uses just the number in the same repository", () => {
    expect(linkedRef(linked(), "o/r")).toBe("#12");
  });

  it("includes the repository name for another repository", () => {
    expect(linkedRef(linked({ repository: "o/other" }), "o/r")).toBe("o/other#12");
  });
});

describe("stateLabel", () => {
  it("uses Draft only for open drafts and the state name otherwise", () => {
    expect(stateLabel({ state: "OPEN", isDraft: false })).toBe("Open");
    expect(stateLabel({ state: "OPEN", isDraft: true })).toBe("Draft");
    expect(stateLabel({ state: "CLOSED", isDraft: true })).toBe("Closed");
    expect(stateLabel({ state: "MERGED", isDraft: false })).toBe("Merged");
  });
});

describe("linkedTone", () => {
  it("green for open, gray for drafts", () => {
    expect(linkedTone(linked(), true)).toBe("open");
    expect(linkedTone(linked({ isDraft: true }), true)).toBe("draft");
  });

  it("purple for merged PRs and closed issues", () => {
    expect(linkedTone(linked({ state: "MERGED" }), true)).toBe("merged");
    expect(linkedTone(linked({ state: "CLOSED" }), false)).toBe("merged");
  });

  it("red for PRs closed without merging", () => {
    expect(linkedTone(linked({ state: "CLOSED" }), true)).toBe("closed");
  });
});

describe("linkedTitle", () => {
  it("joins the reference, title, and state", () => {
    expect(linkedTitle(linked({ state: "MERGED" }), "o/r")).toBe("#12 Fix login (Merged)");
    expect(linkedTitle(linked({ isDraft: true }), "o/x")).toBe("o/r#12 Fix login (Draft)");
  });
});

describe("detailState", () => {
  const closed = { state: "CLOSED", isDraft: false };

  it("gives the reason, in gray, for issues closed without being done", () => {
    expect(detailState(closed, false, "NOT_PLANNED")).toEqual({
      tone: "not-planned",
      label: "Closed as not planned",
    });
    expect(detailState(closed, false, "DUPLICATE")).toEqual({
      tone: "not-planned",
      label: "Closed as duplicate",
    });
  });

  it("looks as in the list otherwise", () => {
    for (const reason of ["COMPLETED", null]) {
      expect(detailState(closed, false, reason)).toEqual({ tone: "merged", label: "Closed" });
    }
    expect(detailState({ state: "OPEN", isDraft: false }, false, "REOPENED")).toEqual({
      tone: "open",
      label: "Open",
    });
    expect(detailState(closed, true, null)).toEqual({ tone: "closed", label: "Closed" });
  });
});
