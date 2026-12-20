import { describe, expect, it } from "vitest";
import {
  type RepoFilter,
  buildRepoTree,
  filterExists,
  matchesFilter,
  parseRepoFilter,
  repoName,
  resolveFilter,
} from "./repoTree";

const items = [
  { repository: "novaworks-team/studio" },
  { repository: "Coralworks-Dev/inkwell" },
  { repository: "Coralworks-Dev/atlas.app" },
  { repository: "novaworks-team/studio" },
  { repository: "apsis-org/web" },
  { repository: "Coralworks-Dev/atlas.app" },
  { repository: "Coralworks-Dev/atlas.app" },
];

describe("buildRepoTree", () => {
  it("groups by owner → repository and counts items", () => {
    expect(buildRepoTree(items)).toEqual([
      {
        owner: "apsis-org",
        count: 1,
        repos: [{ fullName: "apsis-org/web", name: "web", count: 1, pinned: false }],
      },
      {
        owner: "Coralworks-Dev",
        count: 4,
        repos: [
          { fullName: "Coralworks-Dev/atlas.app", name: "atlas.app", count: 3, pinned: false },
          { fullName: "Coralworks-Dev/inkwell", name: "inkwell", count: 1, pinned: false },
        ],
      },
      {
        owner: "novaworks-team",
        count: 2,
        repos: [{ fullName: "novaworks-team/studio", name: "studio", count: 2, pinned: false }],
      },
    ]);
  });

  it("puts repositories listed in repoOrder first, in that order, and the rest by name", () => {
    const tree = buildRepoTree(
      [
        { repository: "apsis-org/web" },
        { repository: "apsis-org/api" },
        { repository: "apsis-org/admin" },
        { repository: "apsis-org/zeta" },
      ],
      ["apsis-org/zeta", "Apsis-Org/WEB", "apsis-org/missing"],
    );
    expect(tree[0].repos.map((r) => r.name)).toEqual(["zeta", "web", "admin", "api"]);
  });

  it("repoOrder does not change the owner order", () => {
    const tree = buildRepoTree(items, ["novaworks-team/studio"]);
    expect(tree.map((o) => o.owner)).toEqual(["apsis-org", "Coralworks-Dev", "novaworks-team"]);
  });

  it("puts pinned repositories first in the order they were pinned, then repoOrder, then by name", () => {
    const [owner] = buildRepoTree(
      [
        { repository: "apsis-org/web" },
        { repository: "apsis-org/api" },
        { repository: "apsis-org/admin" },
        { repository: "apsis-org/zeta" },
        { repository: "apsis-org/docs" },
      ],
      ["apsis-org/zeta", "apsis-org/api"],
      ["Apsis-Org/WEB", "apsis-org/missing", "apsis-org/api"],
    );
    expect(owner.repos.map((r) => [r.name, r.pinned])).toEqual([
      ["web", true],
      ["api", true],
      ["zeta", false],
      ["admin", false],
      ["docs", false],
    ]);
  });

  it("pins do not change the owner order", () => {
    const tree = buildRepoTree(items, [], ["novaworks-team/studio"]);
    expect(tree.map((o) => o.owner)).toEqual(["apsis-org", "Coralworks-Dev", "novaworks-team"]);
  });

  it("an empty list gives an empty tree", () => {
    expect(buildRepoTree([])).toEqual([]);
  });
});

describe("matchesFilter", () => {
  const item = { repository: "Coralworks-Dev/inkwell" };

  it("all", () => {
    expect(matchesFilter(item, { kind: "all" })).toBe(true);
  });

  it("filters by owner", () => {
    expect(matchesFilter(item, { kind: "owner", owner: "Coralworks-Dev" })).toBe(true);
    expect(matchesFilter(item, { kind: "owner", owner: "novaworks-team" })).toBe(false);
  });

  it("does not match by owner name prefix", () => {
    expect(matchesFilter(item, { kind: "owner", owner: "Cloud" })).toBe(false);
  });

  it("filters by repository", () => {
    expect(matchesFilter(item, { kind: "repo", fullName: "Coralworks-Dev/inkwell" })).toBe(true);
    expect(matchesFilter(item, { kind: "repo", fullName: "Coralworks-Dev/atlas.app" })).toBe(false);
  });
});

