/** A repository listed in the sidebar. */
export type RepoNode = {
  /** `owner/name` */
  fullName: string;
  name: string;
  count: number;
};

/** An owner (user or org) listed in the sidebar, with its repositories. */
export type OwnerNode = {
  owner: string;
  count: number;
  repos: RepoNode[];
};

/** List filter. */
export type RepoFilter =
  | { kind: "all" }
  | { kind: "owner"; owner: string }
  | { kind: "repo"; fullName: string };

function splitRepository(fullName: string): { owner: string; name: string } {
  const slash = fullName.indexOf("/");
  if (slash < 0) return { owner: fullName, name: fullName };
  return { owner: fullName.slice(0, slash), name: fullName.slice(slash + 1) };
}

/** The repository name (`name`) part of `owner/name`. */
export function repoName(fullName: string): string {
  return splitRepository(fullName).name;
}

const byName = (a: string, b: string) => a.localeCompare(b, "en", { sensitivity: "base" });

/**
 * Builds an owner → repository tree from the list.
 * Owners are sorted by name. Repositories follow `repoOrder` (`owner/name`), then the rest by name. Name sorting is case-insensitive.
 */
export function buildRepoTree(
  items: readonly { repository: string }[],
  repoOrder: readonly string[] = [],
): OwnerNode[] {
  const order = new Map(repoOrder.map((fullName, index) => [fullName.toLowerCase(), index]));
  const rank = (repo: RepoNode) =>
    order.get(repo.fullName.toLowerCase()) ?? Number.POSITIVE_INFINITY;
  const byOrder = (a: RepoNode, b: RepoNode) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra < rb ? -1 : 1;
    return byName(a.name, b.name);
  };

  const owners = new Map<string, Map<string, RepoNode>>();
  for (const { repository } of items) {
    const { owner, name } = splitRepository(repository);
    let repos = owners.get(owner);
    if (!repos) {
      repos = new Map();
      owners.set(owner, repos);
    }
    const repo = repos.get(repository);
    if (repo) repo.count += 1;
    else repos.set(repository, { fullName: repository, name, count: 1 });
  }

  return [...owners.entries()]
    .map(([owner, repos]) => {
      const list = [...repos.values()].sort(byOrder);
      return { owner, count: list.reduce((sum, r) => sum + r.count, 0), repos: list };
    })
    .sort((a, b) => byName(a.owner, b.owner));
}

/** Whether the filter target exists in the current tree (if not, `resolveFilter` picks another one). */
export function filterExists(tree: readonly OwnerNode[], filter: RepoFilter): boolean {
  switch (filter.kind) {
    case "all":
      return true;
    case "owner":
      return tree.some((o) => o.owner === filter.owner);
    case "repo":
      return tree.some((o) => o.repos.some((r) => r.fullName === filter.fullName));
  }
}

/**
 * Reads the saved filter. `null` (nothing selected yet) if missing or malformed,
 * which is different from an explicitly selected "all".
 */
export function parseRepoFilter(json: string | null): RepoFilter | null {
  if (!json) return null;
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { kind, owner, fullName } = value as Record<string, unknown>;
  if (kind === "all") return { kind };
  if (kind === "owner" && typeof owner === "string") return { kind, owner };
  if (kind === "repo" && typeof fullName === "string") return { kind, fullName };
  return null;
}

/**
 * Decides which filter to show. The first one that exists in the tree wins:
 * the saved filter, the substitute already on screen (so a refresh that changes the order doesn't switch repositories),
 * then the top repository. An empty tree (including while loading) gives "all".
 */
export function resolveFilter(
  tree: readonly OwnerNode[],
  saved: RepoFilter | null,
  substitute: RepoFilter | null,
): RepoFilter {
  const top = tree[0]?.repos[0];
  if (!top) return { kind: "all" };
  if (saved && filterExists(tree, saved)) return saved;
  if (substitute && filterExists(tree, substitute)) return substitute;
  return { kind: "repo", fullName: top.fullName };
}

/** Whether a row matches the filter. */
export function matchesFilter(item: { repository: string }, filter: RepoFilter): boolean {
  switch (filter.kind) {
    case "all":
      return true;
    case "owner":
      return splitRepository(item.repository).owner === filter.owner;
    case "repo":
      return item.repository === filter.fullName;
  }
}
