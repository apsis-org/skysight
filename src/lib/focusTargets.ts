/**
 * Moves keyboard focus to another part of the screen (the tab bar or sidebar).
 * The tab bar, sidebar, and list are separate components that don't hold each other's contents, so this looks them up in the DOM.
 */

/** Focuses the selected sidebar item (or the first item if none). Returns `true` on success. */
export function focusSidebar(): boolean {
  const item =
    document.querySelector<HTMLElement>(".sidebar .side-item.selected") ??
    document.querySelector<HTMLElement>(".sidebar .side-item");
  item?.focus();
  return item !== null;
}

/** Focuses the body of the detail panel (so ↑↓ scroll it). Returns `true` on success. */
export function focusDetail(): boolean {
  const scroll = document.querySelector<HTMLElement>(".detail-scroll");
  scroll?.focus({ preventScroll: true });
  return scroll !== null;
}

/** Focuses the field for editing the body in the detail panel. */
export function focusBodyField(): void {
  document.querySelector<HTMLElement>(".body-form textarea")?.focus({ preventScroll: true });
}

/** Whether focus is inside the detail panel. */
export function isInDetail(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(".detail") !== null;
}

/** Controls of the detail panel that Tab moves between: its buttons and fields, not the links inside the conversation. */
const DETAIL_CONTROLS =
  ".detail :is(button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]))";

/**
 * Focuses the next (or previous) control of the detail panel, wrapping around past the ends.
 * Done here rather than left to the browser: WebKit skips buttons unless macOS's "Keyboard navigation" is on.
 */
export function stepDetailFocus(delta: 1 | -1): void {
  const controls = [...document.querySelectorAll<HTMLElement>(DETAIL_CONTROLS)].filter(
    (control) => !control.closest(".markdown") && control.getClientRects().length > 0,
  );
  const active = document.activeElement;
  // The focus may also be on the panel's body or on a link, from where the nearest control in that direction is next.
  const side = delta > 0 ? Node.DOCUMENT_POSITION_FOLLOWING : Node.DOCUMENT_POSITION_PRECEDING;
  const ahead = controls.filter(
    (control) => active && active.compareDocumentPosition(control) & side,
  );
  const target =
    delta > 0
      ? (ahead[0] ?? controls[0])
      : (ahead[ahead.length - 1] ?? controls[controls.length - 1]);
  target?.focus();
}

/** Focuses the selected tab in the tab bar. Returns `true` on success. */
export function focusActiveTab(): boolean {
  const tab = document.querySelector<HTMLElement>('.tabs [role="tab"][aria-selected="true"]');
  tab?.focus();
  return tab !== null;
}
