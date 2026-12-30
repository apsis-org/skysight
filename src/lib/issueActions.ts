import type { CloseReason, IssueCandidate } from "../bindings";

/** Names of the reasons for closing an issue, as on GitHub. */
export const CLOSE_REASON_LABEL: Record<CloseReason["kind"], string> = {
  completed: "Completed",
  notPlanned: "Not planned",
  duplicate: "Duplicate",
};

/** The reason to send. `null` while the issue that this one duplicates still has to be chosen. */
export function closeReason(
  kind: CloseReason["kind"],
  original: Pick<IssueCandidate, "id"> | null,
): CloseReason | null {
  if (kind !== "duplicate") return { kind };
  return original && { kind, of: original.id };
}
