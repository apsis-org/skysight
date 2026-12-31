import { describe, expect, it } from "vitest";
import type {
  IssueStatus_Serialize as IssueStatus,
  Item_Serialize as Item,
  PrStatus_Serialize as PrStatus,
} from "../bindings";
import {
  commentAction,
  initialMergeMethod,
  isInWantedState,
  isMergeabilityPending,
  mergeBlocker,
  mergeWarning,
  withStatus,
} from "./prActions";

const status = (rest: Partial<PrStatus> = {}): PrStatus => ({
  state: "OPEN",
  isDraft: false,
  updatedAt: "2026-12-02T00:00:00Z",
  headOid: "abc",
  reviewDecision: null,
  checks: "SUCCESS",
  mergeability: "ready",
  mergeMethods: ["MERGE", "SQUASH"],
  defaultMergeMethod: "SQUASH",
  canComment: true,
  canMerge: true,
  canClose: true,
  canReopen: false,
  canEditBody: true,
  ...rest,
});

const issueStatus = (rest: Partial<IssueStatus> = {}): IssueStatus => ({
  state: "CLOSED",
  stateReason: "NOT_PLANNED",
  updatedAt: "2026-12-02T00:00:00Z",
  canComment: true,
  canClose: false,
  canReopen: true,
  canEditBody: true,
  ...rest,
});

describe("withStatus", () => {
  const item = {
    title: "Title",
    state: "OPEN",
    checks: "PENDING",
    updatedAt: "2026-12-01T00:00:00Z",
  } as Item;

  it("prefers what was read for the panel over a list that is behind", () => {
    expect(withStatus(item, status({ state: "MERGED" }))).toMatchObject({
      title: "Title",
      state: "MERGED",
      checks: "SUCCESS",
      updatedAt: "2026-12-02T00:00:00Z",
    });
    // Checks finish without changing the updated time.
    expect(withStatus(item, status({ updatedAt: item.updatedAt })).checks).toBe("SUCCESS");
  });

  it("changes only the state and the time of an issue", () => {
    expect(withStatus(item, issueStatus())).toEqual({
      ...item,
      state: "CLOSED",
      updatedAt: "2026-12-02T00:00:00Z",
    });
  });

  it("keeps the row when nothing was read yet or the list is newer", () => {
    expect(withStatus(item, null)).toBe(item);
    const old = status({ state: "CLOSED", updatedAt: "2026-11-01T00:00:00Z" });
    expect(withStatus(item, old)).toBe(item);
  });
});

describe("isInWantedState", () => {
  it("tells whether a merge, close or reopen went through after all", () => {
    expect(isInWantedState("merge", status({ state: "MERGED" }))).toBe(true);
    expect(isInWantedState("close", status({ state: "CLOSED" }))).toBe(true);
    expect(isInWantedState("reopen", status({ state: "OPEN" }))).toBe(true);
    expect(isInWantedState("merge", status({ state: "OPEN" }))).toBe(false);
    expect(isInWantedState("merge", status({ state: "CLOSED" }))).toBe(false);
  });

  it("tells it for an issue, whatever the reason it was closed for", () => {
    expect(isInWantedState("close", issueStatus({ stateReason: "DUPLICATE" }))).toBe(true);
    expect(isInWantedState("reopen", issueStatus())).toBe(false);
    expect(isInWantedState("reopen", issueStatus({ state: "OPEN" }))).toBe(true);
  });

  it("never tells it for a comment, which doesn't change the state", () => {
    for (const state of ["OPEN", "CLOSED", "MERGED"]) {
      expect(isInWantedState("comment", status({ state }))).toBe(false);
    }
  });
});

describe("mergeBlocker", () => {
  it("lets a PR be merged when GitHub does, whatever its checks", () => {
    for (const checks of ["SUCCESS", "FAILURE", "PENDING", null]) {
      expect(mergeBlocker(status({ checks }), false)).toBeNull();
    }
  });

  it("gives the reason otherwise", () => {
    const reason = (rest: Partial<PrStatus>) => mergeBlocker(status(rest), false);
    expect(reason({ mergeability: "conflicting" })).toContain("conflicts");
    expect(reason({ mergeability: "draft" })).toContain("Drafts");
    expect(reason({ mergeability: "behind" })).toContain("out of date");
    expect(reason({ mergeability: "queue" })).toContain("merge queue");
    const blocked = (rest: Partial<PrStatus>) => reason({ mergeability: "blocked", ...rest });
    expect(blocked({ reviewDecision: "REVIEW_REQUIRED" })).toContain("required reviews");
    expect(blocked({ reviewDecision: "CHANGES_REQUESTED" })).toContain("changes were requested");
    expect(blocked({ checks: "FAILURE" })).toContain("Checks are failing");
    expect(blocked({})).toContain("See GitHub");
  });

  it("tells whether an unknown mergeability is still being checked", () => {
    const unknown = status({ mergeability: "unknown" });
    expect(mergeBlocker(unknown, true)).toContain("Checking");
    expect(mergeBlocker(unknown, false)).toContain("couldn't tell");
    expect(isMergeabilityPending(unknown)).toBe(true);
    expect(isMergeabilityPending({ ...unknown, state: "MERGED" })).toBe(false);
    expect(isMergeabilityPending(status())).toBe(false);
  });
});

describe("mergeWarning", () => {
  it("warns about failing and running checks only", () => {
    expect(mergeWarning(status({ checks: "ERROR" }))).toContain("failing");
    expect(mergeWarning(status({ checks: "PENDING" }))).toContain("running");
    expect(mergeWarning(status())).toBeNull();
    expect(mergeWarning(status({ checks: null }))).toBeNull();
  });
});

describe("initialMergeMethod", () => {
  it("starts with GitHub's default if the repository allows it", () => {
    expect(initialMergeMethod(status())).toBe("SQUASH");
    expect(initialMergeMethod(status({ mergeMethods: ["REBASE"] }))).toBe("REBASE");
  });
});

describe("commentAction", () => {
  it("sends what was typed as is, but nothing blank", () => {
    expect(commentAction("    code\n")).toEqual({ kind: "comment", body: "    code\n" });
    expect(commentAction(" \n")).toBeNull();
  });
});
