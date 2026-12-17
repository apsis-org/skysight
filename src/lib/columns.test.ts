import { describe, expect, it } from "vitest";
import {
  COLUMNS,
  DEFAULT_ORDER,
  MAX_COLUMN_WIDTH,
  clampWidth,
  columnWidth,
  gridTemplate,
  moveColumn,
  normalizeOrder,
  parseOrder,
  parseHidden,
  parseWidths,
  parseWrapped,
  visibleColumns,
} from "./columns";

const defaultOf = (id: string) => COLUMNS.find((c) => c.id === id)?.defaultWidth;

describe("clampWidth", () => {
  it("clamps between the minimum and maximum and rounds to an integer", () => {
    expect(clampWidth("title", 10)).toBe(120);
    expect(clampWidth("title", 99999)).toBe(MAX_COLUMN_WIDTH);
    expect(clampWidth("title", 300.6)).toBe(301);
  });

  it("gives Created and Updated a default width that fits the header", () => {
    // Fits the header (7 capitals at 11px), the sort arrow, and the side padding.
    expect(defaultOf("created")).toBeGreaterThanOrEqual(80);
    expect(defaultOf("updated")).toBeGreaterThanOrEqual(80);
  });

  it("does not let Created and Updated shrink enough to truncate the date", () => {
    // Fits `26.09.21` (8 digits at 12px) and the side padding.
    expect(clampWidth("created", 40)).toBe(72);
    expect(clampWidth("updated", 60)).toBe(72);
    expect(parseWidths(JSON.stringify({ created: 60 }))).toEqual({ created: 72 });
  });

  it("does not let the number column shrink enough to truncate the number", () => {
    // Fits `#12345` (6 digits at 12px) and the side padding.
    expect(clampWidth("number", 40)).toBe(56);
    expect(parseWidths(JSON.stringify({ number: 40 }))).toEqual({ number: 56 });
  });

  it("lets every column be resized between its minimum and maximum", () => {
    for (const column of COLUMNS) {
      expect(column.minWidth).toBeLessThanOrEqual(column.defaultWidth);
      expect(column.defaultWidth).toBeLessThan(column.maxWidth);
      expect(clampWidth(column.id, column.maxWidth - 1)).toBe(column.maxWidth - 1);
    }
  });

  it("does not let columns other than Title grow past a maximum suited to their content", () => {
    expect(clampWidth("number", 400)).toBe(96);
    expect(clampWidth("updated", 400)).toBe(140);
    expect(parseWidths(JSON.stringify({ number: 400 }))).toEqual({ number: 96 });
    for (const column of COLUMNS) {
      if (column.id !== "title") expect(column.maxWidth).toBeLessThan(MAX_COLUMN_WIDTH);
    }
  });

  it("uses the default width for a non-numeric width", () => {
    expect(clampWidth("title", Number.NaN)).toBe(defaultOf("title"));
  });
});

describe("columnWidth", () => {
  it("uses the default width for unchanged columns and the stored width for changed ones", () => {
    expect(columnWidth({}, "labels")).toBe(defaultOf("labels"));
    expect(columnWidth({ labels: 400 }, "labels")).toBe(400);
  });
});

describe("visibleColumns / gridTemplate", () => {
  const ids = (columns: readonly { id: string }[]) => columns.map((c) => c.id);
  const allIds = COLUMNS.map((c) => c.id);

  it("hides issue-only columns in the PR list", () => {
    expect(ids(visibleColumns(true, new Set(), true))).toEqual(
      allIds.filter((id) => id !== "project"),
    );
  });

  it("hides PR-only columns in the issue list", () => {
    expect(ids(visibleColumns(true, new Set(), false))).toEqual(
      allIds.filter((id) => !["status", "checks", "reviewers", "branch", "changes"].includes(id)),
    );
  });

  it("places the Repository column right before Title by default", () => {
    expect(DEFAULT_ORDER.indexOf("repository")).toBe(DEFAULT_ORDER.indexOf("title") - 1);
    expect(DEFAULT_ORDER.indexOf("repository")).toBe(DEFAULT_ORDER.indexOf("checks") + 1);
    // In the issue list (no Status / Checks), it comes right after "#".
    expect(ids(visibleColumns(true, new Set(), false)).slice(0, 3)).toEqual([
      "number",
      "repository",
      "title",
    ]);
  });

  it("hides the Repository column when the list spans a single repository", () => {
    expect(ids(visibleColumns(true, new Set(), true, DEFAULT_ORDER, true))).toContain("repository");
    expect(ids(visibleColumns(true, new Set(), true, DEFAULT_ORDER, false))).not.toContain(
      "repository",
    );
    expect(ids(visibleColumns(true, new Set(), false, DEFAULT_ORDER, false))).not.toContain(
      "repository",
    );
  });

  it("hides the Status column when no row has a status", () => {
    expect(ids(visibleColumns(false, new Set(), true))).not.toContain("status");
  });

  it("excludes columns the user hid; Title can't be hidden", () => {
    const hidden = new Set(allIds.filter((id) => !["number", "updated"].includes(id)));
    expect(ids(visibleColumns(true, hidden, true))).toEqual(["number", "title", "updated"]);
  });

  it("lists the widths of visible columns in order", () => {
    const hidden = new Set(allIds.filter((id) => !["number", "labels"].includes(id)));
    expect(gridTemplate(visibleColumns(false, hidden, true), { title: 300 })).toBe(
      `${defaultOf("number")}px 300px ${defaultOf("labels")}px`,
    );
  });
});

