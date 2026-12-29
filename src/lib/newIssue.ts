import type {
  EditField,
  EditValue_Serialize as EditValue,
  NewIssue_Serialize as NewIssue,
  RepoInfo,
} from "../bindings";

/** What is entered for a new issue, apart from the repository. */
export type IssueDraft = {
  title: string;
  body: string;
  chosen: Record<EditField, readonly EditValue[]>;
};

const NOTHING_CHOSEN: IssueDraft["chosen"] = { labels: [], assignees: [], project: [] };

export const EMPTY_DRAFT: IssueDraft = { title: "", body: "", chosen: NOTHING_CHOSEN };

/** The repository of `owner`'s that `fullName` (`owner/name`) refers to, if issues can be created there. */
export function initialRepo(
  repos: readonly RepoInfo[],
  owner: string,
  fullName: string | null,
): RepoInfo | null {
  const wanted = fullName?.toLowerCase();
  return (
    repos.find(
      (repo) => repo.canCreateIssues && `${owner}/${repo.name}`.toLowerCase() === wanted,
    ) ?? null
  );
}

/** Repositories whose name contains the query (case-insensitive). Those starting with it come first. */
export function searchRepos(repos: readonly RepoInfo[], query: string): readonly RepoInfo[] {
  const q = query.trim().toLowerCase();
  if (!q) return repos;
  const matching = repos.filter((repo) => repo.name.toLowerCase().includes(q));
  const starts = (repo: RepoInfo) => repo.name.toLowerCase().startsWith(q);
  return [...matching.filter(starts), ...matching.filter((repo) => !starts(repo))];
}

/** The draft after switching to another repository, which has other labels, people and projects. */
export function forAnotherRepo(draft: IssueDraft): IssueDraft {
  return { ...draft, chosen: NOTHING_CHOSEN };
}

/** Whether closing would lose something. */
export function hasInput({ title, body, chosen }: IssueDraft): boolean {
  return (
    title.trim() !== "" ||
    body.trim() !== "" ||
    Object.values(chosen).some((values) => values.length > 0)
  );
}

/** What to send. `null` if the repository or the title is missing. */
export function buildIssue(repo: RepoInfo | null, draft: IssueDraft): NewIssue | null {
  const title = draft.title.trim();
  if (!repo || !title) return null;
  return {
    repositoryId: repo.id,
    title,
    body: draft.body,
    labels: [...draft.chosen.labels],
    assignees: [...draft.chosen.assignees],
    projects: [...draft.chosen.project],
  };
}
