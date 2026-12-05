import { describe, expect, it } from "vitest";
import {
  type FilterableItem,
  NO_PROJECT,
  filterOptions,
  matchesColumn,
  matchesFilters,
  parseFilters,
  searchFilterOptions,
  serializeFilters,
} from "./columnFilter";

const person = (login: string) => ({
  login,
  avatarUrl: `https://avatars.githubusercontent.com/${login}`,
});

const item = (
  labels: string[] = [],
  people: {
    author?: string | null;
    assignees?: string[];
    reviewers?: string[];
    projects?: string[];
  } = {},
): FilterableItem => ({
  labels: labels.map((name) => ({ name, color: "d73a4a" })),
  author: people.author === null ? null : person(people.author ?? "octocat"),
  assignees: (people.assignees ?? []).map(person),
  reviewers: (people.reviewers ?? []).map((name) => ({ name, avatarUrl: null, state: null })),
  projects: (people.projects ?? []).map((title) => ({
    title,
    url: `https://github.com/orgs/o/projects/${title}`,
  })),
});

describe("matchesColumn", () => {
  it("matches everything when nothing is selected", () => {
    expect(matchesColumn(item(), "labels", new Set())).toBe(true);
    expect(matchesColumn(item(["bug"]), "labels", undefined)).toBe(true);
  });

  it("matches when the row has any selected value", () => {
    const selected = new Set(["bug", "docs"]);
    expect(matchesColumn(item(["docs"]), "labels", selected)).toBe(true);
    expect(matchesColumn(item(["enhancement", "bug"]), "labels", selected)).toBe(true);
    expect(matchesColumn(item([], { assignees: ["a", "b"] }), "assignees", new Set(["b"]))).toBe(
      true,
    );
  });

  it("does not match when the row has none of the selected values", () => {
    expect(matchesColumn(item(["enhancement"]), "labels", new Set(["bug"]))).toBe(false);
    expect(matchesColumn(item(), "labels", new Set(["bug"]))).toBe(false);
    expect(matchesColumn(item(), "assignees", new Set(["a"]))).toBe(false);
  });

  it("treats names as case-sensitive", () => {
    expect(matchesColumn(item(["Bug"]), "labels", new Set(["bug"]))).toBe(false);
  });

  it("treats rows without an author as ghost", () => {
    expect(matchesColumn(item([], { author: null }), "author", new Set(["ghost"]))).toBe(true);
  });

  it("filters reviewers by team name too", () => {
    const row = item([], { reviewers: ["org/frontend"] });
    expect(matchesColumn(row, "reviewers", new Set(["org/frontend"]))).toBe(true);
  });
});

describe("Project column", () => {
  it("filters by project name", () => {
    const selected = new Set(["Roadmap"]);
    expect(matchesColumn(item([], { projects: ["Roadmap", "Ops"] }), "project", selected)).toBe(
      true,
    );
    expect(matchesColumn(item([], { projects: ["Ops"] }), "project", selected)).toBe(false);
  });

  it('keeps only rows not in any project with "No project"', () => {
    const selected = new Set([NO_PROJECT]);
    expect(matchesColumn(item(), "project", selected)).toBe(true);
    expect(matchesColumn(item([], { projects: ["Ops"] }), "project", selected)).toBe(false);
  });

  it('lists "No project" first, then the rest by name', () => {
    const items = [
      item([], { projects: ["Roadmap"] }),
      item(),
      item([], { projects: ["Alpha", "Roadmap"] }),
    ];
    expect(filterOptions(items, "project", new Set()).map((o) => [o.name, o.count])).toEqual([
      [NO_PROJECT, 1],
      ["Alpha", 1],
      ["Roadmap", 2],
    ]);
  });

  it('finds "No project" by its display name', () => {
    const options = filterOptions([item(), item([], { projects: ["Ops"] })], "project", new Set());
    expect(searchFilterOptions(options, "no proj").map((o) => o.name)).toEqual([NO_PROJECT]);
  });

  it('saves and reloads a filter with "No project" selected', () => {
    const json = JSON.stringify(serializeFilters({ project: new Set([NO_PROJECT]) }));
    expect(parseFilters(json).project).toEqual(new Set([NO_PROJECT]));
  });
});

