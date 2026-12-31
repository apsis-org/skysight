/**
 * Stand-in for the Rust side, used only in development outside Tauri (a regular browser).
 * Returns mock owners and issues / PRs so the UI can be checked in a browser (design reviews, etc.).
 * `main.tsx` loads it only when `import.meta.env.DEV` and outside Tauri, so it never ships in production builds or the Tauri app.
 */
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { applyDelta } from "../lib/cellEdit";
import { type FilterableItem, matchesFilters } from "../lib/columnFilter";
import { CONDITION_OPTIONS } from "../lib/repoPicker";
import { viewFilterValues } from "../lib/views";
import type {
  AppError,
  BodyEdit,
  Comment_Serialize as Comment,
  Condition,
  CreatedIssue_Serialize as CreatedIssue,
  Delta_Serialize as Delta,
  EditChoice_Serialize as EditChoice,
  EditField,
  EditTarget,
  EditValue_Serialize as EditValue,
  FilterChoices,
  IssueAction,
  IssueActionResult_Serialize as IssueActionResult,
  IssueCandidate,
  IssueStatus_Serialize as IssueStatus,
  ItemBody_Serialize as ItemBody,
  ItemDetail_Serialize as ItemDetail,
  Item_Serialize as Item,
  ItemKind,
  Label,
  LinkedItem,
  NewIssue_Serialize as NewIssue,
  PrAction,
  PrActionResult_Serialize as PrActionResult,
  PrStatus_Serialize as PrStatus,
  Project,
  RepoInfo,
  SectionData_Serialize as SectionData,
  SectionSummary_Serialize as SectionSummary,
  Selection,
  Status_Serialize as Status,
  View,
  ViewSummary_Serialize as ViewSummary,
} from "../bindings";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** ISO 8601 timestamp `ms` before now. */
function ago(ms: number): string {
  return new Date(Date.now() - ms).toISOString();
}

const L = {
  bug: { name: "bug", color: "d73a4a" },
  enhancement: { name: "enhancement", color: "a2eeef" },
  docs: { name: ":memo: docs", color: "0075ca" },
  perf: { name: ":zap: performance", color: "fbca04" },
  ui: { name: "ui", color: "c5def5" },
  backend: { name: "backend", color: "5319e7" },
  urgent: { name: ":fire: urgent", color: "b60205" },
  goodFirst: { name: "good first issue", color: "7057ff" },
  deps: { name: "dependencies", color: "0366d6" },
  ready: { name: "ready", color: "0e8a16" },
  inReview: { name: "in-review", color: "1d76db" },
  onHold: { name: "on-hold", color: "e4e669" },
} satisfies Record<string, Label>;

const person = (login: string) => ({ login, avatarUrl: null });

/** Build one issue / PR row. Unspecified fields take issue defaults. */
function item(
  repository: string,
  number: number,
  title: string,
  options: Partial<Item> & { updatedAgo: number; createdAgo: number },
): Item {
  const { updatedAgo, createdAgo, ...rest } = options;
  const isPullRequest = rest.isPullRequest ?? false;
  return {
    id: `${repository}#${number}`,
    number,
    title,
    url: `https://github.com/${repository}/${isPullRequest ? "pull" : "issues"}/${number}`,
    state: "OPEN",
    isPullRequest,
    isDraft: false,
    repository,
    author: person("ren-okabe"),
    labels: [],
    commentCount: 0,
    reviewDecision: null,
    createdAt: ago(createdAgo),
    updatedAt: ago(updatedAgo),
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
    // A repository without write access, to check cells that can't be changed.
    canLabel: !repository.endsWith("/infra"),
    canAssign: !repository.endsWith("/infra"),
    ...rest,
  };
}

/** Build a PR row for checking what can be done with it. */
function pullRequest(
  repository: string,
  number: number,
  title: string,
  updatedAgo: number,
  rest: Partial<Item> = {},
): Item {
  return item(repository, number, title, {
    isPullRequest: true,
    updatedAgo,
    createdAgo: updatedAgo + DAY,
    additions: 24,
    deletions: 8,
    baseRef: "main",
    headRef: `topic-${number}`,
    checks: "SUCCESS",
    ...rest,
  });
}

function linked(repository: string, number: number, title: string, state = "OPEN"): LinkedItem {
  return {
    number,
    title,
    url: `https://github.com/${repository}/pull/${number}`,
    state,
    isDraft: false,
    repository,
  };
}

function project(owner: string, number: number, title: string): Project {
  return { title, url: `https://github.com/users/${owner}/projects/${number}` };
}

const VIEWER = "ren-okabe";
const ORG = "harbor-works";
/** An org with more issues than GitHub returns per search, to check long lists. */
const BIG_ORG = "tidal-labs";
const SEARCH_LIMIT = 1000;
const BIG_ORG_TOTAL = 1240;

const BIG_LABELS = Object.values(L);

