import { describe, expect, it } from "vitest";
import type { SectionSummary_Serialize as SectionSummary, View } from "../bindings";
import { NO_PROJECT } from "./columnFilter";
import {
  activeView,
  addValue,
  applySavedView,
  buildView,
  defaultViewName,
  describeView,
  isConfigured,
  isNameTaken,
  parseActiveViews,
  viewFilterValues,
  viewKey,
} from "./views";

const view = (name: string, extra: Partial<View> = {}): View => ({
  name,
  allRepos: true,
  repos: [],
  conditions: ["all"],
  labels: [],
  authors: [],
  assignees: [],
  reviewers: [],
  projects: [],
  noProject: false,
  ...extra,
});

const section = (issues: string[], prs: string[] = []): SectionSummary => {
  const summaries = (names: string[]) =>
    names.map((name) => ({ view: view(name), count: "1", hasError: false }));
  return {
    id: "o",
    title: "o",
    isViewer: false,
    hidden: false,
    issues: summaries(issues),
    prs: summaries(prs),
  };
};

const names = (sections: SectionSummary[]) => sections[0].issues.map((s) => s.view.name);

describe("isConfigured", () => {
  it("needs at least one view of either kind", () => {
    expect(isConfigured(section([]))).toBe(false);
    expect(isConfigured(section([], ["a"]))).toBe(true);
  });
});

describe("activeView", () => {
  const target = section(["a", "b"], ["c"]);

  it("shows the last viewed view of the tab and kind", () => {
    const remembered = { [viewKey("o", "issues")]: "B" };
    expect(activeView(target, "issues", remembered)?.view.name).toBe("b");
    expect(activeView(target, "prs", remembered)?.view.name).toBe("c");
  });

  it("ignores the case of the owner", () => {
    const remembered = { [viewKey("O", "issues")]: "b" };
    expect(activeView(target, "issues", remembered)?.view.name).toBe("b");
  });

  it("falls back to the first view, or null without views", () => {
    expect(activeView(target, "issues", { [viewKey("o", "issues")]: "gone" })?.view.name).toBe("a");
    expect(activeView(target, "issues", {})?.view.name).toBe("a");
    expect(activeView(section(["a"]), "prs", {})).toBeNull();
  });
});

describe("parseActiveViews", () => {
  it("drops malformed values", () => {
    expect(parseActiveViews('{"o:issues":"a","o:prs":1}')).toEqual({ "o:issues": "a" });
    for (const json of [null, "not json", "[]", "null"]) expect(parseActiveViews(json)).toEqual({});
  });

  it("finds a view saved before keys were lowercase, whatever the case of the owner", () => {
    const remembered = parseActiveViews('{"Octo-Org:issues":"b"}');
    expect(remembered[viewKey("octo-org", "issues")]).toBe("b");
    expect(remembered[viewKey("Octo-Org", "issues")]).toBe("b");
  });
});

describe("applySavedView", () => {
  it("adds a new view at the end without a count", () => {
    const next = applySavedView([section(["a"])], "o", "issues", null, view("b"));
    expect(names(next)).toEqual(["a", "b"]);
    expect(next[0].issues[1].count).toBeNull();
  });

  it("renames in place", () => {
    const next = applySavedView([section(["a", "b"])], "o", "issues", "a", view("c"));
    expect(names(next)).toEqual(["c", "b"]);
  });

  it("changes nothing if the reloaded list arrived first", () => {
    const added = applySavedView([section(["a", "b"])], "o", "issues", null, view("b"));
    expect(names(added)).toEqual(["a", "b"]);
    const renamed = applySavedView([section(["c", "b"])], "o", "issues", "a", view("c"));
    expect(names(renamed)).toEqual(["c", "b"]);
  });
});

describe("buildView", () => {
  const selection = { allRepos: false, repos: ["web"], conditions: ["author" as const] };

  it("trims the name and separates “No project” from project names", () => {
    const values = { ...viewFilterValues(null), project: ["Roadmap", NO_PROJECT] };
    const built = buildView(" Mine ", selection, values);
    expect(built).toEqual(view("Mine", { ...selection, projects: ["Roadmap"], noProject: true }));
    expect(viewFilterValues(built).project).toEqual([NO_PROJECT, "Roadmap"]);
  });

  it("can't save without a name, or without repositories or conditions", () => {
    expect(buildView(" ", selection, viewFilterValues(null))).toBeNull();
    expect(buildView("Mine", null, viewFilterValues(null))).toBeNull();
  });
});

describe("isNameTaken", () => {
  it("ignores case, and the name of the view being edited", () => {
    expect(isNameTaken(["Mine", "Bugs"], " mine ", null)).toBe(true);
    expect(isNameTaken(["Mine", "Bugs"], "MINE", "Mine")).toBe(false);
    expect(isNameTaken(["Mine", "Bugs"], "bugs", "Mine")).toBe(true);
    expect(isNameTaken(["Mine"], "Other", null)).toBe(false);
  });
});

describe("defaultViewName", () => {
  it("joins the conditions in display order", () => {
    expect(defaultViewName(["all"], [])).toBe("All open");
    expect(defaultViewName(["assignee", "author"], [])).toBe("Created by me, Assigned to me");
  });

  it("is empty without conditions", () => {
    expect(defaultViewName([], ["All open"])).toBe("");
  });

  it("adds the first free number if the name is taken, ignoring case", () => {
    expect(defaultViewName(["all"], ["All open"])).toBe("All open 2");
    expect(defaultViewName(["all"], ["all OPEN", "ALL open 2"])).toBe("All open 3");
    expect(defaultViewName(["all"], ["All open", "All open 3"])).toBe("All open 2");
    expect(defaultViewName(["all"], ["All open 2"])).toBe("All open");
  });
});

describe("addValue", () => {
  it("skips empty and repeated values", () => {
    expect(addValue(["bug"], " ui ")).toEqual(["bug", "ui"]);
    expect(addValue(["bug"], "BUG")).toEqual(["bug"]);
    expect(addValue(["bug"], "  ")).toEqual(["bug"]);
  });
});

describe("describeView", () => {
  it("lists the repositories, conditions and filters", () => {
    expect(
      describeView(
        view("x", { labels: ["bug", "ui"], projects: ["Ops"], noProject: true }),
        "issues",
      ),
    ).toBe("All repositories · All open · Labels: bug, ui · Project: No project, Ops");
  });
});
