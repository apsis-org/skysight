import { describe, expect, it } from "vitest";
import type { RepoInfo } from "../bindings";
import {
  buildSelection,
  canonicalize,
  conditionOptions,
  describeSelection,
  repoOptions,
  toggleCondition,
} from "./repoPicker";

const repo = (name: string, extra: Partial<RepoInfo> = {}): RepoInfo => ({
  id: `id-${name}`,
  name,
  isPrivate: false,
  isArchived: false,
  canCreateIssues: true,
  canTriage: true,
  ...extra,
});

describe("toggleCondition", () => {
  it('selecting "All open" clears the other filters', () => {
    expect([...toggleCondition(new Set(["author", "assignee"]), "all")]).toEqual(["all"]);
  });

  it('selecting another filter clears "All open"', () => {
    expect([...toggleCondition(new Set(["all"]), "author")]).toEqual(["author"]);
    expect([...toggleCondition(new Set(["author"]), "reviewRequested")]).toEqual([
      "author",
      "reviewRequested",
    ]);
  });

  it("deselects an already selected filter", () => {
    expect([...toggleCondition(new Set(["author", "assignee"]), "author")]).toEqual(["assignee"]);
    expect(toggleCondition(new Set(["all"]), "all").size).toBe(0);
  });
});

describe("conditionOptions", () => {
  it("offers review requests only where they apply", () => {
    const values = (kind: "issues" | "prs" | null) => conditionOptions(kind).map((o) => o.value);
    expect(values("issues")).toEqual(["all", "author", "assignee"]);
    expect(values("prs")).toContain("reviewRequested");
    expect(values(null)).toContain("reviewRequested");
  });
});

describe("canonicalize", () => {
  it("normalizes to GitHub's casing and keeps names missing from the list", () => {
    expect([...canonicalize(["studio", "OLD"], [repo("Studio"), repo("web")])]).toEqual([
      "Studio",
      "OLD",
    ]);
  });
});

describe("repoOptions", () => {
  const repos = [
    repo("web"),
    repo("Api", { isPrivate: true }),
    repo("legacy", { isArchived: true }),
    repo("blog"),
  ];

  it("orders missing selections → regular → archived, each by name", () => {
    const names = repoOptions(repos, new Set(["gone", "web"]), "").map((o) => [o.name, o.missing]);
    expect(names).toEqual([
      ["gone", true],
      ["Api", false],
      ["blog", false],
      ["web", false],
      ["legacy", false],
    ]);
  });

  it("filters by name (case-insensitive)", () => {
    expect(repoOptions(repos, new Set(), " A ").map((o) => o.name)).toEqual(["Api", "legacy"]);
    expect(repoOptions(repos, new Set(), "zzz")).toEqual([]);
  });
});

describe("buildSelection", () => {
  it("puts filters in a fixed order and repositories by name", () => {
    expect(
      buildSelection(false, new Set(["web", "Api"]), new Set(["reviewRequested", "author"])),
    ).toEqual({
      allRepos: false,
      repos: ["Api", "web"],
      conditions: ["author", "reviewRequested"],
    });
  });

  it("does not save individual repositories when all are selected", () => {
    expect(buildSelection(true, new Set(["web"]), new Set(["all"]))).toEqual({
      allRepos: true,
      repos: [],
      conditions: ["all"],
    });
  });

  it("can't save without a filter or a repository", () => {
    expect(buildSelection(false, new Set(["web"]), new Set())).toBeNull();
    expect(buildSelection(false, new Set(), new Set(["all"]))).toBeNull();
    expect(buildSelection(true, new Set(), new Set(["all"]))).not.toBeNull();
  });
});

describe("describeSelection", () => {
  it("summarizes repositories and filters briefly", () => {
    expect(
      describeSelection({ allRepos: true, repos: [], conditions: ["author", "assignee"] }),
    ).toBe("All repositories · Created by me, Assigned to me");
    expect(describeSelection({ allRepos: false, repos: ["studio"], conditions: ["all"] })).toBe(
      "studio · All open",
    );
    expect(describeSelection({ allRepos: false, repos: ["a", "b"], conditions: ["all"] })).toBe(
      "2 repositories · All open",
    );
  });
});