const BIG_ISSUES: Item[] = Array.from({ length: SEARCH_LIMIT }, (_, i) =>
  item(
    `${BIG_ORG}/${["harbor", "buoy", "current"][i % 3]}`,
    BIG_ORG_TOTAL - i,
    `Task ${i + 1}: check the tide gauge readings`,
    {
      author: person(["mika-sato", "jonas-weber", VIEWER][i % 3]),
      labels: [
        BIG_LABELS[i % BIG_LABELS.length],
        BIG_LABELS[(i * 5 + 1) % BIG_LABELS.length],
      ].filter((label, at, all) => all.indexOf(label) === at),
      commentCount: i % 7,
      assignees: i % 4 === 0 ? [person(VIEWER)] : [],
      updatedAgo: (i + 1) * HOUR,
      createdAgo: (i + 30) * HOUR,
    },
  ),
);

const ISSUES: Record<string, Item[]> = {
  [BIG_ORG]: BIG_ISSUES,
  [VIEWER]: [
    item(`${VIEWER}/dotfiles`, 42, "zsh startup now takes over 1 second", {
      labels: [L.perf, L.bug],
      commentCount: 3,
      assignees: [person(VIEWER)],
      updatedAgo: 25 * 60 * 1000,
      createdAgo: 3 * DAY,
      linked: [linked(`${VIEWER}/dotfiles`, 43, "Lazy-load nvm and pyenv")],
      projects: [project(VIEWER, 1, "Personal backlog")],
    }),
    item(`${VIEWER}/field-notes`, 118, "Add an index page for the 2026 entries", {
      labels: [L.docs, L.enhancement],
      updatedAgo: 5 * HOUR,
      createdAgo: 12 * DAY,
      milestone: "v2.0",
    }),
    item(`${VIEWER}/field-notes`, 121, "Code blocks overflow on narrow screens", {
      labels: [L.ui, L.bug, L.goodFirst],
      commentCount: 1,
      updatedAgo: 2 * DAY,
      createdAgo: 2 * DAY,
    }),
    item(`${VIEWER}/ledger-cli`, 7, "CSV import treats full-width spaces as delimiters", {
      labels: [L.bug],
      commentCount: 6,
      assignees: [person(VIEWER)],
      updatedAgo: 9 * DAY,
      createdAgo: 40 * DAY,
      milestone: "0.4",
    }),
    item(`${VIEWER}/ledger-cli`, 9, "Support multiple currencies in a single ledger", {
      labels: [L.enhancement, L.onHold],
      commentCount: 12,
      updatedAgo: 35 * DAY,
      createdAgo: 120 * DAY,
    }),
  ],
  [ORG]: [
    item(`${ORG}/dock-api`, 512, "Webhook retries create duplicate orders", {
      author: person("mika-sato"),
      labels: [L.urgent, L.bug, L.backend],
      commentCount: 14,
      assignees: [person(VIEWER), person("mika-sato")],
      updatedAgo: 8 * 60 * 1000,
      createdAgo: 1 * DAY,
      milestone: "2026-12 release",
      linked: [linked(`${ORG}/dock-api`, 515, "Make webhook handler idempotent")],
      projects: [
        { title: "Platform roadmap", url: `https://github.com/orgs/${ORG}/projects/3` },
        { title: "Incident follow-ups", url: `https://github.com/orgs/${ORG}/projects/5` },
      ],
    }),
    item(`${ORG}/dock-api`, 498, "Rate limit headers are missing on 429 responses", {
      author: person("jonas-weber"),
      labels: [L.backend, L.ready],
      commentCount: 2,
      assignees: [person(VIEWER)],
      updatedAgo: 3 * HOUR,
      createdAgo: 6 * DAY,
    }),
    item(`${ORG}/dock-web`, 1203, "Invoice PDF dates are off by one day (time zone)", {
      author: person("aoi-nakamura"),
      labels: [L.bug, L.inReview],
      commentCount: 5,
      assignees: [person(VIEWER)],
      updatedAgo: 6 * HOUR,
      createdAgo: 4 * DAY,
      linked: [linked(`${ORG}/dock-web`, 1207, "Format invoice dates in the account time zone")],
    }),
    item(`${ORG}/dock-web`, 1188, "Dark mode: chart tooltips are unreadable", {
      author: person("jonas-weber"),
      labels: [L.ui, L.goodFirst],
      updatedAgo: 1 * DAY,
      createdAgo: 15 * DAY,
    }),
    item(`${ORG}/dock-web`, 1150, "Migrate the settings screen to the new form components", {
      labels: [L.ui, L.enhancement, L.onHold],
      commentCount: 9,
      assignees: [person(VIEWER)],
      updatedAgo: 18 * DAY,
      createdAgo: 60 * DAY,
      milestone: "Q1 2027",
    }),
    item(`${ORG}/infra`, 77, "Upgrade the staging DB to Postgres 17", {
      author: person("mika-sato"),
      labels: [L.deps],
      commentCount: 4,
      updatedAgo: 4 * DAY,
      createdAgo: 20 * DAY,
    }),
  ],
};

