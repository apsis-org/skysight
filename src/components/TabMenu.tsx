import { useEffect, useRef, useState } from "react";
import type { SectionSummary_Serialize as SectionSummary } from "../bindings";
import { isConfigured } from "../lib/views";
import { EyeIcon } from "./Icons";

/**
 * Menu at the right end of the tab strip for choosing which tabs (accounts / orgs) to show.
 * Closes on outside click or Esc. Hidden tabs are not fetched either.
 */
export function TabMenu({
  sections,
  onToggle,
}: {
  /** All tabs (including hidden ones), in tab order. */
  sections: readonly SectionSummary[];
  onToggle: (owner: string, hidden: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const hiddenCount = sections.filter((section) => section.hidden).length;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !ref.current?.contains(event.target)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Mark as handled so it doesn't also trigger the list's Esc (clear filters).
      event.preventDefault();
      setOpen(false);
      // Return focus that was inside the closed menu to the button that opened it.
      buttonRef.current?.focus();
    };
    // Listen in the capture phase (header buttons and resize handles stop propagation, so listening
    // after it finished meant clicking another filter button didn't close this one).
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const label = hiddenCount > 0 ? `Show or hide tabs (${hiddenCount} hidden)` : "Show or hide tabs";

  return (
    <div className="tab-menu" ref={ref}>
      <button
        ref={buttonRef}
        type="button"
        className="toolbar-button icon-button"
        aria-expanded={open}
        aria-haspopup="true"
        aria-label={label}
        title={label}
        onClick={() => setOpen((prev) => !prev)}
      >
        <EyeIcon />
        {hiddenCount > 0 && <span className="tab-menu-count">{hiddenCount} hidden</span>}
      </button>
      {open && (
        <div className="menu" role="group" aria-label="Tabs to show">
          <p className="menu-note">Hidden tabs are not fetched.</p>
          {sections.map((section) => (
            <label key={section.id} className="menu-item">
              <input
                type="checkbox"
                checked={!section.hidden}
                onChange={() => onToggle(section.id, !section.hidden)}
              />
              {section.title}
              {!isConfigured(section) && <span className="menu-hint">Not set up</span>}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
