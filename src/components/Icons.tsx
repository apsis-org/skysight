import type { ReactNode } from "react";
import type { StateTone } from "../lib/linked";

/** Icons for toolbar buttons. Drawn in the text color (`currentColor`). */
function Icon({
  children,
  className,
  size = 16,
}: {
  children: ReactNode;
  className?: string;
  size?: number;
}) {
  return (
    <svg
      className={`icon${className ? ` ${className}` : ""}`}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

/** Columns (choose which columns to show). */
export function ColumnsIcon() {
  return (
    <Icon>
      <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" />
      <path d="M6 2.75v10.5M10 2.75v10.5" />
    </Icon>
  );
}

/** Filter (funnel). Placed next to column names, so kept small to match the text. */
export function FilterIcon() {
  return (
    <Icon size={13}>
      <path d="M2 3h12L9.25 8.5V13l-2.5-1.25V8.5z" />
    </Icon>
  );
}

/** Sort direction (up arrow for ascending, down for descending). Placed next to column names, so kept small. */
export function SortIcon({ direction }: { direction: "asc" | "desc" }) {
  return (
    <Icon size={11} className="sort-icon">
      {direction === "asc" ? <path d="M8 13V3M4 7l4-4 4 4" /> : <path d="M8 3v10M4 9l4 4 4-4" />}
    </Icon>
  );
}

/** Refresh. Spins while `spinning`. */
export function RefreshIcon({ spinning = false }: { spinning?: boolean }) {
  return (
    <Icon className={spinning ? "spinning" : undefined}>
      <path d="M13.25 8a5.25 5.25 0 1 1-1.54-3.71" />
      <path d="M13.25 2.5v3.25H10" />
    </Icon>
  );
}

/** Add (+). */
export function PlusIcon() {
  return (
    <Icon size={14}>
      <path d="M8 3v10M3 8h10" />
    </Icon>
  );
}

/** View (choose which tabs to show). */
export function EyeIcon() {
  return (
    <Icon>
      <path d="M1.5 8s2.5-4.75 6.5-4.75S14.5 8 14.5 8 12 12.75 8 12.75 1.5 8 1.5 8z" />
      <circle cx="8" cy="8" r="2" />
    </Icon>
  );
}

/** Hollow star. Marks a tab with no repositories selected yet (not yet observed). */
export function StarOutlineIcon() {
  return (
    <Icon size={11} className="star-outline-icon">
      <path d="M8 1.5c.5 3.4 1.2 4.1 4.6 4.6-3.4.5-4.1 1.2-4.6 4.6-.5-3.4-1.2-4.1-4.6-4.6C6.8 5.6 7.5 4.9 8 1.5z" />
    </Icon>
  );
}

/** Comment (speech bubble). Placed next to a number, so kept small. */
export function CommentIcon() {
  return (
    <Icon size={12}>
      <path d="M2.75 3.75a1 1 0 0 1 1-1h8.5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7.5L4.75 13.25V10.75h-1a1 1 0 0 1-1-1z" />
    </Icon>
  );
}

/** Disclosure chevron (▾). Rotated to point right via CSS when collapsed. */
export function ChevronIcon() {
  return (
    <Icon size={12} className="chevron-icon">
      <path d="M4.5 6.25 8 9.75l3.5-3.5" />
    </Icon>
  );
}

/** Pin (keep a repository at the top of the sidebar). Filled while pinned. */
export function PinIcon({ filled }: { filled: boolean }) {
  return (
    <Icon size={12}>
      <path
        d="M5.5 2h5M6.25 2v4.25L4 9.5h8L9.75 6.25V2"
        fill={filled ? "currentColor" : undefined}
      />
      <path d="M8 9.5V14" />
    </Icon>
  );
}

/** Open externally (arrow pointing up-right). */
export function ExternalIcon() {
  return (
    <Icon size={14}>
      <path d="M9.25 2.75h4v4M13.25 2.75 7.5 8.5M11.75 9.5v3a.75.75 0 0 1-.75.75H3.5a.75.75 0 0 1-.75-.75V5a.75.75 0 0 1 .75-.75h3" />
    </Icon>
  );
}

/** Close (×). */
export function CloseIcon() {
  return (
    <Icon size={14}>
      <path d="M4 4l8 8M12 4l-8 8" />
    </Icon>
  );
}

/**
 * Issue / PR state (state pill in the detail panel). Shapes follow GitHub's icons:
 * issues are circles (dot when open, check when closed, slash when closed without being done); PRs are branch lines (dashed for draft, merging for merged, × when closed).
 */
export function StateIcon({ isPullRequest, tone }: { isPullRequest: boolean; tone: StateTone }) {
  if (!isPullRequest) {
    return (
      <Icon size={14}>
        <circle cx="8" cy="8" r="5.75" />
        {tone === "open" ? (
          <circle cx="8" cy="8" r="1.25" fill="currentColor" />
        ) : tone === "not-planned" ? (
          <path d="M5.75 10.25l4.5-4.5" />
        ) : (
          <path d="M5.75 8.25 7.25 9.75l3-3.25" />
        )}
      </Icon>
    );
  }
  if (tone === "merged") {
    return (
      <Icon size={14}>
        <circle cx="4.5" cy="3.5" r="1.5" />
        <circle cx="4.5" cy="12.5" r="1.5" />
        <circle cx="11.5" cy="9" r="1.5" />
        <path d="M4.5 5v6M4.5 5c0 2.5 2 4 5.5 4" />
      </Icon>
    );
  }
  return (
    <Icon size={14}>
      <circle cx="4.5" cy="3.5" r="1.5" />
      <circle cx="4.5" cy="12.5" r="1.5" />
      <path d="M4.5 5v6" />
      {tone === "closed" ? (
        <path d="M10 3l3 3M13 3l-3 3M11.5 9v2" />
      ) : (
        <>
          <circle cx="11.5" cy="12.5" r="1.5" />
          <path
            d={
              tone === "draft" ? "M11.5 5v.5M11.5 8v.5M11.5 10.5v.5" : "M11.5 11V6a2 2 0 0 0-2-2H7"
            }
          />
          {tone !== "draft" && <path d="M8.5 2.5 7 4l1.5 1.5" />}
        </>
      )}
    </Icon>
  );
}
