import { describe, expect, it } from "vitest";
import { errorMessage } from "./errorMessage";

describe("errorMessage", () => {
  it("tells a refused issue from one that may have been created", () => {
    const refused = errorMessage({ kind: "createIssue", message: "No" });
    const unknown = errorMessage({ kind: "maybeCreated", message: "timed out" });
    expect(refused).toBe("Could not create the issue: No");
    expect(unknown).toContain("may have been created");
    expect(unknown).toContain("Check GitHub");
  });
});
