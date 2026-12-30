/** A list item: indentation, bullet or number, spaces, and the checkbox of a task. */
const LIST_ITEM = /^([ \t]*)(?:([-*+])|(\d{1,9})([.)]))([ \t]+)(\[[ xX]\][ \t]+)?/;

/** Replaces the text from `from` to `to` with `text`. */
export interface TextEdit {
  from: number;
  to: number;
  text: string;
}

/**
 * What Enter does in a list item: starts the next item. In an empty one, goes back a level, or ends the list at the top level.
 * `null` if the selection doesn't start in the text of an item, where Enter just breaks the line.
 */
export function continueList(value: string, start: number, end: number): TextEdit | null {
  const lineStart = value.lastIndexOf("\n", start - 1) + 1;
  const nextBreak = value.indexOf("\n", start);
  const line = value.slice(lineStart, nextBreak === -1 ? undefined : nextBreak);
  const match = LIST_ITEM.exec(line);
  if (!match || start - lineStart < match[0].length) return null;

  if (start === end && line.slice(match[0].length).trim() === "") {
    const outdented = shiftList(value, start, end, -1);
    if (outdented) return outdented;
    return { from: lineStart, to: lineStart + line.length, text: "" };
  }
  const [, indent = "", bullet, number, delimiter, space = " ", checkbox] = match;
  const marker = bullet ?? `${Number(number) + 1}${delimiter}`;
  return {
    from: start,
    to: end,
    text: `\n${indent}${marker}${space}${checkbox ? "[ ] " : ""}`,
  };
}

interface Item {
  /** Columns before the bullet or number. */
  indent: number;
  /** Columns before the text, which is where the items below it start. */
  content: number;
  number: number | null;
  delimiter: string | undefined;
  /** The line without its indentation. */
  rest: string;
}

function parseItem(line: string): Item | null {
  const match = LIST_ITEM.exec(line);
  if (!match) return null;
  const [, space = "", bullet, number, delimiter, gap = ""] = match;
  const indent = space.replace(/\t/g, "    ").length;
  const marker = bullet ?? `${number}${delimiter}`;
  return {
    indent,
    content: indent + marker.length + gap.length,
    number: number === undefined ? null : Number(number),
    delimiter,
    rest: line.slice(space.length),
  };
}

/** The closest item above `index` in the same list that `matches`. */
function itemAbove(
  lines: readonly string[],
  index: number,
  matches: (item: Item) => boolean,
): Item | null {
  for (let i = index - 1; i >= 0; i--) {
    const line = lines[i] ?? "";
    const item = parseItem(line);
    if (item && matches(item)) return item;
    // Text that isn't indented is outside the list.
    if (!item && /^\S/.test(line)) return null;
  }
  return null;
}

/** The line one level deeper (`1`) or less deep (`-1`). Unchanged if there is no such level. */
function shiftLine(lines: readonly string[], index: number, delta: 1 | -1): string {
  const line = lines[index] ?? "";
  const item = parseItem(line);
  if (!item) return line;
  const indent =
    delta > 0
      ? (itemAbove(lines, index, (above) => above.indent <= item.indent)?.content ?? 0)
      : (itemAbove(lines, index, (above) => above.indent < item.indent)?.indent ?? 0);
  if (delta > 0 ? indent <= item.indent : indent >= item.indent) return line;

  let { rest } = item;
  if (item.number !== null) {
    // Continue the numbers of the level it moves to.
    const above = itemAbove(lines, index, (other) => other.indent <= indent);
    const follows =
      above?.indent === indent && above.number !== null && above.delimiter === item.delimiter;
    rest = rest.replace(/^\d+/, String(follows ? (above.number ?? 0) + 1 : 1));
  }
  return " ".repeat(indent) + rest;
}

/**
 * What Tab (`1`) and Shift+Tab (`-1`) do in a list: move the selected items a level deeper or back.
 * `null` if the selection doesn't start in an item, or if there is no level to go back to.
 */
export function shiftList(
  value: string,
  start: number,
  end: number,
  delta: 1 | -1,
): (TextEdit & { start: number; end: number }) | null {
  const lines = value.split("\n");
  const first = value.slice(0, start).split("\n").length - 1;
  const last = value.slice(0, end).split("\n").length - 1;
  if (!parseItem(lines[first] ?? "")) return null;

  const from = value.lastIndexOf("\n", start - 1) + 1;
  const old = lines.slice(first, last + 1);
  for (let i = first; i <= last; i++) lines[i] = shiftLine(lines, i, delta);
  const shifted = lines.slice(first, last + 1);
  const text = shifted.join("\n");
  const oldText = old.join("\n");
  if (delta < 0 && text === oldText) return null;

  const lastStart = value.lastIndexOf("\n", end - 1) + 1;
  const newLastStart = from + text.length - (shifted[shifted.length - 1] ?? "").length;
  const grown = (i: number) => (shifted[i]?.length ?? 0) - (old[i]?.length ?? 0);
  return {
    from,
    to: from + oldText.length,
    text,
    start: Math.max(from, start + grown(0)),
    end: Math.max(newLastStart, newLastStart + (end - lastStart) + grown(old.length - 1)),
  };
}
