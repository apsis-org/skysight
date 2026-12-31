import type {
  Condition,
  ItemKind,
  SectionSummary_Serialize as SectionSummary,
  Selection,
  View,
  ViewSummary_Serialize as ViewSummary,
} from "../bindings";
import { type FilterColumn, NO_PROJECT, filterOptionLabel } from "./columnFilter";
import { describeConditions, describeSelection } from "./repoPicker";

type SectionViews = Pick<SectionSummary, "issues" | "prs">;

/** View names are unique regardless of case (the Rust side compares them the same way). */
const nameKey = (name: string) => name.trim().toLowerCase();

/** Whether the tab has any view. Nothing is fetched for a tab without views. */
export function isConfigured(section: SectionViews): boolean {
  return section.issues.length > 0 || section.prs.length > 0;
}

// ---- Last viewed view ----

/** Name of the last viewed view, per tab and kind (`viewKey`). */
export type ActiveViews = Readonly<Record<string, string>>;

/** Lowercase, since the owner is spelled as in the config file until GitHub's spelling is known. */
export function viewKey(owner: string, kind: ItemKind): string {
  return `${owner.toLowerCase()}:${kind}`;
}

/** Reads the saved names. Drops malformed values. Keys saved before they were lowercase are converted. */
export function parseActiveViews(json: string | null): ActiveViews {
  if (!json) return {};
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return {};
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value)
      .filter((entry): entry is [string, string] => typeof entry[1] === "string")
      .map(([key, name]) => [key.toLowerCase(), name]),
  );
}

/** The view to show: the last viewed one, or the first if it no longer exists. `null` if there are no views. */
export function activeView(
  section: SectionViews & Pick<SectionSummary, "id">,
  kind: ItemKind,
  remembered: ActiveViews,
): ViewSummary | null {
  const views = section[kind];
  const name = remembered[viewKey(section.id, kind)];
  const found =
    name === undefined
      ? undefined
      : views.find((summary) => nameKey(summary.view.name) === nameKey(name));
  return found ?? views[0] ?? null;
}

/**
 * Applies a saved view to the tab list, ahead of the list being reloaded from the Rust side
 * (so the new or renamed view can be shown right away). `original` is the name before the change; `null` for a new view.
 */
export function applySavedView(
  sections: readonly SectionSummary[],
  owner: string,
  kind: ItemKind,
  original: string | null,
  view: View,
): SectionSummary[] {
  const target = nameKey(original ?? view.name);
  return sections.map((section) => {
    if (section.id !== owner) return section;
    const views = section[kind];
    const index = views.findIndex((summary) => nameKey(summary.view.name) === target);
    if (index >= 0) {
      return { ...section, [kind]: views.map((v, i) => (i === index ? { ...v, view } : v)) };
    }
    // Renamed, and the reloaded list already arrived.
    if (views.some((summary) => nameKey(summary.view.name) === nameKey(view.name))) return section;
    return { ...section, [kind]: [...views, { view, count: null, hasError: false }] };
  });
}

// ---- Editing ----

/** Fields that narrow down a view, in display order. Projects are for issues and reviewers for PRs only. */
export const VIEW_FILTERS: Readonly<Record<ItemKind, readonly FilterColumn[]>> = {
  issues: ["labels", "author", "assignees", "project"],
  prs: ["labels", "author", "assignees", "reviewers"],
};

export const VIEW_FILTER_LABEL: Readonly<Record<FilterColumn, string>> = {
  labels: "Labels",
  author: "Author",
  assignees: "Assignees",
  reviewers: "Reviewers",
  project: "Project",
};

/** Values entered per field. "No project" is `NO_PROJECT`, as in the column filter. */
export type ViewFilterValues = Readonly<Record<FilterColumn, readonly string[]>>;

const NO_VALUES: ViewFilterValues = {
  labels: [],
  author: [],
  assignees: [],
  reviewers: [],
  project: [],
};

export function viewFilterValues(view: View | null): ViewFilterValues {
  if (!view) return NO_VALUES;
  return {
    labels: view.labels,
    author: view.authors,
    assignees: view.assignees,
    reviewers: view.reviewers,
    project: view.noProject ? [NO_PROJECT, ...view.projects] : view.projects,
  };
}

/** Builds the view to save. `null` (can't save) without a name, a condition, or a repository. */
export function buildView(
  name: string,
  selection: Selection | null,
  values: ViewFilterValues,
): View | null {
  const trimmed = name.trim();
  if (!trimmed || !selection) return null;
  return {
    name: trimmed,
    ...selection,
    labels: [...values.labels],
    authors: [...values.author],
    assignees: [...values.assignees],
    reviewers: [...values.reviewers],
    projects: values.project.filter((value) => value !== NO_PROJECT),
    noProject: values.project.includes(NO_PROJECT),
  };
}

/** Whether another view already uses the name. `original` is the name of the view being edited. */
export function isNameTaken(
  names: readonly string[],
  name: string,
  original: string | null,
): boolean {
  const key = nameKey(name);
  if (original !== null && key === nameKey(original)) return false;
  return names.some((other) => nameKey(other) === key);
}

/**
 * Name a new view starts with: its conditions, numbered from 2 if another view already uses that name.
 * Empty without conditions.
 */
export function defaultViewName(conditions: Iterable<Condition>, names: readonly string[]): string {
  const base = describeConditions(conditions);
  if (!base) return "";
  let name = base;
  for (let n = 2; isNameTaken(names, name, null); n++) name = `${base} ${n}`;
  return name;
}

/** Adds a value unless it is empty or already there (regardless of case). */
export function addValue(values: readonly string[], value: string): readonly string[] {
  const trimmed = value.trim();
  if (!trimmed || values.some((v) => nameKey(v) === nameKey(trimmed))) return values;
  return [...values, trimmed];
}

/** Summary of what a view shows (tooltip of its button). */
export function describeView(view: View, kind: ItemKind): string {
  const values = viewFilterValues(view);
  return [
    describeSelection(view),
    ...VIEW_FILTERS[kind]
      .filter((column) => values[column].length > 0)
      .map(
        (column) =>
          `${VIEW_FILTER_LABEL[column]}: ${values[column].map(filterOptionLabel).join(", ")}`,
      ),
  ].join(" · ");
}
