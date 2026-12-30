import { describe, expect, it } from "vitest";
import { continueList, shiftList } from "./markdownList";

/** The text after Enter, with `|` as the caret (two for a selection). `null` if Enter is left to the browser. */
function enter(text: string): string | null {
  const start = text.indexOf("|");
  const last = text.lastIndexOf("|");
  const value = text.replace(/\|/g, "");
  const edit = continueList(value, start, last === start ? start : last - 1);
  return edit && `${value.slice(0, edit.from)}${edit.text}|${value.slice(edit.to)}`;
}

/** The text after Tab (`1`) or Shift+Tab (`-1`), with the selection marked as in `enter`. */
function tab(text: string, delta: 1 | -1 = 1): string | null {
  const start = text.indexOf("|");
  const last = text.lastIndexOf("|");
  const value = text.replace(/\|/g, "");
  const edit = shiftList(value, start, last === start ? start : last - 1, delta);
  if (!edit) return null;
  const after = value.slice(0, edit.from) + edit.text + value.slice(edit.to);
  const selected = edit.start === edit.end ? "|" : `|${after.slice(edit.start, edit.end)}|`;
  return after.slice(0, edit.start) + selected + after.slice(edit.end);
}

describe("continueList", () => {
  it("starts the next item with the same bullet", () => {
    expect(enter("- test|")).toBe("- test\n- |");
    expect(enter("* test|")).toBe("* test\n* |");
    expect(enter("+ test|")).toBe("+ test\n+ |");
  });

  it("counts up numbered items", () => {
    expect(enter("1. test|")).toBe("1. test\n2. |");
    expect(enter("9) test|")).toBe("9) test\n10) |");
  });

  it("starts the next task unchecked", () => {
    expect(enter("- [x] done|")).toBe("- [x] done\n- [ ] |");
    expect(enter("1. [ ] todo|")).toBe("1. [ ] todo\n2. [ ] |");
  });

  it("keeps the indentation", () => {
    expect(enter("- a\n  - b|\n- c")).toBe("- a\n  - b\n  - |\n- c");
  });

  it("splits an item at the caret and replaces a selection", () => {
    expect(enter("- one| two")).toBe("- one\n- | two");
    expect(enter("- one| two\n- th|ree")).toBe("- one\n- |ree");
  });

  it("ends the list at an empty item", () => {
    expect(enter("- a\n- |")).toBe("- a\n|");
    expect(enter("1. a\n2. |\nafter")).toBe("1. a\n|\nafter");
    expect(enter("- [ ] a\n- [ ] |")).toBe("- [ ] a\n|");
  });

  it("goes back a level at an empty nested item", () => {
    expect(enter("- a\n  - b\n  - |")).toBe("- a\n  - b\n- |");
    expect(enter("1. a\n   1. b\n   2. |")).toBe("1. a\n   1. b\n2. |");
  });

  it("leaves other lines, and the caret before the text of an item, alone", () => {
    expect(enter("test|")).toBeNull();
    expect(enter("|")).toBeNull();
    expect(enter("-test|")).toBeNull();
    expect(enter("**bold**|")).toBeNull();
    expect(enter("- a\ntext|")).toBeNull();
    expect(enter("|- test")).toBeNull();
    expect(enter("-| test")).toBeNull();
  });
});

describe("shiftList", () => {
  it("moves an item below the one above it, as far as GitHub needs", () => {
    expect(tab("- a\n- |")).toBe("- a\n  - |");
    expect(tab("- a\n- b|c")).toBe("- a\n  - b|c");
    expect(tab("1. a\n- b|")).toBe("1. a\n   - b|");
    expect(tab("10. a\n- b|")).toBe("10. a\n    - b|");
    expect(tab("- [ ] a\n- [ ] |")).toBe("- [ ] a\n  - [ ] |");
    expect(tab("- a\n  - b\n- c|")).toBe("- a\n  - b\n  - c|");
  });

  it("stays when it is the first item or already a level below", () => {
    expect(tab("- a|")).toBe("- a|");
    expect(tab("text\n- a|")).toBe("text\n- a|");
    expect(tab("- a\n  - b|")).toBe("- a\n  - b|");
  });

  it("numbers items for the level they move to", () => {
    expect(tab("1. a\n2. |")).toBe("1. a\n   1. |");
    expect(tab("1. a\n   1. b\n2. c|")).toBe("1. a\n   1. b\n   2. c|");
    expect(tab("1. a\n   1. b|", -1)).toBe("1. a\n2. b|");
  });

  it("moves all selected items", () => {
    expect(tab("- a\n- |b\n- c|\n- d")).toBe("- a\n  - |b\n  - c|\n- d");
    expect(tab("- a\n  - |b\n  - c|", -1)).toBe("- a\n- |b\n- c|");
  });

  it("goes back a level, also from tabs", () => {
    expect(tab("- a\n  - b\n    - c|", -1)).toBe("- a\n  - b\n  - c|");
    expect(tab("- a\n\t- b|", -1)).toBe("- a\n- b|");
  });

  it("leaves Tab alone outside lists, and Shift+Tab at the top level", () => {
    expect(tab("text|")).toBeNull();
    expect(tab("|")).toBeNull();
    expect(tab("- a\n|")).toBeNull();
    expect(tab("- a|", -1)).toBeNull();
  });
});
