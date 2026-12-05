import { describe, expect, it } from "vitest";
import { checksInfo } from "./checks";

describe("checksInfo", () => {
  it("groups GitHub's five values into passing, failing, and running", () => {
    expect(checksInfo("SUCCESS")?.tone).toBe("passing");
    expect(checksInfo("FAILURE")?.tone).toBe("failing");
    expect(checksInfo("ERROR")?.tone).toBe("failing");
    expect(checksInfo("PENDING")?.tone).toBe("running");
    expect(checksInfo("EXPECTED")?.tone).toBe("running");
  });

  it("orders failing → running → passing", () => {
    const rank = (state: string) => checksInfo(state)?.rank ?? Infinity;
    expect(rank("FAILURE")).toBeLessThan(rank("PENDING"));
    expect(rank("PENDING")).toBeLessThan(rank("SUCCESS"));
  });

  it("shows nothing when there is no CI or the value is unknown", () => {
    expect(checksInfo(null)).toBeNull();
    expect(checksInfo(undefined)).toBeNull();
    expect(checksInfo("SOMETHING_NEW")).toBeNull();
  });
});
