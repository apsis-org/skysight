import { describe, expect, it, vi } from "vitest";
import { getPrWork, subscribePrWork, updatePrWork } from "./prWork";

describe("prWork", () => {
  it("keeps a draft per PR", () => {
    updatePrWork("a", { draft: "Looks good" });
    updatePrWork("b", { draft: "Hm" });
    expect(getPrWork("a").draft).toBe("Looks good");
    expect(getPrWork("b").draft).toBe("Hm");
    expect(getPrWork("c").draft).toBe("");
  });

  it("keeps the draft when sending fails", () => {
    updatePrWork("d", { draft: "Hello" });
    updatePrWork("d", { sending: "comment", failure: null });
    const error = { kind: "maybeCommented", message: "timed out" } as const;
    updatePrWork("d", { sending: null, failure: { action: "comment", error } });
    expect(getPrWork("d")).toEqual({
      draft: "Hello",
      sending: null,
      failure: { action: "comment", error },
    });
  });

  it("tells subscribers, with the same value until something changes", () => {
    const listener = vi.fn();
    const stop = subscribePrWork(listener);
    updatePrWork("e", { draft: "x" });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(getPrWork("e")).toBe(getPrWork("e"));
    stop();
    updatePrWork("e", { draft: "" });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(getPrWork("e")).toBe(getPrWork("never used"));
  });
});
