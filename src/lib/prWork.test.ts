import { describe, expect, it, vi } from "vitest";
import {
  afterFailedSave,
  getPrWork,
  isBodyChanged,
  startBodyEdit,
  subscribePrWork,
  updatePrWork,
} from "./prWork";

const body = (text: string) => ({ body: text, bodyHtml: "", updatedAt: "2026-12-01T00:00:00Z" });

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
      bodyEdit: null,
      sending: null,
      failure: { action: "comment", error },
      bodyFailure: null,
      replacedBody: null,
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

  it("keeps the body being edited after a comment was sent", () => {
    const bodyEdit = { ...startBodyEdit(body("Old")), draft: "New" };
    updatePrWork("f", { bodyEdit });
    updatePrWork("f", { draft: "Hi" });
    updatePrWork("f", { sending: "comment", failure: null });
    updatePrWork("f", { sending: null, draft: "" });
    expect(getPrWork("f").bodyEdit).toEqual(bodyEdit);
  });

  it("keeps a body being emptied, until editing ends", () => {
    updatePrWork("g", { bodyEdit: { ...startBodyEdit(body("Old")), draft: "" } });
    expect(getPrWork("g").bodyEdit?.draft).toBe("");
    updatePrWork("g", { bodyEdit: null });
    expect(getPrWork("g")).toBe(getPrWork("never used"));
  });

  it("keeps why saving the body failed apart from other failures", () => {
    const error = { kind: "bodyChanged" } as const;
    updatePrWork("h", { bodyFailure: error });
    updatePrWork("h", { sending: "close", failure: null });
    updatePrWork("h", { sending: null });
    expect(getPrWork("h")).toMatchObject({ failure: null, bodyFailure: error });
  });

  it("keeps the replaced body after editing ended", () => {
    updatePrWork("i", { bodyEdit: startBodyEdit(body("Old")) });
    // An empty body can be replaced too.
    updatePrWork("i", { bodyEdit: null, replacedBody: "" });
    expect(getPrWork("i").replacedBody).toBe("");
    updatePrWork("i", { replacedBody: null });
    expect(getPrWork("i")).toBe(getPrWork("never used"));
  });
});

describe("afterFailedSave", () => {
  it("keeps each body that may have been saved", () => {
    const first = { ...startBodyEdit(body("Old")), draft: "First" };
    const second = {
      ...afterFailedSave(first, { kind: "outcomeUnknown", message: "timed out" }),
      draft: "Second",
    };
    const failed = afterFailedSave(second, { kind: "unchanged", message: "Still the same" });
    expect(failed).toEqual({ ...second, sent: ["First", "Second"] });
  });

  it("doesn't keep a body that was not saved", () => {
    const edit = { ...startBodyEdit(body("Old")), draft: "New" };
    expect(afterFailedSave(edit, { kind: "bodyChanged" })).toBe(edit);
    expect(afterFailedSave(edit, { kind: "actionRefused", message: "No" })).toBe(edit);
  });
});

describe("isBodyChanged", () => {
  it("ignores line breaks saved by GitHub's editor and white space at the end", () => {
    const edit = startBodyEdit(body("a\r\nb\r\n"));
    expect(edit.draft).toBe("a\nb\n");
    // Compared with what is on GitHub when saving, so it is kept as it is.
    expect(edit.base.body).toBe("a\r\nb\r\n");
    expect(isBodyChanged(edit)).toBe(false);
    expect(isBodyChanged({ ...edit, draft: "a\nb" })).toBe(false);
    expect(isBodyChanged({ ...edit, draft: "a\nc" })).toBe(true);
    expect(isBodyChanged({ ...edit, draft: "" })).toBe(true);
  });
});
