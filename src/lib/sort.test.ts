import { describe, expect, it } from "vitest";
import type { Item_Serialize as Item } from "../bindings";
import { firstDirection, nextSort, parseSort, sortItems } from "./sort";

const item = (id: string, overrides: Partial<Item> = {}): Item => ({
  id,
  number: 1,
  title: id,
  url: `https://github.com/o/r/issues/${id}`,
  state: "OPEN",
  isPullRequest: false,
  isDraft: false,
  repository: "o/r",
  author: { login: "alice", avatarUrl: null },
  labels: [],
  commentCount: 0,
  reviewDecision: null,
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
  tags: [],
  assignees: [],
  milestone: null,
  reviewers: [],
  additions: null,
  deletions: null,
  baseRef: null,
  headRef: null,
  linked: [],
  projects: [],
  checks: null,
  ...overrides,
});

const ids = (items: readonly Item[]) => items.map((i) => i.id);

describe("firstDirection", () => {
  it("starts number and date columns largest first and text columns A→Z", () => {
    expect(firstDirection("number")).toBe("desc");
    expect(firstDirection("updated")).toBe("desc");
    expect(firstDirection("comments")).toBe("desc");
    expect(firstDirection("title")).toBe("asc");
    expect(firstDirection("milestone")).toBe("asc");
  });
});

describe("nextSort", () => {
  it("cycles first click → reversed → cleared", () => {
    const first = nextSort(null, "title");
    expect(first).toEqual({ column: "title", direction: "asc" });
    const second = nextSort(first, "title");
    expect(second).toEqual({ column: "title", direction: "desc" });
    expect(nextSort(second, "title")).toBeNull();
  });

  it("starts number columns largest first", () => {
    const first = nextSort(null, "comments");
    expect(first).toEqual({ column: "comments", direction: "desc" });
    expect(nextSort(first, "comments")).toEqual({ column: "comments", direction: "asc" });
  });

  it("clicking another column uses that column's first-click direction", () => {
    expect(nextSort({ column: "title", direction: "desc" }, "number")).toEqual({
      column: "number",
      direction: "desc",
    });
  });
});