const PRS: Record<string, Item[]> = {
  [VIEWER]: [
    item(`${VIEWER}/dotfiles`, 43, "Lazy-load nvm and pyenv", {
      isPullRequest: true,
      labels: [L.perf],
      updatedAgo: 20 * 60 * 1000,
      createdAgo: 1 * DAY,
      additions: 48,
      deletions: 31,
      baseRef: "main",
      headRef: "perf/lazy-load",
      checks: "SUCCESS",
      linked: [linked(`${VIEWER}/dotfiles`, 42, "zsh startup now takes over 1 second")],
    }),
    item(`${VIEWER}/field-notes`, 119, "WIP: Generate OG images at build time", {
      isPullRequest: true,
      isDraft: true,
      labels: [L.enhancement],
      updatedAgo: 2 * DAY,
      createdAgo: 5 * DAY,
      additions: 612,
      deletions: 18,
      baseRef: "main",
      headRef: "feature/og-images",
      checks: "PENDING",
    }),
    // One for each case of the merge button. What GitHub says about them is in PR_STATUS.
    pullRequest(
      `${VIEWER}/field-notes`,
      123,
      "Failing checks: rewrite the link checker",
      3 * HOUR,
      {
        checks: "FAILURE",
      },
    ),
    pullRequest(`${VIEWER}/ledger-cli`, 12, "Conflicts: rename the import module", 6 * HOUR),
    pullRequest(`${VIEWER}/ledger-cli`, 13, "Merge queue: cache exchange rates", 7 * HOUR),
    pullRequest(`${VIEWER}/ledger-cli`, 14, "Unknown result: drop the old CSV parser", 8 * HOUR),
    pullRequest(`${VIEWER}/ledger-cli`, 15, "Pushed meanwhile: validate dates", 9 * HOUR),
    pullRequest(`${VIEWER}/ledger-cli`, 16, "Never worked out: update the changelog", 10 * HOUR),
  ],
  [ORG]: [
    item(`${ORG}/dock-api`, 515, "Make webhook handler idempotent", {
      isPullRequest: true,
      labels: [L.urgent, L.backend],
      commentCount: 7,
      reviewDecision: "CHANGES_REQUESTED",
      reviewers: [
        { name: "mika-sato", avatarUrl: null, state: "CHANGES_REQUESTED" },
        { name: "jonas-weber", avatarUrl: null, state: "COMMENTED" },
      ],
      updatedAgo: 12 * 60 * 1000,
      createdAgo: 20 * HOUR,
      additions: 214,
      deletions: 57,
      baseRef: "main",
      headRef: "fix/webhook-idempotency",
      checks: "FAILURE",
      linked: [linked(`${ORG}/dock-api`, 512, "Webhook retries create duplicate orders")],
    }),
    item(`${ORG}/dock-web`, 1207, "Format invoice dates in the account time zone", {
      isPullRequest: true,
      labels: [L.bug],
      commentCount: 2,
      reviewDecision: "APPROVED",
      reviewers: [{ name: "aoi-nakamura", avatarUrl: null, state: "APPROVED" }],
      updatedAgo: 2 * HOUR,
      createdAgo: 2 * DAY,
      additions: 36,
      deletions: 12,
      baseRef: "main",
      headRef: "fix/invoice-timezone",
      checks: "SUCCESS",
      linked: [linked(`${ORG}/dock-web`, 1203, "Invoice PDF dates are off by one day (time zone)")],
    }),
    item(`${ORG}/dock-web`, 1209, "Support dark mode in chart tooltips", {
      isPullRequest: true,
      author: person("jonas-weber"),
      labels: [L.ui],
      reviewDecision: "REVIEW_REQUIRED",
      reviewers: [
        { name: VIEWER, avatarUrl: null, state: null },
        { name: "harbor-works/frontend", avatarUrl: null, state: null },
      ],
      updatedAgo: 4 * HOUR,
      createdAgo: 4 * HOUR,
      additions: 88,
      deletions: 40,
      baseRef: "main",
      headRef: "jonas/tooltip-dark",
      checks: "PENDING",
    }),
    item(`${ORG}/dock-web`, 1196, "Bump vite from 7.3.1 to 8.0.16", {
      isPullRequest: true,
      author: person("dependabot"),
      labels: [L.deps],
      reviewDecision: "REVIEW_REQUIRED",
      reviewers: [{ name: VIEWER, avatarUrl: null, state: null }],
      updatedAgo: 3 * DAY,
      createdAgo: 9 * DAY,
      additions: 120,
      deletions: 118,
      baseRef: "main",
      headRef: "dependabot/npm_and_yarn/vite-8.0.16",
      checks: "SUCCESS",
    }),
    item(`${ORG}/infra`, 80, "Upgrade staging database to Postgres 17", {
      isPullRequest: true,
      author: person("mika-sato"),
      labels: [L.deps],
      commentCount: 1,
      reviewDecision: "APPROVED",
      reviewers: [
        { name: VIEWER, avatarUrl: null, state: "APPROVED" },
        { name: "jonas-weber", avatarUrl: null, state: "APPROVED" },
      ],
      updatedAgo: 1 * DAY,
      createdAgo: 3 * DAY,
      additions: 14,
      deletions: 9,
      baseRef: "main",
      headRef: "mika/pg17",
    }),
  ],
};

function repo(
  name: string,
  isPrivate: boolean,
  isArchived: boolean,
  rest: Partial<RepoInfo> = {},
): RepoInfo {
  return {
    id: name,
    name,
    isPrivate,
    isArchived,
    canCreateIssues: !isArchived,
    canTriage: true,
    ...rest,
  };
}

