import type {
  IssueAction,
  IssueStatus_Serialize as IssueStatus,
  Item_Serialize as Item,
  MergeMethod,
  PrAction,
  PrStatus_Serialize as PrStatus,
} from "../bindings";
import { checksInfo } from "./checks";

/** What can be done with an issue or a PR. */
export type ActionKind = PrAction["kind"] | IssueAction["kind"];

/** Names of the merge methods, as on GitHub. */
export const MERGE_METHOD_LABEL: Record<MergeMethod, string> = {
  MERGE: "Create a merge commit",
  SQUASH: "Squash and merge",
  REBASE: "Rebase and merge",
};

/** The row with what was read from GitHub for the panel, unless the list has been refetched since and is newer. */
export function withStatus(item: Item, status: PrStatus | IssueStatus | null): Item {
  if (!status || status.updatedAt < item.updatedAt) return item;
  if (!("isDraft" in status)) {
    return { ...item, state: status.state, updatedAt: status.updatedAt };
  }
  const { state, isDraft, reviewDecision, checks, updatedAt } = status;
  return { ...item, state, isDraft, reviewDecision, checks, updatedAt };
}

/** The state once an action is done. `null` if it doesn't change the state. */
const WANTED_STATE: Record<ActionKind, string | null> = {
  comment: null,
  merge: "MERGED",
  close: "CLOSED",
  reopen: "OPEN",
};

/** Whether the issue / PR is in the state the action was meant to bring, even if the action was reported as failed. */
export function isInWantedState(action: ActionKind, status: PrStatus | IssueStatus): boolean {
  return WANTED_STATE[action] === status.state;
}

/** Whether an open PR's mergeability has to be read again because GitHub hasn't worked it out. */
export function isMergeabilityPending(status: PrStatus): boolean {
  return status.state === "OPEN" && status.mergeability === "unknown";
}

function checksSentence(checks: string | null): string | null {
  switch (checksInfo(checks)?.tone) {
    case "failing":
      return "Checks are failing.";
    case "running":
      return "Checks are still running.";
    default:
      return null;
  }
}

/** Why the PR can't be merged. `null` if it can. `checking` is whether its mergeability is about to be read again. */
export function mergeBlocker(status: PrStatus, checking: boolean): string | null {
  switch (status.mergeability) {
    case "ready":
      return null;
    case "unknown":
      return checking
        ? "Checking whether this PR can be merged…"
        : "GitHub couldn't tell whether this PR can be merged.";
    case "queue":
      return "This PR is merged through a merge queue. Use GitHub to add it to the queue.";
    case "draft":
      return "Drafts can't be merged. Mark it as ready for review on GitHub first.";
    case "conflicting":
      return "This PR has conflicts with the base branch. Resolve them to merge it.";
    case "behind":
      return "This PR is out of date with the base branch. Update it to merge it.";
    case "blocked":
      if (status.reviewDecision === "CHANGES_REQUESTED")
        return "Merging is blocked because changes were requested.";
      if (status.reviewDecision === "REVIEW_REQUIRED")
        return "Merging is blocked until the required reviews are given.";
      return [
        "Merging is blocked by the repository's rules.",
        checksSentence(status.checks) ?? "See GitHub for details.",
      ].join(" ");
  }
}

/** Something to know before merging a PR that GitHub lets you merge. */
export function mergeWarning(status: PrStatus): string | null {
  const checks = checksSentence(status.checks);
  return checks && `${checks} GitHub still allows merging this PR.`;
}

/** The merge method selected at first. */
export function initialMergeMethod({
  mergeMethods,
  defaultMergeMethod,
}: Pick<PrStatus, "mergeMethods" | "defaultMergeMethod">): MergeMethod {
  return mergeMethods.includes(defaultMergeMethod)
    ? defaultMergeMethod
    : (mergeMethods[0] ?? defaultMergeMethod);
}

/** Posts a comment. The same for issues and PRs. */
export type CommentAction = Extract<PrAction, { kind: "comment" }>;

/** The comment to send. `null` if there is nothing but white space. */
export function commentAction(draft: string): CommentAction | null {
  return draft.trim() === "" ? null : { kind: "comment", body: draft };
}
