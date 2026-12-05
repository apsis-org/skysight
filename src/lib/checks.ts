/**
 * How a PR's CI status (`statusCheckRollup.state` of the latest commit) is shown.
 * GitHub has five values: SUCCESS / FAILURE / ERROR / PENDING / EXPECTED.
 * The list groups them into three (passing, failing, running) and shows the exact value in the title.
 */
export type ChecksTone = "passing" | "failing" | "running";

export type ChecksInfo = {
  tone: ChecksTone;
  /** Badge text. */
  label: string;
  /** Badge title (what the GitHub value means). */
  title: string;
  /** Sort rank (lower comes first). Failing → running → passing, so things that need action come first. */
  rank: number;
};

const CHECKS: Record<string, ChecksInfo> = {
  FAILURE: { tone: "failing", label: "Failing", title: "Checks failed", rank: 0 },
  ERROR: { tone: "failing", label: "Failing", title: "Checks errored", rank: 0 },
  PENDING: { tone: "running", label: "Running", title: "Checks in progress", rank: 1 },
  EXPECTED: { tone: "running", label: "Running", title: "Waiting for checks to report", rank: 1 },
  SUCCESS: { tone: "passing", label: "Passing", title: "All checks passed", rank: 2 },
};

/** How the CI status is shown. `null` (nothing shown) when there is no CI (`null`) or the value is unknown. */
export function checksInfo(state: string | null | undefined): ChecksInfo | null {
  if (!state) return null;
  return CHECKS[state] ?? null;
}
