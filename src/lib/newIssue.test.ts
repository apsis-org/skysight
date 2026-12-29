import { describe, expect, it } from "vitest";
import type { EditValue_Serialize as EditValue, RepoInfo } from "../bindings";
import {
  EMPTY_DRAFT,
  buildIssue,
  forAnotherRepo,
  hasInput,
  initialRepo,
  searchRepos,
} from "./newIssue";

const repo = (name: string, canCreateIssues = true): RepoInfo => ({
  id: `id-${name}`,
  name,
  isPrivate: false,
  isArchived: false,
  canCreateIssues,
  canTriage: true,
});

const value = (id: string): EditValue => ({
  id,
  name: id,
  color: null,
  avatarUrl: null,
  url: null,
});

const chosen = { labels: [value("l")], assignees: [value("a")], project: [value("p")] };

describe("initialRepo", () => {
  const repos = [repo("web"), repo("old", false)];

  it("finds the repository regardless of case", () => {
    expect(initialRepo(repos, "Org", "org/Web")).toBe(repos[0]);
  });

  it("starts without one if none is given, it is unknown, or issues can't be created there", () => {
    expect(initialRepo(repos, "org", null)).toBeNull();
    expect(initialRepo(repos, "org", "org/api")).toBeNull();
    expect(initialRepo(repos, "org", "other/web")).toBeNull();
    expect(initialRepo(repos, "org", "org/old")).toBeNull();
  });
});

describe("forAnotherRepo", () => {
  it("keeps the text and clears what belongs to the repository", () => {
    expect(forAnotherRepo({ title: "t", body: "b", chosen })).toEqual({
      ...EMPTY_DRAFT,
      title: "t",
      body: "b",
    });
  });
});

describe("hasInput", () => {
  it("ignores blank text", () => {
    expect(hasInput(EMPTY_DRAFT)).toBe(false);
    expect(hasInput({ ...EMPTY_DRAFT, title: " ", body: "\n" })).toBe(false);
  });

  it("notices text and choices", () => {
    expect(hasInput({ ...EMPTY_DRAFT, title: "t" })).toBe(true);
    expect(hasInput({ ...EMPTY_DRAFT, body: "b" })).toBe(true);
    expect(
      hasInput({ ...EMPTY_DRAFT, chosen: { ...EMPTY_DRAFT.chosen, project: [value("p")] } }),
    ).toBe(true);
  });
});

describe("buildIssue", () => {
  it("needs a repository and a title", () => {
    expect(buildIssue(null, { ...EMPTY_DRAFT, title: "t" })).toBeNull();
    expect(buildIssue(repo("web"), { ...EMPTY_DRAFT, title: " " })).toBeNull();
  });

  it("trims the title and keeps the body as written", () => {
    expect(buildIssue(repo("web"), { title: " t ", body: "  code\n", chosen })).toEqual({
      repositoryId: "id-web",
      title: "t",
      body: "  code\n",
      labels: chosen.labels,
      assignees: chosen.assignees,
      projects: chosen.project,
    });
  });
});

describe("searchRepos", () => {
  const names = (query: string) =>
    searchRepos([repo("ai-plugins"), repo("band-app"), repo("App-web")], query).map((r) => r.name);

  it("lists everything while nothing is typed", () => {
    expect(names(" ")).toEqual(["ai-plugins", "band-app", "App-web"]);
  });

  it("matches any part of the name, with names starting with the query first", () => {
    expect(names("app")).toEqual(["App-web", "band-app"]);
    expect(names("PLUG")).toEqual(["ai-plugins"]);
    expect(names("zzz")).toEqual([]);
  });
});
