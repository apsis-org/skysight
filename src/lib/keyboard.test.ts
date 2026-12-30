import { describe, expect, it } from "vitest";
import { type KeyInput, cycleIndex, keyToAction, moveFromRemoved, moveSelection } from "./keyboard";

const press = (key: string, extra: Partial<KeyInput> = {}): KeyInput => ({
  key,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  isComposing: false,
  ...extra,
});

describe("keyToAction", () => {
  it("moves rows with j / k and the arrow keys", () => {
    expect(keyToAction(press("j"))).toEqual({ kind: "move", delta: 1 });
    expect(keyToAction(press("ArrowDown"))).toEqual({ kind: "move", delta: 1 });
    expect(keyToAction(press("k"))).toEqual({ kind: "move", delta: -1 });
    expect(keyToAction(press("ArrowUp"))).toEqual({ kind: "move", delta: -1 });
  });

  it("opens the detail panel with Enter and GitHub with o, and binds i, p, r, n, and /", () => {
    expect(keyToAction(press("Enter"))).toEqual({ kind: "openDetail" });
    expect(keyToAction(press("o"))).toEqual({ kind: "openInBrowser" });
    expect(keyToAction(press("i"))).toEqual({ kind: "setItemKind", itemKind: "issues" });
    expect(keyToAction(press("p"))).toEqual({ kind: "setItemKind", itemKind: "prs" });
    expect(keyToAction(press("s"))).toBeNull();
    expect(keyToAction(press("r"))).toEqual({ kind: "refresh" });
    expect(keyToAction(press("n"))).toEqual({ kind: "newIssue" });
    expect(keyToAction(press("/"))).toEqual({ kind: "search" });
    expect(keyToAction(press("c"))).toEqual({ kind: "clearSearch" });
    expect(keyToAction(press("Escape"))).toEqual({ kind: "dismiss" });
  });

  it("moves to the right tab with Tab and the left tab with Shift+Tab", () => {
    expect(keyToAction(press("Tab"))).toEqual({ kind: "stepSection", delta: 1 });
    expect(keyToAction(press("Tab", { shiftKey: true }))).toEqual({
      kind: "stepSection",
      delta: -1,
    });
  });

  it("moves to the sidebar with ←; → is not handled by the list (the sidebar handles it)", () => {
    expect(keyToAction(press("ArrowLeft"))).toEqual({ kind: "focusSidebar" });
    expect(keyToAction(press("ArrowRight"))).toBeNull();
  });

  it("starts a number search with 1–9 (0 is ignored since numbers never start with it)", () => {
    expect(keyToAction(press("1"))).toEqual({ kind: "searchNumber", digit: "1" });
    expect(keyToAction(press("9"))).toEqual({ kind: "searchNumber", digit: "9" });
    expect(keyToAction(press("0"))).toBeNull();
  });

  it("ignores Shift+←→ (used for column resizing and such)", () => {
    expect(keyToAction(press("ArrowRight", { shiftKey: true }))).toBeNull();
    expect(keyToAction(press("ArrowLeft", { shiftKey: true }))).toBeNull();
  });

  it("ignores keys with modifiers, keys during composition, and unbound keys", () => {
    expect(keyToAction(press("r", { metaKey: true }))).toBeNull();
    expect(keyToAction(press("n", { metaKey: true }))).toBeNull();
    expect(keyToAction(press("j", { ctrlKey: true }))).toBeNull();
    expect(keyToAction(press("1", { altKey: true }))).toBeNull();
    expect(keyToAction(press("Enter", { isComposing: true }))).toBeNull();
    expect(keyToAction(press("x"))).toBeNull();
    expect(keyToAction(press("J"))).toBeNull();
  });
});

describe("cycleIndex", () => {
  it("moves back and forth, wrapping around past the ends", () => {
    expect(cycleIndex(0, 1, 3)).toBe(1);
    expect(cycleIndex(2, 1, 3)).toBe(0);
    expect(cycleIndex(0, -1, 3)).toBe(2);
  });

  it("from out of range, right goes to the first and left to the last; -1 when empty", () => {
    expect(cycleIndex(-1, 1, 3)).toBe(0);
    expect(cycleIndex(-1, -1, 3)).toBe(2);
    expect(cycleIndex(0, 1, 0)).toBe(-1);
  });
});

describe("moveFromRemoved", () => {
  it("continues from where the row was", () => {
    // Row 2 of 0–4 disappeared, so 0–3 are left.
    expect(moveFromRemoved(2, 1, 4)).toBe(2);
    expect(moveFromRemoved(2, -1, 4)).toBe(1);
  });

  it("stops at the ends", () => {
    expect(moveFromRemoved(4, 1, 4)).toBe(3);
    expect(moveFromRemoved(0, -1, 4)).toBe(0);
    expect(moveFromRemoved(9, -1, 2)).toBe(1);
    expect(moveFromRemoved(0, 1, 0)).toBe(-1);
  });
});

describe("moveSelection", () => {
  it("moves up and down, stopping at the ends", () => {
    expect(moveSelection(0, 1, 3)).toBe(1);
    expect(moveSelection(2, 1, 3)).toBe(2);
    expect(moveSelection(1, -1, 3)).toBe(0);
    expect(moveSelection(0, -1, 3)).toBe(0);
  });

  it("from no selection or out of range, down goes to the first and up to the last", () => {
    expect(moveSelection(-1, 1, 3)).toBe(0);
    expect(moveSelection(-1, -1, 3)).toBe(2);
    expect(moveSelection(5, 1, 3)).toBe(0);
  });

  it("selects nothing in an empty list", () => {
    expect(moveSelection(0, 1, 0)).toBe(-1);
  });
});
