import { describe, expect, it } from "vitest";
import { errorMessage, loadErrorMessage } from "./errorMessage";

describe("errorMessage", () => {
  it("tells a refused issue from one that may have been created", () => {
    const refused = errorMessage({ kind: "createIssue", message: "No" });
    const unknown = errorMessage({ kind: "maybeCreated", message: "timed out" });
    expect(refused).toBe("Could not create the issue: No");
    expect(unknown).toContain("may have been created");
    expect(unknown).toContain("Check GitHub");
  });

  it("tells a refused comment from one that may have been posted", () => {
    const refused = errorMessage({ kind: "actionRefused", message: "Conversation is locked" });
    const unknown = errorMessage({ kind: "maybeCommented", message: "timed out" });
    expect(refused).toContain("Conversation is locked");
    expect(unknown).toContain("may have been posted");
    expect(unknown).toContain("timed out");
  });
});

describe("errorMessage for a body changed on GitHub", () => {
  it("tells that nothing was saved", () => {
    const message = errorMessage({ kind: "bodyChanged" });
    expect(message).toContain("changed on GitHub");
    expect(message).toContain("not saved");
  });
});

describe("errorMessage for a change that doesn't show", () => {
  it("doesn't call it refused", () => {
    const message = errorMessage({ kind: "unchanged", message: "The PR is still open." });
    expect(message).toContain("may still go through");
    expect(message).toContain("The PR is still open.");
    expect(message).not.toContain("didn't accept");
  });

  it("doesn't mention PRs by itself, since it may be about an issue", () => {
    for (const kind of ["actionRefused", "outcomeUnknown", "unchanged"] as const) {
      expect(errorMessage({ kind, message: "timed out" })).not.toMatch(/\bPR\b/);
    }
  });
});

describe("loadErrorMessage", () => {
  it("asks to try again when offline, instead of promising a refetch", () => {
    const message = loadErrorMessage({ kind: "network", message: "timed out" });
    expect(message).toContain("try again");
    expect(message).toContain("timed out");
    expect(message).not.toContain("refetches");
  });

  it("keeps the usual message for other errors", () => {
    const error = { kind: "missingProjectScope" } as const;
    expect(loadErrorMessage(error)).toBe(errorMessage(error));
  });
});