const REPOS: Record<string, RepoInfo[]> = {
  [VIEWER]: [
    repo("dotfiles", false, false),
    repo("field-notes", false, false),
    repo("ledger-cli", true, false),
    repo("old-blog", false, true),
  ],
  [ORG]: [
    repo("dock-api", true, false),
    repo("dock-web", true, false),
    repo("infra", true, false, { canTriage: false }),
  ],
  [BIG_ORG]: [
    repo("buoy", false, false),
    repo("current", false, false),
    repo("harbor", false, false),
  ],
  "lantern-oss": [repo("lantern", false, false), repo("lantern-docs", false, false)],
  "old-team": [repo("legacy", true, true)],
};

type Views = Record<ItemKind, View[]>;

function view(name: string, conditions: Condition[], rest: Partial<View> = {}): View {
  return {
    name,
    allRepos: true,
    repos: [],
    conditions,
    labels: [],
    authors: [],
    assignees: [],
    reviewers: [],
    projects: [],
    noProject: false,
    ...rest,
  };
}

const owners: { id: string; isViewer: boolean; hidden: boolean; views: Views }[] = [
  {
    id: VIEWER,
    isViewer: true,
    hidden: false,
    views: { issues: [view("All open", ["all"])], prs: [view("All open", ["all"])] },
  },
  {
    id: ORG,
    isViewer: false,
    hidden: false,
    views: {
      issues: [
        view("My issues", ["author", "assignee"]),
        view("Bugs", ["all"], { labels: ["bug"] }),
        view("No project", ["all"], { noProject: true }),
      ],
      prs: [
        view("Created by me", ["author"]),
        view("To review", ["reviewRequested"]),
        view("Mine and to review", ["author", "reviewRequested"]),
      ],
    },
  },
  {
    id: BIG_ORG,
    isViewer: false,
    hidden: false,
    views: {
      issues: [view("All open", ["all"]), view("Urgent", ["all"], { labels: [L.urgent.name] })],
      prs: [],
    },
  },
  { id: "lantern-oss", isViewer: false, hidden: false, views: { issues: [], prs: [] } },
  { id: "old-team", isViewer: false, hidden: true, views: { issues: [], prs: [] } },
];

const fetchedAt = Date.now() - 2 * 60 * 1000;

/** Names of the first views, as on the Rust side. */
const CONDITION_NAMES = Object.fromEntries(
  CONDITION_OPTIONS.map(({ value, label }) => [value, label]),
) as Record<Condition, string>;

const MARKERS: Record<Condition, string> = {
  all: "All",
  author: "Author",
  assignee: "Assignee",
  reviewRequested: "Reviewer",
};

function meets(target: Item, condition: Condition): boolean {
  switch (condition) {
    case "all":
      return true;
    case "author":
      return target.author?.login === VIEWER;
    case "assignee":
      return target.assignees.some((p) => p.login === VIEWER);
    case "reviewRequested":
      return target.reviewers.some((r) => r.name === VIEWER);
  }
}

/** Rows of a view, put together the same way as on the Rust side (except that names are case-sensitive here). */
function viewItems(owner: string, kind: ItemKind, target: View) {
  const fetched = ((kind === "issues" ? ISSUES : PRS)[owner] ?? [])
    .filter((i) => target.allRepos || target.repos.includes(i.repository.split("/")[1]))
    .map((i) => ({ ...i, matched: target.conditions.filter((c) => meets(i, c)) }))
    .filter((i) => i.matched.length > 0)
    .map(({ matched, ...i }) => ({
      ...i,
      tags: target.conditions.length > 1 ? matched.map((c) => MARKERS[c]) : [],
    }));
  const values = viewFilterValues(target);
  const filters = Object.fromEntries(
    Object.entries(values).map(([column, names]) => [column, new Set(names)]),
  );
  const items = fetched.filter((i: FilterableItem) => matchesFilters(i, filters));
  return {
    items: items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    fetchedCount: fetched.length,
    truncated: owner === BIG_ORG && kind === "issues",
    narrowed: Object.values(values).some((names) => names.length > 0),
  };
}

function summarize(owner: string, kind: ItemKind, target: View): ViewSummary {
  const { items, truncated, narrowed } = viewItems(owner, kind, target);
  const count = !truncated
    ? String(items.length)
    : narrowed
      ? `${items.length}+`
      : `${items.length} / ${BIG_ORG_TOTAL}`;
  return { view: target, count, hasError: false };
}

function listSections(): SectionSummary[] {
  return owners.map(({ id, isViewer, hidden, views }) => ({
    id,
    title: id,
    isViewer,
    hidden,
    issues: views.issues.map((v) => summarize(id, "issues", v)),
    prs: views.prs.map((v) => summarize(id, "prs", v)),
  }));
}

function sectionData(id: string, kind: ItemKind, name: string): SectionData {
  const target = owners.find((o) => o.id === id)?.views[kind].find((v) => v.name === name);
  if (!target) throw new Error(`mockTauri: unknown view ${name}`);
  const { items, fetchedCount, truncated } = viewItems(id, kind, target);
  return {
    sectionId: id,
    kind,
    view: name,
    repoOrder: [],
    items,
    fetchedCount,
    truncated,
    error: null,
    fetchedAt,
  };
}

