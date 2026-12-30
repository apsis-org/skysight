import { describe, expect, it } from "vitest";
import type { Comment_Serialize as Comment } from "../bindings";
import { addPostedComment, getPostedComments, settlePostedComments } from "./postedComments";

const comment = (url: string, second: number): Comment => ({
  author: null,
  bodyHtml: `<p>${url}</p>`,
  createdAt: `2026-12-02T00:00:0${second}Z`,
  url,
  reviewState: null,
  threads: [],
});
const urls = (id: string) => getPostedComments(id).map(({ url }) => url);

describe("postedComments", () => {
  it("keeps a comment until the conversation has it", () => {
    addPostedComment("a", comment("new", 2));
    expect(urls("a")).toEqual(["new"]);
    expect(urls("b")).toEqual([]);

    // Read too early.
    settlePostedComments("a", [comment("old", 1)]);
    expect(urls("a")).toEqual(["new"]);
    settlePostedComments("a", []);
    expect(urls("a")).toEqual(["new"]);

    settlePostedComments("a", [comment("old", 1), comment("new", 2)]);
    expect(urls("a")).toEqual([]);
    // Deleted on GitHub later.
    settlePostedComments("a", [comment("old", 1)]);
    expect(urls("a")).toEqual([]);
  });

  it("keeps only the comments that are missing", () => {
    addPostedComment("c", comment("first", 1));
    addPostedComment("c", comment("second", 2));
    expect(urls("c")).toEqual(["first", "second"]);
    settlePostedComments("c", [comment("first", 1)]);
    expect(urls("c")).toEqual(["second"]);
  });

  it("forgets a comment missing from a conversation that has later ones", () => {
    addPostedComment("d", comment("deleted", 1));
    settlePostedComments("d", [comment("later", 2)]);
    expect(urls("d")).toEqual([]);
  });
});
