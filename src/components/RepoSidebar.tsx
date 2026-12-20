import { type PointerEvent, useLayoutEffect, useRef, useState } from "react";
import type { OwnerNode, RepoFilter } from "../lib/repoTree";
import { focusActiveTab } from "../lib/focusTargets";
import { ChevronIcon, PinIcon } from "./Icons";
import {
  DEFAULT_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  clampSidebarWidth,
  fitSidebarWidth,
  parseSidebarWidth,
} from "../lib/sidebar";

/** Where the sidebar width is stored (WebView localStorage). */
const WIDTH_KEY = "skysight.sidebarWidth";
/** Width change per keyboard step (px). */
const KEY_STEP = 16;

function readWidth(): number | null {
  try {
    return parseSidebarWidth(window.localStorage.getItem(WIDTH_KEY));
  } catch {
    return null;
  }
}

function writeWidth(width: number | null) {
  try {
    if (width === null) window.localStorage.removeItem(WIDTH_KEY);
    else window.localStorage.setItem(WIDTH_KEY, JSON.stringify(width));
  } catch {
    // Even if saving fails, apply it to the current view.
  }
}

/**
 * Measure the sidebar width at which every item's full (untruncated) name and count fit without overlapping,
 * and add the gap between name and count (SIDEBAR_FIT_SPACE) to get the maximum width.
 * Repositories of collapsed owners are still laid out (just hidden), so they are measured too.
 */
function measureFitWidth(nav: HTMLElement): number {
  const navLeft = nav.getBoundingClientRect().left;
  // Right border, plus the vertical scrollbar width if shown.
  const chrome = nav.offsetWidth - nav.clientWidth;
  const range = document.createRange();
  let widest = 0;
  for (const item of nav.querySelectorAll<HTMLElement>(".side-item")) {
    const name = item.querySelector<HTMLElement>(".side-name");
    if (!name) continue;
    range.selectNodeContents(name);
    const text = range.getBoundingClientRect().width;
    const itemRect = item.getBoundingClientRect();
    // Width of everything except the name (side padding, count, gap).
    const rest = itemRect.width - name.getBoundingClientRect().width;
    widest = Math.max(widest, itemRect.left - navLeft + rest + text);
  }
  return fitSidebarWidth(widest + chrome);
}

function sameFilter(a: RepoFilter, b: RepoFilter): boolean {
  if (a.kind === "owner" && b.kind === "owner") return a.owner === b.owner;
  if (a.kind === "repo" && b.kind === "repo") return a.fullName === b.fullName;
  return a.kind === "all" && b.kind === "all";
}

/**
 * Left sidebar. Shows an owner (user / org) → repository tree with counts; selecting one filters the list.
 * With only one owner, "All" and that owner would be identical, so "All" is omitted and
 * the unfiltered state is shown as that owner being selected.
 * Resizable with the handle on the right edge, up to the width at which all names and counts fit without overlapping.
 * With the keyboard, ↑↓ move between items and filter immediately (skipping repositories of collapsed owners),
 * ↑ at the top moves to the tab strip, and → moves to the list.
 * Repositories can be pinned to the top with the button left of the name, or with Shift+P on the focused one.
 */
