import type { LinkedItem } from "../bindings";

/** How a linked item's state looks. Matches GitHub's colors (green for open, purple for merged/completed, red for closed PRs). */
export type LinkedTone = "open" | "draft" | "merged" | "closed";

/**
 * Reference to a linked item: `#12` in the same repository, `owner/repo#12` in another.
 * `repository` is the repository of the list row (the item linking from).
 */
export function linkedRef(linked: LinkedItem, repository: string): string {
  return linked.repository === repository
    ? `#${linked.number}`
    : `${linked.repository}#${linked.number}`;
}

/**
 * How a linked item's state looks. `isPullRequest` is whether the linked item is a PR (PRs in the issue list, issues in the PR list).
 * Closed issues count as completed and are purple; PRs closed without merging are red.
 */
export function linkedTone(
  linked: Pick<LinkedItem, "state" | "isDraft">,
  isPullRequest: boolean,
): LinkedTone {
  switch (linked.state) {
    case "OPEN":
      return linked.isDraft ? "draft" : "open";
    case "MERGED":
      return "merged";
    default:
      return isPullRequest ? "closed" : "merged";
  }
}

const STATE_LABEL: Record<string, string> = {
  OPEN: "Open",
  CLOSED: "Closed",
  MERGED: "Merged",
};

/** State name (`Open` / `Draft` / `Closed` / `Merged`). Also used for the state pill in the detail panel. */
export function stateLabel(item: Pick<LinkedItem, "state" | "isDraft">): string {
  if (item.isDraft && item.state === "OPEN") return "Draft";
  return STATE_LABEL[item.state] ?? item.state;
}

/** Hover text. E.g. `#12 Fix login (Merged)`. */
export function linkedTitle(linked: LinkedItem, repository: string): string {
  return `${linkedRef(linked, repository)} ${linked.title} (${stateLabel(linked)})`;
}

/** How the state looks in the detail panel. Issues closed without being done are gray (`not-planned`), as on GitHub. */
export type StateTone = LinkedTone | "not-planned";

/**
 * State of an issue / PR in the detail panel, with the reason for issues closed without being done.
 * `reason` is why the issue was closed (`null` if unknown, and for PRs).
 */
export function detailState(
  item: Pick<LinkedItem, "state" | "isDraft">,
  isPullRequest: boolean,
  reason: string | null,
): { tone: StateTone; label: string } {
  if (!isPullRequest && item.state === "CLOSED") {
    if (reason === "NOT_PLANNED") return { tone: "not-planned", label: "Closed as not planned" };
    if (reason === "DUPLICATE") return { tone: "not-planned", label: "Closed as duplicate" };
  }
  return { tone: linkedTone(item, isPullRequest), label: stateLabel(item) };
}
