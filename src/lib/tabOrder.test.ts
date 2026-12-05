import { describe, expect, it } from "vitest";
import { moveTab, orderTabs, parseTabOrder } from "./tabOrder";

const tabs = (...ids: string[]) => ids.map((id) => ({ id }));
const ids = (list: { id: string }[]) => list.map((t) => t.id);

describe("orderTabs", () => {
  it("keeps the default order when there is no saved order", () => {
    expect(ids(orderTabs(tabs("me", "a", "b"), []))).toEqual(["me", "a", "b"]);
  });

  it("follows the saved order (case-insensitive)", () => {
    expect(ids(orderTabs(tabs("me", "a", "b"), ["B", "me", "A"]))).toEqual(["b", "me", "a"]);
  });

  it("inserts tabs missing from the order after the tab that precedes them in the default order", () => {
    // Default order: new2, me, a, new, b. new goes after a; new2 goes first (no predecessor).
    expect(ids(orderTabs(tabs("new2", "me", "a", "new", "b"), ["b", "a", "me"]))).toEqual([
      "new2",
      "b",
      "a",
      "new",
      "me",
    ]);
  });

  it("ignores tabs in the saved order that aren't present now", () => {
    expect(ids(orderTabs(tabs("me", "a"), ["gone", "a", "me"]))).toEqual(["a", "me"]);
  });
});

describe("moveTab", () => {
  it("moves a tab before the given tab", () => {
    expect(moveTab(["a", "b", "c"], [], "c", "a")).toEqual(["c", "a", "b"]);
    expect(moveTab(["a", "b", "c"], [], "a", "c")).toEqual(["b", "a", "c"]);
  });

  it("moves to the end when `null`", () => {
    expect(moveTab(["a", "b", "c"], [], "a", null)).toEqual(["b", "c", "a"]);
  });

  it("leaves the order unchanged for the same position or an unknown tab", () => {
    expect(moveTab(["a", "b"], [], "a", "a")).toEqual(["a", "b"]);
    expect(moveTab(["a", "b"], [], "x", "a")).toEqual(["a", "b"]);
    expect(moveTab(["a", "b"], [], "a", "x")).toEqual(["a", "b"]);
  });

  it("keeps tabs not shown now at the end of the order", () => {
    expect(moveTab(["a", "b"], ["hidden", "B", "a"], "b", "a")).toEqual(["b", "a", "hidden"]);
  });
});

describe("parseTabOrder", () => {
  it("accepts only an array of strings", () => {
    expect(parseTabOrder('["a", 1, "b"]')).toEqual(["a", "b"]);
    expect(parseTabOrder("{}")).toEqual([]);
    expect(parseTabOrder("broken")).toEqual([]);
    expect(parseTabOrder(null)).toEqual([]);
  });
});
