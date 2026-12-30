import { describe, expect, it } from "vitest";
import { closeReason } from "./issueActions";

describe("closeReason", () => {
  it("needs the original issue only for a duplicate", () => {
    expect(closeReason("completed", null)).toEqual({ kind: "completed" });
    expect(closeReason("duplicate", null)).toBeNull();
    expect(closeReason("duplicate", { id: "I1" })).toEqual({ kind: "duplicate", of: "I1" });
  });

  it("drops an issue chosen before switching to another reason", () => {
    expect(closeReason("notPlanned", { id: "I1" })).toEqual({ kind: "notPlanned" });
  });
});