describe("matchesFilters", () => {
  const row = item(["bug"], { author: "alice", assignees: ["bob"] });

  it("combines columns with AND", () => {
    expect(matchesFilters(row, { labels: new Set(["bug"]), author: new Set(["alice"]) })).toBe(
      true,
    );
    expect(matchesFilters(row, { labels: new Set(["bug"]), author: new Set(["carol"]) })).toBe(
      false,
    );
  });

  it("ignores the `except` column", () => {
    expect(matchesFilters(row, { author: new Set(["carol"]) }, "author")).toBe(true);
  });
});

describe("filterOptions", () => {
  it("sorts by name and counts rows that have each value", () => {
    const options = filterOptions(
      [item(["bug", "docs"]), item(["bug"]), item()],
      "labels",
      new Set(),
    );
    expect(options).toEqual([
      { name: "bug", color: "d73a4a", avatarUrl: null, count: 2 },
      { name: "docs", color: "d73a4a", avatarUrl: null, count: 1 },
    ]);
  });

  it("counts a row once even if it has the same value more than once", () => {
    expect(filterOptions([item(["bug", "bug"])], "labels", new Set())).toEqual([
      { name: "bug", color: "d73a4a", avatarUrl: null, count: 1 },
    ]);
  });

  it("keeps selected values missing from the rows with a count of 0", () => {
    expect(filterOptions([item(["bug"])], "labels", new Set(["gone"]))).toEqual([
      { name: "bug", color: "d73a4a", avatarUrl: null, count: 1 },
      { name: "gone", color: "ededed", avatarUrl: null, count: 0 },
    ]);
    expect(filterOptions([], "assignees", new Set(["gone"]))).toEqual([
      { name: "gone", color: null, avatarUrl: null, count: 0 },
    ]);
  });

  it("uses login and avatar URL as options for people columns", () => {
    const rows = [
      item([], { author: "alice" }),
      item([], { author: "alice" }),
      item([], { author: "bob" }),
    ];
    expect(filterOptions(rows, "author", new Set())).toEqual([
      { name: "alice", color: null, avatarUrl: person("alice").avatarUrl, count: 2 },
      { name: "bob", color: null, avatarUrl: person("bob").avatarUrl, count: 1 },
    ]);
  });
});

describe("searchFilterOptions", () => {
  const options = filterOptions([item(["bug", "Docs", "good first issue"])], "labels", new Set());

  it("keeps only options whose name contains the query (case-insensitive)", () => {
    expect(searchFilterOptions(options, "DOC").map((o) => o.name)).toEqual(["Docs"]);
    expect(searchFilterOptions(options, " first ").map((o) => o.name)).toEqual([
      "good first issue",
    ]);
  });

  it("returns everything for an empty query", () => {
    expect(searchFilterOptions(options, "  ")).toHaveLength(3);
  });
});

describe("parseFilters / serializeFilters", () => {
  it("reads a saved filter and writes it back in the same shape", () => {
    const json = '{"labels":["bug"],"assignees":["alice","bob"]}';
    const filters = parseFilters(json);
    expect(filters).toEqual({ labels: new Set(["bug"]), assignees: new Set(["alice", "bob"]) });
    expect(serializeFilters(filters)).toEqual({ labels: ["bug"], assignees: ["alice", "bob"] });
  });

  it("drops malformed values, unknown columns, non-string values, and empty columns", () => {
    expect(parseFilters(null)).toEqual({});
    expect(parseFilters("not json")).toEqual({});
    expect(parseFilters('["bug"]')).toEqual({});
    expect(parseFilters('{"labels":["bug",1,null,""],"milestone":["v1"],"author":[]}')).toEqual({
      labels: new Set(["bug"]),
    });
  });

  it("does not save columns with nothing selected", () => {
    expect(serializeFilters({ labels: new Set(), author: new Set(["alice"]) })).toEqual({
      author: ["alice"],
    });
  });
});
