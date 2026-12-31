import { describe, expect, it } from "vitest";
import type {
  EditChoice_Serialize as EditChoice,
  EditValue_Serialize as EditValue,
} from "../bindings";
import {
  EMPTY_DELTA,
  UNTOUCHED,
  applyDelta,
  applyPending,
  checkedIds,
  choicesFromRow,
  diffChoices,
  editFailure,
  editableField,
  errorAfterEdit,
  indexAfterRemoval,
  isEmptyDelta,
  nextEditable,
  previewEdit,
  pruneTouched,
  refreshChoices,
  refusedReason,
  remainingDelta,
  searchChoices,
  toggleChoice,
} from "./cellEdit";

const value = (name: string, rest: Partial<EditValue> = {}): EditValue => ({
  id: `id-${name}`,
  name,
  color: null,
  avatarUrl: null,
  url: null,
  ...rest,
});

const choice = (name: string, selected: boolean, locked: string | null = null): EditChoice => ({
  value: value(name),
  selected,
  locked,
});

describe("editableField", () => {
  const item = { canLabel: true, canAssign: false, isPullRequest: false };

  it("follows the permission for labels and assignees", () => {
    expect(editableField(item, "labels")).toBe("labels");
    expect(editableField(item, "assignees")).toBeNull();
  });

  it("always allows projects for issues only", () => {
    expect(editableField(item, "project")).toBe("project");
    expect(editableField({ ...item, isPullRequest: true }, "project")).toBeNull();
  });

  it("leaves other columns alone", () => {
    expect(editableField(item, "title")).toBeNull();
    expect(editableField(item, "milestone")).toBeNull();
  });
});

describe("diffChoices", () => {
  const choices = [choice("a", true), choice("b", false), choice("c", true, "Archived")];

  it("contains only what was added and removed", () => {
    expect(diffChoices(choices, new Set(["id-b", "id-c"]))).toEqual({
      add: [value("b")],
      remove: [value("a")],
    });
  });

  it("is empty when nothing changed, even if toggled back", () => {
    expect(isEmptyDelta(diffChoices(choices, new Set(["id-a", "id-c"])))).toBe(true);
  });

  it("never removes values that can't be changed", () => {
    expect(isEmptyDelta(diffChoices(choices, new Set(["id-a"])))).toBe(true);
  });
});

describe("applyDelta", () => {
  const item = {
    labels: [
      { name: "bug", color: "d73a4a" },
      { name: "ui", color: "c5def5" },
    ],
    assignees: [{ login: "me", avatarUrl: null }],
    projects: [
      { title: "Roadmap", url: "u1" },
      { title: "Roadmap", url: "u2" },
    ],
  };

  it("adds and removes labels, keeping the others", () => {
    const delta = { add: [value("docs"), value("ui")], remove: [value("bug")] };
    expect(applyDelta(item, "labels", delta)).toEqual({
      ...item,
      labels: [
        { name: "ui", color: "c5def5" },
        { name: "docs", color: "ededed" },
      ],
    });
  });

  it("changes assignees", () => {
    const delta = { add: [value("you", { avatarUrl: "x" })], remove: [value("me")] };
    expect(applyDelta(item, "assignees", delta).assignees).toEqual([
      { login: "you", avatarUrl: "x" },
    ]);
  });

  it("tells projects with the same title apart", () => {
    const delta = { add: [], remove: [value("Roadmap", { url: "u1" })] };
    expect(applyDelta(item, "project", delta).projects).toEqual([{ title: "Roadmap", url: "u2" }]);
  });
});

describe("previewEdit", () => {
  const item = {
    id: "1",
    labels: [{ name: "bug", color: "d73a4a" }],
    assignees: [],
    projects: [],
  };
  const delta = { add: [value("docs", { color: "0075ca" })], remove: [value("bug")] };

  it("shows the changes on the row being edited, without modifying it", () => {
    const shown = previewEdit(item, { item: { id: "1" }, field: "labels", delta });
    expect(shown).toEqual({ ...item, labels: [{ name: "docs", color: "0075ca" }] });
    expect(item.labels).toEqual([{ name: "bug", color: "d73a4a" }]);
  });

  it("returns the same object when there is nothing to show, so the row isn't redrawn", () => {
    expect(previewEdit(item, null)).toBe(item);
    expect(previewEdit(item, { item: { id: "2" }, field: "labels", delta })).toBe(item);
    expect(previewEdit(item, { item: { id: "1" }, field: "labels", delta: EMPTY_DELTA })).toBe(
      item,
    );
  });
});