function filterChoices(owner: string, kind: ItemKind): FilterChoices {
  const items = (kind === "issues" ? ISSUES : PRS)[owner] ?? [];
  const unique = (names: string[]) => [...new Set(names)].sort((a, b) => a.localeCompare(b));
  const labels = new Map(items.flatMap((i) => i.labels).map((label) => [label.name, label]));
  return {
    labels: [...labels.values()].sort((a, b) => a.name.localeCompare(b.name)),
    authors: unique(items.map((i) => i.author?.login ?? "ghost")),
    assignees: unique(items.flatMap((i) => i.assignees.map((p) => p.login))),
    reviewers: unique(items.flatMap((i) => i.reviewers.map((reviewer) => reviewer.name))),
    projects: unique(items.flatMap((i) => i.projects.map((p) => p.title))),
  };
}

/** Adding a new issue to this project fails, to check what is shown when only that fails. */
const FAILING_PROJECT = "Locked board (adding fails)";
/** Creating an issue with this title ends without telling whether it was created. */
const UNKNOWN_OUTCOME_TITLE = "timeout";

/** Projects of each owner, including ones no item is in. */
const PROJECTS: Record<string, Project[]> = {
  [VIEWER]: [project(VIEWER, 1, "Personal backlog"), project(VIEWER, 2, "Reading list")],
  [ORG]: [
    { title: "Platform roadmap", url: `https://github.com/orgs/${ORG}/projects/3` },
    { title: "Incident follow-ups", url: `https://github.com/orgs/${ORG}/projects/5` },
    { title: "Hiring", url: `https://github.com/orgs/${ORG}/projects/8` },
    { title: FAILING_PROJECT, url: `https://github.com/orgs/${ORG}/projects/9` },
  ],
};

const PEOPLE = [VIEWER, "mika-sato", "jonas-weber", "aoi-nakamura"];

function editValue(id: string, name: string, rest: Partial<EditValue> = {}): EditValue {
  return { id, name, color: null, avatarUrl: null, url: null, ...rest };
}

/** Finds the row and replaces it with the result of `change`. */
function updateItem(id: string, change: (target: Item) => Item): void {
  const opened = changedItems.get(id);
  if (opened) changedItems.set(id, change(opened));
  for (const lists of [ISSUES, PRS]) {
    for (const items of Object.values(lists)) {
      const index = items.findIndex((i) => i.id === id);
      if (index >= 0) items[index] = change(items[index]);
    }
  }
}

/** How long reading the choices of a cell takes. */
const CHOICES_MS = 1200;

/** Labels on GitHub that the list doesn't show yet, by item, to check choices that differ from the row. */
const UNLISTED_LABELS = new Map([[`${ORG}/dock-web#1150`, new Set([L.ready.name])]]);

async function editChoices(id: string, field: EditField): Promise<EditChoice[]> {
  await new Promise((resolve) => setTimeout(resolve, CHOICES_MS));
  const target = [ISSUES, PRS]
    .flatMap((lists) => Object.values(lists).flat())
    .find((i) => i.id === id);
  if (!target) throw new Error(`mockTauri: unknown item ${id}`);
  const owner = target.repository.split("/")[0];
  if (lacksProjectScope(owner, field)) return fail({ kind: "missingProjectScope" });
  const has = {
    labels: new Set([
      ...target.labels.map((label) => label.name),
      ...(UNLISTED_LABELS.get(id) ?? []),
    ]),
    assignees: new Set(target.assignees.map((p) => p.login)),
    project: new Set(target.projects.map((p) => p.url)),
  }[field];
  return choiceValues(owner, field)
    .map((value) => ({ value, selected: has.has(value.id), locked: null }))
    .sort((a, b) => Number(b.selected) - Number(a.selected));
}

/** Everything that can be chosen for a field in the owner's repositories. */
function choiceValues(owner: string, field: EditField): EditValue[] {
  switch (field) {
    case "labels":
      return Object.values(L).map(({ name, color }) => editValue(name, name, { color }));
    case "assignees":
      return PEOPLE.map((login) => editValue(login, login));
    case "project":
      return (PROJECTS[owner] ?? []).map(({ title, url }) => editValue(url, title, { url }));
  }
}

/** An owner whose projects can't be changed for lack of the scope. */
function lacksProjectScope(owner: string, field: EditField): boolean {
  return owner === BIG_ORG && field === "project";
}

/** Fails a command the way the Rust side does: with an `AppError` instead of an `Error`. */
function fail(error: AppError): Promise<never> {
  return Promise.reject(error);
}

function newIssueChoices(
  repositoryId: string,
  field: EditField,
): EditChoice[] | Promise<EditChoice[]> {
  const owner = Object.keys(REPOS).find((o) => REPOS[o].some((r) => r.id === repositoryId)) ?? "";
  if (lacksProjectScope(owner, field)) return fail({ kind: "missingProjectScope" });
  return choiceValues(owner, field).map((value) => ({ value, selected: false, locked: null }));
}