describe("sortItems", () => {
  it("sorts by repository name (owner omitted), keeping update order for the same name", () => {
    const items = [
      item("b1", { repository: "o/beta" }),
      item("a1", { repository: "z/alpha" }),
      item("b2", { repository: "o/beta" }),
      item("a2", { repository: "o/alpha" }),
    ];
    expect(firstDirection("repository")).toBe("asc");
    expect(ids(sortItems(items, { column: "repository", direction: "asc" }))).toEqual([
      "a1",
      "a2",
      "b1",
      "b2",
    ]);
    expect(ids(sortItems(items, { column: "repository", direction: "desc" }))).toEqual([
      "b1",
      "b2",
      "a1",
      "a2",
    ]);
  });

  it("keeps the original order when unsorted", () => {
    const items = [item("b"), item("a")];
    expect(ids(sortItems(items, null))).toEqual(["b", "a"]);
  });

  it("compares numbers as numbers", () => {
    const items = [item("a", { number: 9 }), item("b", { number: 10 }), item("c", { number: 2 })];
    expect(ids(sortItems(items, { column: "number", direction: "asc" }))).toEqual(["c", "a", "b"]);
    expect(ids(sortItems(items, { column: "number", direction: "desc" }))).toEqual(["b", "a", "c"]);
  });

  it("compares text case-insensitively, with numeric parts as numbers", () => {
    const items = [
      item("a", { title: "v10 release" }),
      item("b", { title: "Bug" }),
      item("c", { title: "v2 release" }),
      item("d", { title: "apple" }),
    ];
    expect(ids(sortItems(items, { column: "title", direction: "asc" }))).toEqual([
      "d",
      "b",
      "c",
      "a",
    ]);
  });

  it("puts rows without a value last regardless of direction", () => {
    const items = [
      item("none1"),
      item("m2", { milestone: "v2" }),
      item("none2"),
      item("m1", { milestone: "v1" }),
    ];
    expect(ids(sortItems(items, { column: "milestone", direction: "asc" }))).toEqual([
      "m1",
      "m2",
      "none1",
      "none2",
    ]);
    expect(ids(sortItems(items, { column: "milestone", direction: "desc" }))).toEqual([
      "m2",
      "m1",
      "none1",
      "none2",
    ]);
  });

  it("keeps the original order for equal values", () => {
    const items = [
      item("a", { commentCount: 1 }),
      item("b", { commentCount: 3 }),
      item("c", { commentCount: 1 }),
    ];
    expect(ids(sortItems(items, { column: "comments", direction: "desc" }))).toEqual([
      "b",
      "a",
      "c",
    ]);
    expect(ids(sortItems(items, { column: "comments", direction: "asc" }))).toEqual([
      "a",
      "c",
      "b",
    ]);
  });

  it("sorts dates newest or oldest first", () => {
    const items = [
      item("old", { createdAt: "2026-01-01T00:00:00Z" }),
      item("new", { createdAt: "2026-12-01T00:00:00Z" }),
      item("mid", { createdAt: "2026-06-01T00:00:00Z" }),
    ];
    expect(ids(sortItems(items, { column: "created", direction: "desc" }))).toEqual([
      "new",
      "mid",
      "old",
    ]);
  });

  it("compares Changes by additions plus deletions and puts issues (no value) last", () => {
    const items = [
      item("issue"),
      item("small", { additions: 5, deletions: 5 }),
      item("large", { additions: 1, deletions: 100 }),
    ];
    expect(ids(sortItems(items, { column: "changes", direction: "desc" }))).toEqual([
      "large",
      "small",
      "issue",
    ]);
  });

  it("orders Checks failing → running → passing and puts rows without CI last", () => {
    const items = [
      item("none"),
      item("passing", { checks: "SUCCESS" }),
      item("running", { checks: "PENDING" }),
      item("failing", { checks: "FAILURE" }),
    ];
    expect(ids(sortItems(items, { column: "checks", direction: "asc" }))).toEqual([
      "failing",
      "running",
      "passing",
      "none",
    ]);
  });

  it("compares people columns such as assignees by login and puts empty ones last", () => {
    const person = (login: string) => ({ login, avatarUrl: null });
    const items = [
      item("none"),
      item("bob", { assignees: [person("bob")] }),
      item("alice", { assignees: [person("alice"), person("zed")] }),
    ];
    expect(ids(sortItems(items, { column: "assignees", direction: "asc" }))).toEqual([
      "alice",
      "bob",
      "none",
    ]);
  });

  it("compares rows without an author (deleted) as ghost", () => {
    const items = [
      item("zoe", { author: { login: "zoe", avatarUrl: null } }),
      item("ghost", { author: null }),
      item("alice", { author: { login: "alice", avatarUrl: null } }),
    ];
    expect(ids(sortItems(items, { column: "author", direction: "asc" }))).toEqual([
      "alice",
      "ghost",
      "zoe",
    ]);
  });

  it("does not modify the original array", () => {
    const items = [item("a", { number: 1 }), item("b", { number: 2 })];
    sortItems(items, { column: "number", direction: "desc" });
    expect(ids(items)).toEqual(["a", "b"]);
  });
});

describe("parseSort", () => {
  it("reads a saved sort", () => {
    expect(parseSort('{"column":"title","direction":"desc"}')).toEqual({
      column: "title",
      direction: "desc",
    });
  });

  it("treats malformed values, unknown columns, and unknown directions as unsorted", () => {
    expect(parseSort(null)).toBeNull();
    expect(parseSort("{")).toBeNull();
    expect(parseSort("null")).toBeNull();
    expect(parseSort('"title"')).toBeNull();
    expect(parseSort('{"column":"unknown","direction":"asc"}')).toBeNull();
    expect(parseSort('{"column":"title","direction":"up"}')).toBeNull();
  });
});
