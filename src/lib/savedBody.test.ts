import { describe, expect, it } from "vitest";
import type { ItemBody_Serialize as ItemBody } from "../bindings";
import { rememberSavedBody, settleSavedBody, withSavedBody } from "./savedBody";

const body = (text: string, second: number): ItemBody => ({
  body: text,
  bodyHtml: `<p>${text}</p>`,
  updatedAt: `2026-12-02T00:00:0${second}Z`,
});

describe("savedBody", () => {
  it("shows the saved body in place of an older one", () => {
    rememberSavedBody("a", body("new", 2));
    const read = { ...body("old", 1), commentCount: 3 };
    // Also as the time to compare with when it is edited again.
    expect(withSavedBody("a", read)).toEqual({ ...body("new", 2), commentCount: 3 });
    expect(withSavedBody("b", read)).toBe(read);
  });

  it("doesn't go back to the old body when it is read too early", () => {
    rememberSavedBody("c", body("new", 2));
    settleSavedBody("c", body("old", 1));
    expect(withSavedBody("c", body("old", 1)).body).toBe("new");
  });

  it("shows what is on GitHub once that is no older", () => {
    rememberSavedBody("d", body("new", 2));
    // Changed by someone else right after.
    expect(withSavedBody("d", body("theirs", 3)).body).toBe("theirs");
    settleSavedBody("d", body("new", 2));
    expect(withSavedBody("d", body("old", 1)).body).toBe("old");
  });
});