async function createIssue(owner: string, issue: NewIssue): Promise<CreatedIssue> {
  await new Promise((resolve) => setTimeout(resolve, 600));
  if (issue.title === UNKNOWN_OUTCOME_TITLE) {
    return fail({ kind: "maybeCreated", message: "operation timed out" });
  }
  const added = issue.projects.filter((p) => p.name !== FAILING_PROJECT);
  const items = (ISSUES[owner] ??= []);
  const number = Math.max(0, ...items.map((i) => i.number)) + 1;
  const created = item(`${owner}/${issue.repositoryId}`, number, issue.title, {
    author: person(VIEWER),
    labels: issue.labels.map(({ name, color }) => ({ name, color: color ?? "ededed" })),
    assignees: issue.assignees.map(({ name }) => person(name)),
    projects: added.map(({ name, url }) => ({ title: name, url: url ?? "" })),
    updatedAgo: 0,
    createdAgo: 0,
  });
  // Shown right away, without waiting for GitHub's search to find it.
  items.push(created);
  void emit("section-updated", { sectionId: owner, kind: "issues" });
  return {
    number,
    url: created.url,
    projectError:
      added.length < issue.projects.length
        ? { kind: "edit", message: "You don't have permission to add items to this project." }
        : null,
  };
}

/** PRs that GitHub doesn't let you merge as they are. */
const PR_STATUS: Record<string, Partial<PrStatus>> = {
  [`${VIEWER}/ledger-cli#12`]: { mergeability: "conflicting" },
  [`${VIEWER}/ledger-cli#13`]: { mergeability: "queue" },
  [`${VIEWER}/ledger-cli#16`]: { mergeability: "unknown" },
  [`${ORG}/dock-api#515`]: { mergeability: "blocked" },
  [`${ORG}/dock-web#1209`]: { mergeability: "blocked" },
  [`${ORG}/dock-web#1196`]: { mergeability: "behind" },
  // No write access, as in `item`.
  [`${ORG}/infra#80`]: { canMerge: false, canClose: false, canEditBody: false },
};
/** Merging, closing, or reopening this PR ends without telling whether it was done. */
const UNKNOWN_OUTCOME_PR = `${VIEWER}/ledger-cli#14`;
/** Merging this PR is refused because of a new commit. */
const PUSHED_PR = `${VIEWER}/ledger-cli#15`;
/** Commenting this ends without telling whether it was posted. */
const UNKNOWN_OUTCOME_COMMENT = "timeout";
/** Closing or reopening this issue ends without telling whether it was done. */
const UNKNOWN_OUTCOME_ISSUE = `${VIEWER}/ledger-cli#7`;
/** Saving this as a body ends without telling whether it was saved. */
const UNKNOWN_OUTCOME_BODY = "timeout";
/** The body of this issue is changed by someone else before it is first saved here. */
const CHANGED_ELSEWHERE_ISSUE = `${VIEWER}/ledger-cli#7`;
/** Searching for this text fails. */
const FAILING_SEARCH = "timeout";

/** Issues and PRs changed in the detail panel. They stay here after leaving the list. */
const changedItems = new Map<string, Item>();
/** Comments posted here. */
const posted = new Map<string, Comment[]>();
/** Bodies changed here (Markdown). */
const bodies = new Map<string, string>();

function findItem(id: string): Item {
  const found =
    changedItems.get(id) ??
    [ISSUES, PRS].flatMap((lists) => Object.values(lists).flat()).find((i) => i.id === id);
  if (!found) throw new Error(`mockTauri: unknown item ${id}`);
  return found;
}

function itemBody(id: string): ItemBody {
  const { repository, number, updatedAt } = findItem(id);
  const body = bodies.get(id) ?? `Description of ${repository}#${number}.`;
  return { body, bodyHtml: body === "" ? "" : toHtml(body, repository), updatedAt };
}

function itemDetail(id: string): ItemDetail {
  const comments = posted.get(id) ?? [];
  return {
    ...itemBody(id),
    comments,
    commentCount: comments.length,
    reviewCount: 0,
    omittedCount: 0,
  };
}

async function updateBody(
  owner: string,
  kind: ItemKind,
  id: string,
  edit: BodyEdit,
): Promise<ItemBody> {
  await new Promise((resolve) => setTimeout(resolve, 600));
  if (edit.body === UNKNOWN_OUTCOME_BODY) {
    return fail({ kind: "outcomeUnknown", message: "operation timed out" });
  }
  if (id === CHANGED_ELSEWHERE_ISSUE && !bodies.has(id)) {
    bodies.set(id, `${itemBody(id).body}\n\n## Notes\n\nAdded by someone else.`);
    changeState(owner, kind, id, findItem(id).state);
  }
  const { body } = itemBody(id);
  if (body !== edit.body) {
    if (![edit.baseBody, ...edit.sentBodies].includes(body)) return fail({ kind: "bodyChanged" });
    bodies.set(id, edit.body);
    changeState(owner, kind, id, findItem(id).state);
  }
  return itemBody(id);
}

async function renderMarkdown(text: string, repository: string | null): Promise<string> {
  await new Promise((resolve) => setTimeout(resolve, 400));
  return toHtml(text, repository);
}