export function RepoSidebar({
  tree,
  total,
  filter,
  onSelect,
  onTogglePin,
  onFocusList,
}: {
  tree: readonly OwnerNode[];
  total: number;
  filter: RepoFilter;
  onSelect: (filter: RepoFilter) => void;
  /** Pin or unpin a repository (`owner/name`). */
  onTogglePin: (fullName: string) => void;
  /** Move focus to the selected row in the list (→ key). */
  onFocusList: () => void;
}) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  /** Width chosen by the user. `null` means the default width. */
  const [savedWidth, setSavedWidth] = useState<number | null>(readWidth);
  /** Maximum width (measured). `null` until measured. */
  const [fitWidth, setFitWidth] = useState<number | null>(null);
  const navRef = useRef<HTMLElement>(null);
  /** The item just pinned or unpinned with the keyboard, to be scrolled into view at its new position. */
  const movedItem = useRef<HTMLElement | null>(null);
  const drag = useRef<{ startX: number; startWidth: number } | null>(null);

  // Re-measure when names or counts change. Measured before paint, so a width over the limit never flashes.
  useLayoutEffect(() => {
    if (navRef.current) setFitWidth(measureFitWidth(navRef.current));
  }, [tree, total]);

  // Pinning moves the item, possibly out of view, so follow it (React keeps the focus on it).
  useLayoutEffect(() => {
    movedItem.current?.scrollIntoView({ block: "nearest" });
    movedItem.current = null;
  }, [tree]);

  const width = clampSidebarWidth(savedWidth ?? DEFAULT_SIDEBAR_WIDTH, fitWidth);

  /** Change the width. Pass `persist` false mid-drag and save only on release. */
  const resize = (next: number, persist: boolean) => {
    const clamped = clampSidebarWidth(next, fitWidth);
    setSavedWidth(clamped);
    if (persist) writeWidth(clamped);
  };

  const reset = () => {
    setSavedWidth(null);
    writeWidth(null);
  };

  const finishDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const { startX, startWidth } = drag.current;
    drag.current = null;
    event.currentTarget.releasePointerCapture(event.pointerId);
    resize(startWidth + event.clientX - startX, true);
  };

  const toggle = (owner: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(owner)) next.delete(owner);
      else next.add(owner);
      return next;
    });
  };

  const singleOwner = tree.length === 1;

  const item = (target: RepoFilter, label: string, count: number, className: string) => {
    const selected =
      sameFilter(filter, target) ||
      (singleOwner && target.kind === "owner" && filter.kind === "all");
    return (
      <button
        type="button"
        className={`side-item ${className}${selected ? " selected" : ""}`}
        aria-current={selected ? "true" : undefined}
        data-filter={JSON.stringify(target)}
        onClick={() => onSelect(target)}
        title={label}
      >
        <span className="side-name">{label}</span>
        <span className="side-count">{count}</span>
      </button>
    );
  };

  return (
    <div className="sidebar-frame" style={{ width }}>
      <nav
        className="sidebar"
        aria-label="Repositories"
        ref={navRef}
        onKeyDown={(event) => {
          const current = event.target;
          if (!(current instanceof HTMLElement) || !current.classList.contains("side-item")) return;
          if (event.metaKey || event.ctrlKey || event.altKey) return;
          // With Caps Lock on, Shift+P gives a lowercase "p".
          if (event.shiftKey && event.key.toLowerCase() === "p") {
            event.preventDefault();
            if (event.repeat || !current.dataset.filter) return;
            const target = JSON.parse(current.dataset.filter) as RepoFilter;
            if (target.kind !== "repo") return;
            movedItem.current = current;
            onTogglePin(target.fullName);
            return;
          }
          if (event.shiftKey) return;
          if (event.key === "ArrowRight") {
            event.preventDefault();
            onFocusList();
            return;
          }
          // ← is the key that comes here from a list row, so do nothing inside the sidebar.
          if (event.key === "ArrowLeft") {
            event.preventDefault();
            return;
          }
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          event.preventDefault();
          // Skip repositories of collapsed owners, since they are hidden.
          const items = [
            ...(navRef.current?.querySelectorAll<HTMLElement>(".side-item") ?? []),
          ].filter((element) => !element.closest(".side-repos.collapsed"));
          const index = items.indexOf(current);
          if (event.key === "ArrowUp" && index <= 0) {
            focusActiveTab();
            return;
          }
          const next = items[event.key === "ArrowUp" ? index - 1 : index + 1];
          if (!next?.dataset.filter) return;
          next.focus();
          onSelect(JSON.parse(next.dataset.filter) as RepoFilter);
        }}
      >
        {!singleOwner && item({ kind: "all" }, "All", total, "side-all")}
        {tree.map((owner) => {
          const open = !collapsed.has(owner.owner);
          return (
            <div key={owner.owner} className="side-group">
              <div className="side-owner">
                <button
                  type="button"
                  className="side-toggle"
                  aria-expanded={open}
                  aria-label={`${open ? "Collapse" : "Expand"} ${owner.owner}`}
                  onClick={() => toggle(owner.owner)}
                >
                  <ChevronIcon />
                </button>
                {item(
                  { kind: "owner", owner: owner.owner },
                  owner.owner,
                  owner.count,
                  "side-owner-name",
                )}
              </div>
              {/* Keep rendering when collapsed and only hide it (to measure the maximum width). */}
              <div className={`side-repos${open ? "" : " collapsed"}`}>
                {owner.repos.map((repo) => (
                  <div key={repo.fullName} className="side-repo-row">
                    {item(
                      { kind: "repo", fullName: repo.fullName },
                      repo.name,
                      repo.count,
                      "side-repo",
                    )}
                    {/* A sibling laid over the item's left padding, since buttons can't be nested. */}
                    <button
                      type="button"
                      className="side-pin"
                      aria-pressed={repo.pinned}
                      aria-label={`Pin ${repo.name}`}
                      title={repo.pinned ? "Unpin (Shift+P)" : "Pin to top (Shift+P)"}
                      onClick={() => onTogglePin(repo.fullName)}
                    >
                      <PinIcon filled={repo.pinned} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </nav>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Sidebar width (drag to resize, double-click to reset)"
        aria-valuenow={width}
        aria-valuemin={MIN_SIDEBAR_WIDTH}
        aria-valuemax={fitWidth ?? undefined}
        tabIndex={0}
        className="sidebar-resizer"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          // Prevent text selection while dragging.
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { startX: event.clientX, startWidth: width };
        }}
        onPointerMove={(event) => {
          if (!drag.current) return;
          const { startX, startWidth } = drag.current;
          resize(startWidth + event.clientX - startX, false);
        }}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        onDoubleClick={reset}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          resize(width + (event.key === "ArrowRight" ? KEY_STEP : -KEY_STEP), true);
        }}
      />
    </div>
  );
}
