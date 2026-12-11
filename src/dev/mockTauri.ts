/**
 * Stand-in for the Rust side, used only in development outside Tauri (a regular browser).
 * Returns mock owners and issues / PRs so the UI can be checked in a browser (design reviews, etc.).
 * `main.tsx` loads it only when `import.meta.env.DEV` and outside Tauri, so it never ships in production builds or the Tauri app.
 */
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import type {
  Item_Serialize as Item,
  ItemKind,
  Label,
  LinkedItem,
  Project,
  RepoInfo,
  SectionData_Serialize as SectionData,
  SectionSummary_Serialize as SectionSummary,
  Selection,
  Status_Serialize as Status,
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
    ...rest,
  };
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

const ISSUES: Record<string, Item[]> = {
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
      tags: ["Mine"],
    }),
    item(`${ORG}/dock-api`, 498, "Rate limit headers are missing on 429 responses", {
      author: person("jonas-weber"),
      labels: [L.backend, L.ready],
      commentCount: 2,
      assignees: [person(VIEWER)],
      updatedAgo: 3 * HOUR,
      createdAgo: 6 * DAY,
      tags: ["Mine"],
    }),
    item(`${ORG}/dock-web`, 1203, "Invoice PDF dates are off by one day (time zone)", {
      author: person("aoi-nakamura"),
      labels: [L.bug, L.inReview],
      commentCount: 5,
      assignees: [person(VIEWER)],
      updatedAgo: 6 * HOUR,
      createdAgo: 4 * DAY,
      linked: [linked(`${ORG}/dock-web`, 1207, "Format invoice dates in the account time zone")],
      tags: ["Mine"],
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
      tags: ["Mine"],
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
      tags: ["Mine"],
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
      tags: ["Mine"],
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
      tags: ["Review requested"],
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
      tags: ["Review requested"],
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
      tags: ["Review requested"],
    }),
  ],
};

const REPOS: Record<string, RepoInfo[]> = {
  [VIEWER]: [
    { name: "dotfiles", isPrivate: false, isArchived: false },
    { name: "field-notes", isPrivate: false, isArchived: false },
    { name: "ledger-cli", isPrivate: true, isArchived: false },
    { name: "old-blog", isPrivate: false, isArchived: true },
  ],
  [ORG]: [
    { name: "dock-api", isPrivate: true, isArchived: false },
    { name: "dock-web", isPrivate: true, isArchived: false },
    { name: "infra", isPrivate: true, isArchived: false },
  ],
  "lantern-oss": [
    { name: "lantern", isPrivate: false, isArchived: false },
    { name: "lantern-docs", isPrivate: false, isArchived: false },
  ],
  "old-team": [{ name: "legacy", isPrivate: true, isArchived: true }],
};

const sections: SectionSummary[] = [
  {
    id: VIEWER,
    title: VIEWER,
    isViewer: true,
    selection: { allRepos: true, repos: [], conditions: ["all"] },
    hidden: false,
    issuesCount: String(ISSUES[VIEWER].length),
    prsCount: String(PRS[VIEWER].length),
    hasError: false,
  },
  {
    id: ORG,
    title: ORG,
    isViewer: false,
    selection: {
      allRepos: true,
      repos: [],
      conditions: ["author", "assignee", "reviewRequested"],
    },
    hidden: false,
    issuesCount: String(ISSUES[ORG].length),
    prsCount: String(PRS[ORG].length),
    hasError: false,
  },
  {
    id: "lantern-oss",
    title: "lantern-oss",
    isViewer: false,
    selection: null,
    hidden: false,
    issuesCount: null,
    prsCount: null,
    hasError: false,
  },
  {
    id: "old-team",
    title: "old-team",
    isViewer: false,
    selection: null,
    hidden: true,
    issuesCount: null,
    prsCount: null,
    hasError: false,
  },
];

const fetchedAt = Date.now() - 2 * 60 * 1000;

function sectionData(id: string, kind: ItemKind): SectionData {
  const items = (kind === "issues" ? ISSUES : PRS)[id] ?? [];
  const prefix = kind === "issues" ? "is:issue" : "is:pr";
  return {
    sectionId: id,
    title: id,
    kind,
    queries: [`${prefix} is:open user:${id}`],
    repoOrder: [],
    items: [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    countLabel: String(items.length),
    error: null,
    fetchedAt,
  };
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
      return sections;
    case "get_section":
      return sectionData(String(args?.id), args?.kind as ItemKind);
    case "get_status":
      // Return a new object each time so the UI re-renders after updates.
      return { ...status };
    case "list_repos":
      return REPOS[String(args?.owner)] ?? [];
    case "refresh":
    case "open_url":
    case "restart_app":
      return null;
    case "save_selection": {
      const section = sections.find((s) => s.id === args?.owner);
      if (section) section.selection = (args?.selection as Selection | null) ?? null;
      void emit("sections-changed", null);
      return null;
    }
    case "set_hidden": {
      const section = sections.find((s) => s.id === args?.owner);
      if (section) section.hidden = Boolean(args?.hidden);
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