/** Stands in for GitHub's rendering: only headings and `#123` are converted. */
function toHtml(text: string, repository: string | null): string {
  const blocks = text.split(/\n{2,}/).map((block) => {
    const heading = /^(#{1,6}) (.*)$/.exec(block);
    const element = document.createElement(heading ? `h${heading[1]?.length}` : "p");
    element.textContent = heading?.[2] ?? block;
    return element.outerHTML;
  });
  const html = blocks.join("\n");
  if (!repository) return html;
  return html.replace(
    /(^|[\s>(])#(\d+)\b/g,
    `$1<a href="https://github.com/${repository}/issues/$2">#$2</a>`,
  );
}

function prStatus(id: string): PrStatus {
  const { state, isDraft, updatedAt, reviewDecision, checks } = findItem(id);
  const status: PrStatus = {
    state,
    isDraft,
    updatedAt,
    headOid: "0".repeat(40),
    reviewDecision,
    checks,
    mergeability: isDraft ? "draft" : "ready",
    mergeMethods: ["MERGE", "SQUASH", "REBASE"],
    defaultMergeMethod: "SQUASH",
    canComment: true,
    canMerge: true,
    canClose: true,
    canEditBody: true,
    ...PR_STATUS[id],
    canReopen: false,
  };
  const isOpen = state === "OPEN";
  return {
    ...status,
    canMerge: status.canMerge && isOpen,
    canClose: status.canClose && isOpen,
    canReopen: state === "CLOSED",
  };
}

async function postComment(id: string, body: string): Promise<Comment> {
  if (body === UNKNOWN_OUTCOME_COMMENT) {
    return fail({ kind: "maybeCommented", message: "operation timed out" });
  }
  const paragraph = document.createElement("p");
  paragraph.textContent = body;
  const comments = posted.get(id) ?? [];
  const comment: Comment = {
    author: person(VIEWER),
    bodyHtml: paragraph.outerHTML,
    createdAt: ago(0),
    url: `${findItem(id).url}#issuecomment-${comments.length + 1}`,
    reviewState: null,
    threads: [],
  };
  posted.set(id, [...comments, comment]);
  return comment;
}

/** Changes an item's state, or only its updated time if it is in that state already. The lists show it only after a while, as with GitHub's search. */
function changeState(owner: string, kind: ItemKind, id: string, state: string): void {
  changedItems.set(id, { ...findItem(id), state, updatedAt: ago(0) });
  setTimeout(() => {
    const latest = findItem(id);
    const lists = kind === "issues" ? ISSUES : PRS;
    const others = (lists[owner] ?? []).filter((i) => i.id !== id);
    lists[owner] = latest.state === "OPEN" ? [...others, latest] : others;
    void emit("section-updated", { sectionId: owner, kind });
  }, 3000);
}

async function runPrAction(owner: string, id: string, action: PrAction): Promise<PrActionResult> {
  await new Promise((resolve) => setTimeout(resolve, 600));
  let comment: Comment | null = null;
  if (action.kind === "comment") {
    comment = await postComment(id, action.body);
  } else if (id === UNKNOWN_OUTCOME_PR) {
    return fail({ kind: "outcomeUnknown", message: "operation timed out" });
  } else if (action.kind === "merge" && id === PUSHED_PR) {
    return fail({
      kind: "actionRefused",
      message: "Head branch was modified. Review and try the merge again.",
    });
  }
  const { state } = findItem(id);
  const states = { comment: state, merge: "MERGED", close: "CLOSED", reopen: "OPEN" };
  changeState(owner, "prs", id, states[action.kind]);
  return { status: prStatus(id), comment };
}

/** Why issues were closed here. */
const closeReasons = new Map<string, string>();

function issueStatus(id: string): IssueStatus {
  const { state, updatedAt, repository } = findItem(id);
  // No write access, as in `item`.
  const canChange = !repository.endsWith("/infra");
  return {
    state,
    stateReason: closeReasons.get(id) ?? null,
    updatedAt,
    canComment: true,
    canClose: canChange && state === "OPEN",
    canReopen: canChange && state === "CLOSED",
    canEditBody: canChange,
  };
}

async function runIssueAction(
  owner: string,
  id: string,
  action: IssueAction,
): Promise<IssueActionResult> {
  await new Promise((resolve) => setTimeout(resolve, 600));
  if (action.kind === "comment") {
    const comment = await postComment(id, action.body);
    changeState(owner, "issues", id, findItem(id).state);
    return { status: issueStatus(id), comment };
  }
  if (id === UNKNOWN_OUTCOME_ISSUE) {
    return fail({ kind: "outcomeUnknown", message: "operation timed out" });
  }
  if (action.kind === "close") {
    const reasons = { completed: "COMPLETED", notPlanned: "NOT_PLANNED", duplicate: "DUPLICATE" };
    closeReasons.set(id, reasons[action.reason.kind]);
  } else {
    closeReasons.set(id, "REOPENED");
  }
  changeState(owner, "issues", id, action.kind === "close" ? "CLOSED" : "OPEN");
  return { status: issueStatus(id), comment: null };
}

/** Like GitHub, finds only whole words. */
async function findDuplicateCandidates(
  id: string,
  repository: string,
  text: string,
): Promise<IssueCandidate[]> {
  await new Promise((resolve) => setTimeout(resolve, 400));
  if (text === FAILING_SEARCH) return fail({ kind: "network", message: "operation timed out" });
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const all = [...Object.values(ISSUES).flat(), ...changedItems.values()].filter(
    (i) => i.repository === repository && !i.isPullRequest && i.id !== id,
  );
  return [...new Map(all.map((i) => [i.id, i])).values()]
    .filter((i) => {
      const title = i.title.toLowerCase().split(/\W+/);
      return text.replace("#", "") === String(i.number) || words.every((w) => title.includes(w));
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 20)
    .map(({ id: found, number, title, state }) => ({ id: found, number, title, state }));
}

/** Changes that can be undone. The index is the change's ID. */
const edits: { target: EditTarget; field: EditField; delta: Delta }[] = [];

function applyEdit(target: EditTarget, field: EditField, delta: Delta): void {
  if (field === "labels") {
    for (const { name } of delta.remove) UNLISTED_LABELS.get(target.itemId)?.delete(name);
  }
  updateItem(target.itemId, (i) => applyDelta(i, field, delta));
  void emit("section-updated", { sectionId: target.sectionId, kind: target.kind });
}

const status: Status = {
  configPath: "~/.config/skysight/config.yml",
  configError: null,
  connectionError: null,
  lastFetchedAt: fetchedAt,
  rateLimit: {
    cost: 1,
    limit: 5000,
    remaining: 4871,
    resetAt: new Date(Date.now() + 38 * 60 * 1000).toISOString(),
  },
  totalCost: 129,
  pollIntervalMinutes: 5,
  slowedDown: false,
  updateReady: null,
};

type Args = Record<string, unknown> | undefined;

function handle(cmd: string, args: Args): unknown {
  switch (cmd) {
    case "list_sections":
      return listSections();
    case "get_section":
      return sectionData(String(args?.id), args?.kind as ItemKind, String(args?.view));
    case "get_status":
      // Return a new object each time so the UI re-renders after updates.
      return { ...status };
    case "list_repos":
      return REPOS[String(args?.owner)] ?? [];
    case "refresh":
    case "open_url":
    case "restart_app":
      return null;
    case "get_filter_choices":
      return filterChoices(String(args?.owner), args?.kind as ItemKind);
    case "get_edit_choices":
      return editChoices(String(args?.id), args?.field as EditField);
    case "get_item_detail":
      return itemDetail(String(args?.id));
    case "render_markdown":
      return renderMarkdown(String(args?.text), (args?.repository as string | null) ?? null);
    case "get_pr_status":
      return prStatus(String(args?.id));
    case "run_pr_action":
      return runPrAction(String(args?.owner), String(args?.id), args?.action as PrAction);
    case "get_issue_status":
      return issueStatus(String(args?.id));
    case "run_issue_action":
      return runIssueAction(String(args?.owner), String(args?.id), args?.action as IssueAction);
    case "update_body":
      return updateBody(
        String(args?.owner),
        args?.kind as ItemKind,
        String(args?.id),
        args?.edit as BodyEdit,
      );
    case "find_duplicate_candidates":
      return findDuplicateCandidates(
        String(args?.id),
        String(args?.repository),
        String(args?.text),
      );
    case "get_new_issue_choices":
      return newIssueChoices(String(args?.repositoryId), args?.field as EditField);
    case "create_issue":
      return createIssue(String(args?.owner), args?.issue as NewIssue);
    case "edit_item": {
      const edit = {
        target: args?.target as EditTarget,
        field: args?.field as EditField,
        delta: args?.delta as Delta,
      };
      applyEdit(edit.target, edit.field, edit.delta);
      return edits.push(edit) - 1;
    }
    case "undo_edit": {
      const { target, field, delta } = edits[Number(args?.change)];
      applyEdit(target, field, { add: delta.remove, remove: delta.add });
      return false;
    }
    case "set_up_owner": {
      const owner = owners.find((o) => o.id === args?.owner);
      const selection = args?.selection as Selection;
      const first = (conditions: Condition[]) =>
        conditions.length > 0
          ? [
              view(conditions.map((c) => CONDITION_NAMES[c]).join(", "), conditions, {
                allRepos: selection.allRepos,
                repos: selection.repos,
              }),
            ]
          : [];
      if (owner) {
        owner.views = {
          issues: first(selection.conditions.filter((c) => c !== "reviewRequested")),
          prs: first(selection.conditions),
        };
      }
      void emit("sections-changed", null);
      return null;
    }
    case "save_view": {
      const views = owners.find((o) => o.id === args?.owner)?.views[args?.kind as ItemKind];
      const index = views?.findIndex((v) => v.name === args?.original) ?? -1;
      const saved = args?.view as View;
      if (index >= 0) views?.splice(index, 1, saved);
      else views?.push(saved);
      void emit("sections-changed", null);
      return null;
    }
    case "delete_view": {
      const owner = owners.find((o) => o.id === args?.owner);
      const kind = args?.kind as ItemKind;
      if (owner) owner.views[kind] = owner.views[kind].filter((v) => v.name !== args?.name);
      void emit("sections-changed", null);
      return null;
    }
    case "set_hidden": {
      const owner = owners.find((o) => o.id === args?.owner);
      if (owner) owner.hidden = Boolean(args?.hidden);
      void emit("sections-changed", null);
      return null;
    }
    case "set_poll_interval": {
      status.pollIntervalMinutes = Number(args?.minutes);
      void emit("status-changed", null);
      return null;
    }
    default:
      throw new Error(`mockTauri: unknown command ${cmd}`);
  }
}

/** Install the stand-in for the Rust side. Call before React renders. */
export function installTauriMock(): void {
  mockWindows("main");
  mockIPC((cmd, args) => handle(cmd, args as Args), { shouldMockEvents: true });
}
