import { type PointerEvent, useEffect, useRef, useState } from "react";
import type { SectionSummary_Serialize as SectionSummary } from "../bindings";
import { focusSidebar } from "../lib/focusTargets";
import { isConfigured } from "../lib/views";
import { StarOutlineIcon } from "./Icons";

/** Start a reorder drag after moving this far (to distinguish from a click). */
const DRAG_THRESHOLD = 4;
/** Auto-scroll horizontally while dragging within this distance of the tab strip's edge. */
const AUTO_SCROLL_EDGE = 40;
const AUTO_SCROLL_STEP = 16;

/** Reorder drag state. `beforeId` is the drop position (before that tab; `null` means the end). */
type Reordering = { id: string; beforeId: string | null };

/**
 * Account / org tabs at the top. Counts are for the view last viewed in each tab, of the kind being shown (issues / PRs).
 * Tabs with no views yet are dimmed and show a hollow star instead of a count.
 * Only the selected tab is a Tab stop (roving tabindex). ←→ / Home / End move between tabs and switch immediately.
 * ↓ moves to the selected item in the sidebar.
 * Tabs can be reordered by dragging (built on pointer events like column reordering, since HTML5 drag and drop
 * can interfere with Tauri's file drop handling).
 */
export function SectionTabs({
  sections,
  activeId,
  countOf,
  onSelect,
  onReorder,
}: {
  sections: readonly SectionSummary[];
  activeId: string | null;
  countOf: (section: SectionSummary) => string | null;
  onSelect: (index: number) => void;
  onReorder: (id: string, beforeId: string | null) => void;
}) {
  const navRef = useRef<HTMLElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);
  const pending = useRef<{ id: string; startX: number; active: boolean } | null>(null);
  /** Ignore the click (tab switch) right after a drag reorder. */
  const suppressClick = useRef(false);
  /** Switched with ←→, so move focus to the newly selected tab. */
  const focusActive = useRef(false);
  const [reordering, setReordering] = useState<Reordering | null>(null);

  const activeIndex = sections.findIndex((section) => section.id === activeId);

  // Keep the selected tab in view, also when switched by keyboard or moved by tabs added before it.
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (focusActive.current) {
      focusActive.current = false;
      activeRef.current?.focus({ preventScroll: true });
    }
  }, [activeId, activeIndex]);

  /** The tab that is a Tab stop. The first tab if none is selected. */
  const tabbableIndex = activeIndex >= 0 ? activeIndex : 0;

  /** Determine the drop position from the pointer. Left of a tab's center means before that tab. */
  const dropTarget = (clientX: number): string | null => {
    const tabs = navRef.current?.querySelectorAll<HTMLElement>("[data-tab]") ?? [];
    for (const tab of tabs) {
      const rect = tab.getBoundingClientRect();
      if (clientX < rect.left + rect.width / 2) return tab.dataset.tab ?? null;
    }
    return null;
  };

  /** When dragged to the edge of the tab strip, scroll horizontally so hidden tabs can be reached. */
  const autoScroll = (clientX: number) => {
    const nav = navRef.current;
    if (!nav) return;
    const rect = nav.getBoundingClientRect();
    if (clientX < rect.left + AUTO_SCROLL_EDGE) nav.scrollLeft -= AUTO_SCROLL_STEP;
    else if (clientX > rect.right - AUTO_SCROLL_EDGE) nav.scrollLeft += AUTO_SCROLL_STEP;
  };

  const endDrag = (event: PointerEvent<HTMLButtonElement>, drop: boolean) => {
    const drag = pending.current;
    pending.current = null;
    setReordering(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!drag?.active) return;
    suppressClick.current = true;
    if (drop) onReorder(drag.id, dropTarget(event.clientX));
  };

  const lastId = sections[sections.length - 1]?.id;

  return (
    <nav
      ref={navRef}
      className={`tabs${reordering ? " reordering" : ""}`}
      role="tablist"
      aria-label="Accounts and organizations"
      onKeyDown={(event) => {
        if (sections.length === 0) return;
        const last = sections.length - 1;
        let next: number;
        switch (event.key) {
          case "ArrowLeft":
            next = tabbableIndex > 0 ? tabbableIndex - 1 : last;
            break;
          case "ArrowRight":
            next = tabbableIndex < last ? tabbableIndex + 1 : 0;
            break;
          case "Home":
            next = 0;
            break;
          case "End":
            next = last;
            break;
          case "ArrowDown":
            // Go back to the selected item in the sidebar (↑ at the top of the sidebar comes here).
            event.preventDefault();
            focusSidebar();
            return;
          default:
            return;
        }
        event.preventDefault();
        if (next === activeIndex) return;
        focusActive.current = true;
        onSelect(next);
      }}
    >
      {sections.map((section, index) => {
        const selected = section.id === activeId;
        const configured = isConfigured(section);
        const count = countOf(section);
        const hasError = [...section.issues, ...section.prs].some((view) => view.hasError);
        const hint = configured ? section.title : `${section.title} (no repositories selected)`;
        const dropBefore = reordering !== null && reordering.beforeId === section.id;
        const dropAfter =
          reordering !== null && reordering.beforeId === null && section.id === lastId;
        return (
          <button
            key={section.id}
            ref={selected ? activeRef : undefined}
            type="button"
            role="tab"
            data-tab={section.id}
            aria-selected={selected}
            tabIndex={index === tabbableIndex ? 0 : -1}
            className={[
              "tab",
              selected ? "selected" : "",
              configured ? "" : "unconfigured",
              reordering?.id === section.id ? "dragging" : "",
              dropBefore ? "drop-before" : "",
              dropAfter ? "drop-after" : "",
            ]
              .filter(Boolean)
              .join(" ")}
            onClick={() => {
              if (suppressClick.current) {
                suppressClick.current = false;
                return;
              }
              onSelect(index);
            }}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              suppressClick.current = false;
              event.currentTarget.setPointerCapture(event.pointerId);
              pending.current = { id: section.id, startX: event.clientX, active: false };
            }}
            onPointerMove={(event) => {
              const drag = pending.current;
              if (!drag) return;
              if (!drag.active && Math.abs(event.clientX - drag.startX) < DRAG_THRESHOLD) return;
              drag.active = true;
              autoScroll(event.clientX);
              setReordering({ id: drag.id, beforeId: dropTarget(event.clientX) });
            }}
            onPointerUp={(event) => endDrag(event, true)}
            onPointerCancel={(event) => endDrag(event, false)}
            title={`${index < 9 ? `${hint} — press ${index + 1}` : hint}. Drag to reorder`}
          >
            <span className="tab-title">{section.title}</span>
            {count !== null && <span className="tab-count">{count}</span>}
            {/* Add a short text explaining the hollow star (a star not yet observed). */}
            {!configured && (
              <span className="tab-unset">
                <StarOutlineIcon />
                <span className="tab-unset-text">Not set up</span>
              </span>
            )}
            {hasError && (
              <span className="tab-error" role="img" aria-label="Has errors">
                !
              </span>
            )}
          </button>
        );
      })}
    </nav>
  );
}
