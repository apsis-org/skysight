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

/** Whether the filter target still exists in the current tree (to fall back to "all" if a refresh removed it). */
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
