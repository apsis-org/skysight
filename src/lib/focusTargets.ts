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

/** Whether focus is inside the detail panel. */
export function isInDetail(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(".detail") !== null;
}

/** Focuses the selected tab in the tab bar. Returns `true` on success. */
export function focusActiveTab(): boolean {
  const tab = document.querySelector<HTMLElement>('.tabs [role="tab"][aria-selected="true"]');
  tab?.focus();
  return tab !== null;
}