describe("parseWrapped", () => {
  it("reads saved columns", () => {
    expect(parseWrapped('["labels","title"]')).toEqual(new Set(["title", "labels"]));
  });

  it("drops malformed values, unknown columns, and columns that can't wrap", () => {
    expect(parseWrapped(null)).toEqual(new Set());
    expect(parseWrapped("not json")).toEqual(new Set());
    expect(parseWrapped('{"title":true}')).toEqual(new Set());
    expect(parseWrapped('["title","unknown","updated"]')).toEqual(new Set(["title"]));
  });
});

describe("parseHidden", () => {
  it("reads saved columns", () => {
    expect(parseHidden('["labels","comments"]')).toEqual(new Set(["labels", "comments"]));
  });

  it("drops malformed values, unknown columns, and columns that can't be hidden", () => {
    expect(parseHidden(null)).toEqual(new Set());
    expect(parseHidden("not json")).toEqual(new Set());
    expect(parseHidden('{"labels":true}')).toEqual(new Set());
    expect(parseHidden('["title","unknown","updated"]')).toEqual(new Set(["updated"]));
  });
});

describe("parseWidths", () => {
  it("reads saved widths", () => {
    expect(parseWidths('{"title":300,"labels":200}')).toEqual({ title: 300, labels: 200 });
  });

  it("clamps out-of-range widths", () => {
    expect(parseWidths('{"title":1}')).toEqual({ title: 120 });
  });

  it("drops malformed values, unknown columns, and non-numeric values", () => {
    expect(parseWidths(null)).toEqual({});
    expect(parseWidths("not json")).toEqual({});
    expect(parseWidths("[1,2]")).toEqual({});
    expect(parseWidths('{"unknown":100,"title":"wide","updated":120}')).toEqual({ updated: 120 });
  });
});

describe("moveColumn", () => {
  const order = ["number", "title", "labels", "updated"] as const;

  it("moves a column before the given column", () => {
    expect(moveColumn(order, "updated", "title")).toEqual(["number", "updated", "title", "labels"]);
    expect(moveColumn(order, "number", "updated")).toEqual([
      "title",
      "labels",
      "number",
      "updated",
    ]);
  });

  it("moves to the end when null", () => {
    expect(moveColumn(order, "title", null)).toEqual(["number", "labels", "updated", "title"]);
  });

  it("leaves the order unchanged for a no-op move or an unknown column", () => {
    expect(moveColumn(order, "title", "title")).toEqual([...order]);
    expect(moveColumn(order, "title", "labels")).toEqual([...order]);
    expect(moveColumn(order, "status", "title")).toEqual([...order]);
  });
});

describe("normalizeOrder / parseOrder", () => {
  it("reads the saved order", () => {
    const reversed = [...DEFAULT_ORDER].reverse();
    expect(parseOrder(JSON.stringify(reversed))).toEqual(reversed);
  });

  it("falls back to the default order when malformed", () => {
    expect(parseOrder(null)).toEqual(DEFAULT_ORDER);
    expect(parseOrder("not json")).toEqual(DEFAULT_ORDER);
    expect(parseOrder('{"a":1}')).toEqual(DEFAULT_ORDER);
  });

  it("drops unknown columns and duplicates", () => {
    const order = normalizeOrder(["updated", "unknown", "updated", 3]);
    expect(order.filter((id) => id === "updated")).toHaveLength(1);
    expect([...order].sort()).toEqual([...DEFAULT_ORDER].sort());
  });

  it("inserts missing columns after the column that precedes them in the default order", () => {
    // Status comes right after "#" by default. Even if missing from the saved order, it goes after "#".
    const saved = DEFAULT_ORDER.filter((id) => id !== "status").reverse();
    const order = normalizeOrder(saved);
    expect(order.indexOf("status")).toBe(order.indexOf("number") + 1);
    // If the first column (which has no predecessor) is missing, it goes first.
    expect(normalizeOrder(DEFAULT_ORDER.filter((id) => id !== "number"))[0]).toBe("number");
  });

  it("inserts the Repository column after Checks in a saved order without it", () => {
    const saved = DEFAULT_ORDER.filter((id) => id !== "repository").reverse();
    const order = normalizeOrder(saved);
    expect(order.indexOf("repository")).toBe(order.indexOf("checks") + 1);
  });
});

describe("visibleColumns and order", () => {
  it("returns columns in order", () => {
    const order = moveColumn(DEFAULT_ORDER, "updated", "number");
    expect(visibleColumns(true, new Set(), true, order)[0].id).toBe("updated");
  });
});