describe("filterExists", () => {
  const tree = buildRepoTree(items);

  it("true for a target in the tree", () => {
    expect(filterExists(tree, { kind: "all" })).toBe(true);
    expect(filterExists(tree, { kind: "owner", owner: "novaworks-team" })).toBe(true);
    expect(filterExists(tree, { kind: "repo", fullName: "apsis-org/web" })).toBe(true);
  });

  it("false for a target removed by a refresh", () => {
    expect(filterExists(tree, { kind: "owner", owner: "gone-org" })).toBe(false);
    expect(filterExists(tree, { kind: "repo", fullName: "Coralworks-Dev/gone" })).toBe(false);
  });
});

describe("parseRepoFilter", () => {
  it.each<RepoFilter>([
    { kind: "all" },
    { kind: "owner", owner: "apsis-org" },
    { kind: "repo", fullName: "apsis-org/web" },
  ])("reads a saved $kind filter", (filter) => {
    expect(parseRepoFilter(JSON.stringify(filter))).toEqual(filter);
  });

  it("null when nothing is saved", () => {
    expect(parseRepoFilter(null)).toBeNull();
  });

  it.each([
    "",
    "{",
    "null",
    "1",
    '"all"',
    "[]",
    "{}",
    '{"kind":"other"}',
    '{"kind":"owner"}',
    '{"kind":"owner","owner":1}',
    '{"kind":"repo","owner":"apsis-org"}',
  ])("null for the malformed value %j", (json) => {
    expect(parseRepoFilter(json)).toBeNull();
  });
});

describe("resolveFilter", () => {
  const tree = buildRepoTree(items);
  const top: RepoFilter = { kind: "repo", fullName: "apsis-org/web" };
  const gone: RepoFilter = { kind: "repo", fullName: "apsis-org/gone" };

  it("the top repository when nothing is saved", () => {
    expect(resolveFilter(tree, null, null)).toEqual(top);
  });

  it("the top repository follows repoOrder", () => {
    const ordered = buildRepoTree(
      [{ repository: "apsis-org/api" }, { repository: "apsis-org/web" }],
      ["apsis-org/web"],
    );
    expect(resolveFilter(ordered, null, null)).toEqual(top);
  });

  it.each<RepoFilter>([
    { kind: "all" },
    { kind: "owner", owner: "novaworks-team" },
    { kind: "repo", fullName: "Coralworks-Dev/inkwell" },
  ])("keeps a saved $kind filter that exists", (saved) => {
    expect(resolveFilter(tree, saved, null)).toBe(saved);
  });

  it("the top repository when the saved target has no items", () => {
    expect(resolveFilter(tree, gone, null)).toEqual(top);
    expect(resolveFilter(tree, { kind: "owner", owner: "gone-org" }, null)).toEqual(top);
  });

  it("keeps the substitute when a repository appears above it", () => {
    const grown = buildRepoTree([...items, { repository: "apsis-org/api" }]);
    expect(resolveFilter(grown, gone, top)).toBe(top);
  });

  it("the top repository when the substitute is gone too", () => {
    const substitute: RepoFilter = { kind: "repo", fullName: "apsis-org/also-gone" };
    expect(resolveFilter(tree, gone, substitute)).toEqual(top);
  });

  it("returns to the saved filter once its items are back", () => {
    const back = buildRepoTree([...items, { repository: "apsis-org/gone" }]);
    expect(resolveFilter(back, gone, top)).toBe(gone);
  });

  it("all while the list is empty, then the top repository once items arrive", () => {
    expect(resolveFilter([], null, null)).toEqual({ kind: "all" });
    expect(resolveFilter([], gone, null)).toEqual({ kind: "all" });
    expect(resolveFilter(tree, null, null)).toEqual(top);
  });
});

describe("repoName", () => {
  it("extracts the repository name from owner/name", () => {
    expect(repoName("apsis-org/apsis-handbook")).toBe("apsis-handbook");
    expect(repoName("solo")).toBe("solo");
  });
});
