import type { Condition, ItemKind, RepoInfo, Selection } from "../bindings";

/** Fetch filter options. This order is also the order they're saved in. */
export const CONDITION_OPTIONS: readonly { value: Condition; label: string; hint?: string }[] = [
  { value: "all", label: "All open" },
  { value: "author", label: "Created by me" },
  { value: "assignee", label: "Assigned to me" },
  { value: "reviewRequested", label: "Review requested", hint: "PRs only" },
];

/** Options for a view of `kind`. Setting up a tab (`null`) covers both kinds, so the ones for PRs only say so. */
export function conditionOptions(kind: ItemKind | null) {
  if (kind === null) return CONDITION_OPTIONS;
  return CONDITION_OPTIONS.filter(
    (option) => kind === "prs" || option.value !== "reviewRequested",
  ).map(({ value, label }) => ({ value, label, hint: undefined }));
}

/** A repository listed in the picker. */
export type RepoOption = {
  name: string;
  isPrivate: boolean;
  isArchived: boolean;
  /** Selected but missing from GitHub's list (renamed, deleted, or access lost). */
  missing: boolean;
};

const byName = (a: string, b: string) => a.localeCompare(b, "en", { sensitivity: "base" });

/**
 * Toggles a filter. Selecting "All open" clears the others, and selecting any other clears "All open"
 * (since "All open" includes everything else).
 */
export function toggleCondition(current: ReadonlySet<Condition>, value: Condition): Set<Condition> {
  if (current.has(value)) {
    const next = new Set(current);
    next.delete(value);
    return next;
  }
  if (value === "all") return new Set<Condition>(["all"]);
  const next = new Set(current);
  next.delete("all");
  next.add(value);
  return next;
}

/** Normalizes selected repository names to GitHub's casing. Names missing from the list are kept as is. */
export function canonicalize(selected: Iterable<string>, repos: readonly RepoInfo[]): Set<string> {
  const byLower = new Map(repos.map((repo) => [repo.name.toLowerCase(), repo.name]));
  return new Set([...selected].map((name) => byLower.get(name.toLowerCase()) ?? name));
}

/**
 * Repositories listed in the picker. Filters by name (case-insensitive) and orders them
 * selected-but-missing → regular → archived, each sorted by name.
 */
export function repoOptions(
  repos: readonly RepoInfo[],
  selected: ReadonlySet<string>,
  query: string,
): RepoOption[] {
  const known = new Set(repos.map((repo) => repo.name.toLowerCase()));
  const missing: RepoOption[] = [...selected]
    .filter((name) => !known.has(name.toLowerCase()))
    .map((name) => ({ name, isPrivate: false, isArchived: false, missing: true }));
  const rank = (option: RepoOption) => (option.missing ? 0 : option.isArchived ? 2 : 1);
  const needle = query.trim().toLowerCase();
  return [...missing, ...repos.map((repo) => ({ ...repo, missing: false }))]
    .filter((option) => option.name.toLowerCase().includes(needle))
    .sort((a, b) => rank(a) - rank(b) || byName(a.name, b.name));
}

/** What to save. `null` (can't save) if there is no filter or no repository is selected. */
export function buildSelection(
  allRepos: boolean,
  repos: ReadonlySet<string>,
  conditions: ReadonlySet<Condition>,
): Selection | null {
  if (conditions.size === 0) return null;
  if (!allRepos && repos.size === 0) return null;
  return {
    allRepos,
    repos: allRepos ? [] : [...repos].sort(byName),
    conditions: CONDITION_OPTIONS.map((option) => option.value).filter((value) =>
      conditions.has(value),
    ),
  };
}

/** Labels of the conditions in display order, joined with commas. Empty without conditions. */
export function describeConditions(conditions: Iterable<Condition>): string {
  const chosen = new Set(conditions);
  return CONDITION_OPTIONS.filter((option) => chosen.has(option.value))
    .map((option) => option.label)
    .join(", ");
}

/** Summary of the repositories and conditions of a view. */
export function describeSelection(selection: Selection): string {
  const repos = selection.allRepos
    ? "All repositories"
    : selection.repos.length === 1
      ? selection.repos[0]
      : `${selection.repos.length} repositories`;
  return `${repos} · ${describeConditions(selection.conditions)}`;
}
