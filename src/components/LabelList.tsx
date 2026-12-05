import type { CSSProperties } from "react";
import type { Label } from "../bindings";
import { emojify } from "../lib/emoji";
import { labelTone } from "../lib/labelColor";
import { ChipOverflow } from "./ChipOverflow";

/** Label chip. Keeps the hue of the GitHub color, with a muted fill and text at 4.5:1 or better (colors passed via CSS variables). */
export function LabelChip({ label, className }: { label: Label; className?: string }) {
  const tone = labelTone(label.color);
  const style = {
    "--label-fill": tone.fill,
    "--label-ink": tone.ink,
    "--label-line": tone.line,
  } as CSSProperties;
  const name = emojify(label.name);
  return (
    <span className={className ? `label ${className}` : "label"} title={name} style={style}>
      {name}
    </span>
  );
}

/** Row of labels. Those that don't fit are collapsed into "+N" (with `wrap`, they wrap and all are shown). */
export function LabelList({ labels, wrap = false }: { labels: readonly Label[]; wrap?: boolean }) {
  return (
    <ChipOverflow
      wrap={wrap}
      chips={labels.map((label) => ({
        key: label.name,
        name: emojify(label.name),
        node: <LabelChip label={label} />,
      }))}
    />
  );
}
