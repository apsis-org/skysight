import { Fragment, type ReactNode, useLayoutEffect, useRef, useState } from "react";

/** A chip to lay out (label or state badge). */
export type Chip = {
  key: string;
  /** Name shown in the "+N" tooltip when hidden. */
  name: string;
  /** The chip element. Must be a single element (each child of the row counts as one chip). */
  node: ReactNode;
};

/**
 * Row of chips. Chips are never cut off; those that don't fit are hidden whole and summarized like "+2".
 * Chips that don't fit are wrapped onto a second line and hidden, and those below the first line are counted.
 * With `wrap`, nothing is hidden; everything is shown wrapped (the row grows taller).
 */
export function ChipOverflow({ chips, wrap = false }: { chips: readonly Chip[]; wrap?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [measuredHidden, setHidden] = useState(0);
  /** Space (px) from the right of the last visible chip to the row's right edge. "+N" is shifted left by this much. */
  const [measuredSlack, setSlack] = useState(0);
  // Re-measure only when the content changes (arrays are recreated every render, so compare by key).
  const chipKeys = chips.map((c) => c.key).join("\n");

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    // When wrapping nothing is hidden, so skip measuring (previous measurements aren't used in render).
    if (wrap) return;
    const measure = () => {
      const children = [...element.children].filter((c) => c instanceof HTMLElement);
      const firstTop = children[0]?.offsetTop ?? 0;
      const shown = children.filter((child) => child.offsetTop <= firstTop);
      setHidden(children.length - shown.length);
      // The row still reserves width for chips that don't fit, so show "+N" right after the visible chips.
      // Position it with transform (so it doesn't affect the row width and trigger repeated re-measuring).
      const right = Math.max(0, ...shown.map((child) => child.getBoundingClientRect().right));
      setSlack(Math.max(0, Math.floor(element.getBoundingClientRect().right - right)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [chipKeys, wrap]);

  if (chips.length === 0) return null;
  const hidden = wrap ? 0 : measuredHidden;
  const slack = wrap ? 0 : measuredSlack;
  const hiddenNames = chips.slice(chips.length - hidden).map((c) => c.name);

  return (
    <>
      <span ref={ref} className={wrap ? "chips chips-wrap" : "chips"}>
        {chips.map((chip) => (
          <Fragment key={chip.key}>{chip.node}</Fragment>
        ))}
      </span>
      {hidden > 0 && (
        <span
          className="chip-more"
          style={slack > 0 ? { transform: `translateX(-${slack}px)` } : undefined}
          title={`${hidden} more: ${hiddenNames.join(", ")}`}
          aria-label={`${hidden} more: ${hiddenNames.join(", ")}`}
        >
          +{hidden}
        </span>
      )}
    </>
  );
}