describe("searchChoices", () => {
  it("matches names regardless of case", () => {
    const choices = [choice("Bug", true), choice("docs", false)];
    expect(searchChoices(choices, " bU ")).toEqual([choices[0]]);
    expect(searchChoices(choices, "")).toBe(choices);
  });
});

describe("indexAfterRemoval", () => {
  it("picks the row now in the same place, or the last one", () => {
    expect(indexAfterRemoval(1, 3)).toBe(1);
    expect(indexAfterRemoval(2, 2)).toBe(1);
    expect(indexAfterRemoval(0, 0)).toBe(-1);
  });
});

describe("choicesFromRow", () => {
  const row = {
    labels: [
      { name: "ui", color: "c5def5" },
      { name: "Bug", color: "d73a4a" },
    ],
    assignees: [{ login: "me", avatarUrl: null }],
    projects: [{ title: "Roadmap", url: "u2" }],
  };

  it("selects what the row shows and sorts like the latest choices", () => {
    const remembered = [value("ui"), value("docs"), value("Bug"), value("API")];
    expect(choicesFromRow(row, "labels", remembered)).toEqual([
      choice("Bug", true),
      choice("ui", true),
      choice("API", false),
      choice("docs", false),
    ]);
  });

  it("doesn't let values that aren't remembered be changed yet", () => {
    const [bug, ui] = choicesFromRow(row, "labels", [value("ui")]);
    expect(bug).toMatchObject({ value: { name: "Bug", color: "d73a4a" }, selected: true });
    expect(bug?.locked).not.toBeNull();
    expect(ui).toEqual(choice("ui", true));
  });

  it("tells projects with the same title apart", () => {
    const remembered = [
      value("Roadmap", { id: "p1", url: "u1" }),
      value("Roadmap", { id: "p2", url: "u2" }),
    ];
    const choices = choicesFromRow(row, "project", remembered);
    expect(choices.map((c) => [c.value.id, c.selected])).toEqual([
      ["p2", true],
      ["p1", false],
    ]);
  });
});

describe("refreshChoices", () => {
  it("keeps the order, drops what is gone, and appends what is new", () => {
    const shown = [choice("a", true), choice("b", false), choice("c", false)];
    const latest = [choice("c", true), choice("new", false), choice("a", true, "Archived")];
    expect(refreshChoices(shown, latest, "labels")).toEqual([
      choice("a", true, "Archived"),
      choice("c", true),
      choice("new", false),
    ]);
  });

  it("replaces values known only from the row in place", () => {
    const row = { labels: [{ name: "a", color: "ededed" }], assignees: [], projects: [] };
    const shown = choicesFromRow(row, "labels", [value("b")]);
    const latest = [choice("b", true), choice("a", true)];
    expect(refreshChoices(shown, latest, "labels")).toEqual([choice("a", true), choice("b", true)]);
  });
});

describe("checking choices before the latest ones arrive", () => {
  const shown = [choice("a", true), choice("b", false), choice("c", false)];
  const toggle = (...names: string[]) =>
    names.reduce(
      (touched, name) =>
        toggleChoice(
          touched,
          shown.find((c) => c.value.name === name)!,
        ),
      UNTOUCHED,
    );

  it("treats a choice put back the way it was as untouched", () => {
    expect(toggle("a", "b", "a")).toEqual(new Map([["id-b", true]]));
    expect(toggle("b", "b").size).toBe(0);
  });

  it("keeps what was checked by hand and follows the latest state otherwise", () => {
    const latest = [choice("a", false), choice("b", false), choice("c", true)];
    const touched = pruneTouched(toggle("b"), latest);
    expect(checkedIds(latest, touched)).toEqual(new Set(["id-b", "id-c"]));
    expect(diffChoices(latest, checkedIds(latest, touched))).toEqual({
      add: [value("b")],
      remove: [],
    });
  });

  it("forgets what is already so, can't be changed, or is gone", () => {
    const latest = [choice("a", true, "Archived"), choice("b", true)];
    const touched = pruneTouched(toggle("a", "b", "c"), latest);
    expect(touched.size).toBe(0);
    expect(checkedIds(latest, touched)).toEqual(new Set(["id-a", "id-b"]));
  });
});

describe("remainingDelta", () => {
  it("leaves out what is already so, can't be changed, or is gone", () => {
    const delta = {
      add: [value("has"), value("new"), value("gone"), value("closed")],
      remove: [value("old"), value("absent"), value("archived")],
    };
    const latest = [
      choice("has", true),
      choice("new", false),
      choice("closed", false, "Closed"),
      choice("old", true),
      choice("absent", false),
      choice("archived", true, "Archived"),
    ];
    expect(remainingDelta(delta, latest)).toEqual({ add: [value("new")], remove: [value("old")] });
  });
});

