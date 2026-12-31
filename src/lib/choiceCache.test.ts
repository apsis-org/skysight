import { describe, expect, it } from "vitest";
import type { EditChoice_Serialize as EditChoice, EditField } from "../bindings";
import { type ChoicesResult, createChoiceCache } from "./choiceCache";

const choice = (name: string, selected = false, locked: string | null = null): EditChoice => ({
  value: { id: `id-${name}`, name, color: null, avatarUrl: null, url: null },
  selected,
  locked,
});

const ok = (...data: EditChoice[]): ChoicesResult => ({ status: "ok", data });
const failure: ChoicesResult = { status: "error", error: { kind: "network", message: "offline" } };

const item = (id: string, repository = "owner/repo") => ({ id, repository });

/** Lets everything that is ready to continue do so. */
const settle = () => new Promise((resolve) => setTimeout(resolve));

/** A cache whose reads are answered by hand, in the order they started. */
function setUp() {
  const calls: { id: string; field: EditField; reply: (result: ChoicesResult) => void }[] = [];
  const cache = createChoiceCache(
    (id, field) => new Promise((resolve) => calls.push({ id, field, reply: resolve })),
  );
  const reply = async (index: number, result: ChoicesResult) => {
    calls[index]?.reply(result);
    await settle();
  };
  const names = (target: ReturnType<typeof item>, field: EditField = "labels") =>
    cache.remembered(target, field)?.map((value) => value.name) ?? null;
  return { cache, calls, reply, names };
}

describe("remembered", () => {
  it("shares labels and assignees within a repository only", async () => {
    const { cache, reply, names } = setUp();
    expect(names(item("1"))).toBeNull();
    void cache.read(item("1"), "labels");
    await reply(0, ok(choice("bug", true), choice("docs")));
    expect(names(item("2"))).toEqual(["bug", "docs"]);
    expect(names(item("3", "owner/other"))).toBeNull();
    expect(names(item("2"), "assignees")).toBeNull();
  });

  it("shares projects among the repositories of an owner", async () => {
    const { cache, reply, names } = setUp();
    void cache.read(item("1"), "project");
    await reply(0, ok(choice("Roadmap")));
    expect(names(item("2", "owner/other"), "project")).toEqual(["Roadmap"]);
    expect(names(item("3", "someone/repo"), "project")).toBeNull();
  });

  it("leaves out values that can't be changed", async () => {
    const { cache, reply, names } = setUp();
    void cache.read(item("1"), "project");
    await reply(0, ok(choice("Old", true, "Closed"), choice("Roadmap", true)));
    expect(names(item("1"), "project")).toEqual(["Roadmap"]);
  });

  it("is forgotten when a later read fails", async () => {
    const { cache, reply, names } = setUp();
    void cache.read(item("1"), "labels");
    await reply(0, ok(choice("bug")));
    void cache.read(item("2"), "labels");
    await reply(1, failure);
    expect(names(item("1"))).toBeNull();
  });
});

describe("read", () => {
  it("joins the read in progress for the same cell, then reads again", async () => {
    const { cache, calls, reply } = setUp();
    const first = cache.read(item("1"), "labels");
    const second = cache.read(item("1"), "labels");
    void cache.read(item("2"), "labels");
    void cache.read(item("1"), "assignees");
    expect(calls.map(({ id, field }) => [id, field])).toEqual([
      ["1", "labels"],
      ["2", "labels"],
      ["1", "assignees"],
    ]);
    await reply(0, ok(choice("bug")));
    expect(await first).toBe(await second);
    void cache.read(item("1"), "labels");
    expect(calls).toHaveLength(4);
  });

  it("reports an exception as an error", async () => {
    const cache = createChoiceCache(() => Promise.reject(new Error("broken")));
    expect(await cache.read(item("1"), "labels")).toEqual({
      status: "error",
      error: { kind: "unexpected", message: "Error: broken" },
    });
  });
});

describe("prefetch", () => {
  it("loads once per scope while loading and once remembered", async () => {
    const { cache, calls, reply } = setUp();
    cache.prefetch(item("1"), "labels");
    cache.prefetch(item("2"), "labels");
    expect(calls).toHaveLength(1);
    await reply(0, ok(choice("bug")));
    cache.prefetch(item("2"), "labels");
    expect(calls).toHaveLength(1);
    cache.prefetch(item("3", "owner/other"), "labels");
    expect(calls).toHaveLength(2);
  });

  it("doesn't load while an editor of the same scope is loading, and is joined by one", async () => {
    const { cache, calls } = setUp();
    void cache.read(item("1"), "project");
    cache.prefetch(item("2", "owner/other"), "project");
    expect(calls).toHaveLength(1);
    cache.prefetch(item("1"), "labels");
    void cache.read(item("1"), "labels");
    expect(calls).toHaveLength(2);
  });

  it("isn't tried again after failing until an editor could be opened", async () => {
    const { cache, calls, reply } = setUp();
    cache.prefetch(item("1"), "labels");
    await reply(0, failure);
    cache.prefetch(item("1"), "labels");
    expect(calls).toHaveLength(1);

    void cache.read(item("1"), "labels");
    await reply(1, ok(choice("bug")));
    void cache.read(item("1"), "labels");
    await reply(2, failure);
    cache.prefetch(item("1"), "labels");
    expect(calls).toHaveLength(4);
  });
});

describe("hold", () => {
  /** Work finished by hand. */
  const work = () => {
    let finish = () => {};
    const promise = new Promise<void>((resolve) => (finish = resolve));
    return { promise, finish: () => finish() };
  };

  it("makes only reads of the same cell wait", async () => {
    const { cache, calls } = setUp();
    const change = work();
    cache.hold(item("1"), "labels", change.promise);
    void cache.read(item("1"), "labels");
    void cache.read(item("2"), "labels");
    await settle();
    expect(calls.map(({ id }) => id)).toEqual(["2"]);
    change.finish();
    await settle();
    expect(calls.map(({ id }) => id)).toEqual(["2", "1"]);
  });

  it("doesn't join a read started before the work finished", async () => {
    const { cache, calls, reply } = setUp();
    const undo = work();
    void cache.read(item("1"), "labels");
    cache.hold(item("1"), "labels", undo.promise);
    const later = cache.read(item("1"), "labels");
    undo.finish();
    await settle();
    expect(calls).toHaveLength(2);
    await reply(0, ok(choice("stale")));
    await reply(1, ok(choice("fresh")));
    expect(await later).toEqual(ok(choice("fresh")));
  });

  it("doesn't deadlock when the next change waits for a read that waits for the previous one", async () => {
    const { cache, calls, reply } = setUp();
    const first = work();
    cache.hold(item("1"), "labels", first.promise);
    const second = cache.read(item("1"), "labels");
    cache.hold(item("1"), "labels", second);
    const third = cache.read(item("1"), "labels");
    first.finish();
    await settle();
    expect(calls).toHaveLength(1);
    await reply(0, ok(choice("a")));
    expect(calls).toHaveLength(2);
    await reply(1, ok(choice("b")));
    expect(await third).toEqual(ok(choice("b")));
  });

  it("goes on when the work fails", async () => {
    const { cache, calls } = setUp();
    cache.hold(item("1"), "labels", Promise.reject(new Error("broken")));
    void cache.read(item("1"), "labels");
    await settle();
    expect(calls).toHaveLength(1);
  });
});
