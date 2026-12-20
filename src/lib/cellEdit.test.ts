import { describe, expect, it } from "vitest";
import type {
  EditChoice_Serialize as EditChoice,
  EditValue_Serialize as EditValue,
} from "../bindings";
import {
  EMPTY_DELTA,
  applyDelta,
  diffChoices,
  editableField,
  indexAfterRemoval,
  isEmptyDelta,
  previewEdit,
  searchChoices,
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