describe("refusedReason", () => {
  it("explains what is locked or gone", () => {
    const delta = {
      add: [value("new"), value("archived"), value("gone")],
      remove: [value("read-only")],
    };
    const latest = [
      choice("new", false),
      choice("archived", true, "Archived"),
      choice("read-only", true, "Read-only"),
    ];
    expect(refusedReason(delta, latest)).toBe(
      "archived can't be added (Archived), gone can't be added (no longer available), read-only can't be removed (Read-only)",
    );
  });

  it("is null for what can be changed or is already so", () => {
    const delta = {
      add: [value("new"), value("has")],
      remove: [value("old"), value("absent"), value("gone")],
    };
    const latest = [
      choice("new", false),
      choice("has", true),
      choice("old", true),
      choice("absent", false),
    ];
    expect(refusedReason(delta, latest)).toBeNull();
  });
});

describe("applyPending", () => {
  const row = (id: string) => ({ id, labels: [], assignees: [], projects: [] });
  const pending = (id: number, itemId: string, delta: Partial<typeof EMPTY_DELTA>) => ({
    id,
    item: { id: itemId },
    field: "labels" as const,
    delta: { ...EMPTY_DELTA, ...delta },
  });

  it("lays changes over their rows in order, leaving other rows as they are", () => {
    const items = [row("1"), row("2")];
    const shown = applyPending(items, [
      pending(1, "1", { add: [value("a"), value("b")] }),
      pending(2, "1", { remove: [value("a")] }),
    ]);
    expect(shown[0]?.labels).toEqual([{ name: "b", color: "ededed" }]);
    expect(shown[1]).toBe(items[1]);
  });

  it("returns the same list when nothing is waiting", () => {
    const items = [row("1")];
    expect(applyPending(items, [])).toBe(items);
  });
});

describe("nextEditable", () => {
  const row = (id: string, canLabel = true) => ({
    id,
    canLabel,
    canAssign: true,
    isPullRequest: false,
  });
  const order = ["1", "2", "3", "4"];

  it("follows the original order, skipping rows that are gone or can't be changed", () => {
    const items = [row("4"), row("3", false), row("1")];
    expect(nextEditable(order, "1", items, "labels")?.id).toBe("4");
    expect(nextEditable(order, "1", items, "assignees")?.id).toBe("3");
  });

  it("goes on from a row that is gone itself", () => {
    expect(nextEditable(order, "2", [row("1"), row("3")], "labels")?.id).toBe("3");
  });

  it("is null when no row is left", () => {
    expect(
      nextEditable(
        order,
        "4",
        order.map((id) => row(id)),
        "labels",
      ),
    ).toBeNull();
    expect(nextEditable(order, "3", [row("4", false)], "labels")).toBeNull();
    expect(nextEditable(order, "unknown", [row("1")], "labels")).toBeNull();
  });
});

describe("editFailure", () => {
  it("says which change wasn't sent", () => {
    const error = { kind: "network", message: "timed out" } as const;
    expect(editFailure(error, "project", "o/r#1")).toEqual({
      kind: "edit",
      message: "Could not change the projects of o/r#1: timed out",
    });
  });

  it("keeps errors that say what to do", () => {
    const error = { kind: "missingProjectScope" } as const;
    expect(editFailure(error, "project", "o/r#1")).toBe(error);
  });
});

describe("errorAfterEdit", () => {
  const failed = { itemId: "1", field: "labels" } as const;
  const error = { kind: "edit", message: "Could not change the labels of o/r#1: No" } as const;

  it("keeps a failed change explained while other cells are changed", () => {
    expect(errorAfterEdit(error, failed, { itemId: "2", field: "labels" })).toBe(error);
    expect(errorAfterEdit(error, failed, { itemId: "1", field: "project" })).toBe(error);
    const missing = { kind: "missingProjectScope" } as const;
    expect(errorAfterEdit(missing, failed, { itemId: "2", field: "project" })).toBe(missing);
  });

  it("clears it when the same cell is changed again", () => {
    expect(errorAfterEdit(error, failed, { itemId: "1", field: "labels" })).toBeNull();
  });

  it("clears other errors", () => {
    const network = { kind: "network", message: "timed out" } as const;
    expect(errorAfterEdit(network, failed, { itemId: "2", field: "labels" })).toBeNull();
    expect(errorAfterEdit(null, null, { itemId: "2", field: "labels" })).toBeNull();
  });
});
