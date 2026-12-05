import { describe, expect, it } from "vitest";
import { buildRepoTree, filterExists, matchesFilter, repoName } from "./repoTree";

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
        repos: [{ fullName: "apsis-org/web", name: "web", count: 1 }],
      },
      {
        owner: "Coralworks-Dev",
        count: 4,
        repos: [
          { fullName: "Coralworks-Dev/atlas.app", name: "atlas.app", count: 3 },
          { fullName: "Coralworks-Dev/inkwell", name: "inkwell", count: 1 },
        ],
      },
      {
        owner: "novaworks-team",
        count: 2,
        repos: [{ fullName: "novaworks-team/studio", name: "studio", count: 2 }],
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

describe("repoName", () => {
  it("extracts the repository name from owner/name", () => {
    expect(repoName("apsis-org/apsis-handbook")).toBe("apsis-handbook");
    expect(repoName("solo")).toBe("solo");
  });
});
