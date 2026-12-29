import { useEffect } from "react";
import { type KeyAction, keyToAction } from "../lib/keyboard";
import { useLatest } from "./useLatest";

/** Fields for entering text (excluding checkboxes, etc.). */
const NON_TEXT_INPUTS = new Set([
  "checkbox",
  "radio",
  "button",
  "submit",
  "reset",
  "range",
  "color",
]);

/**
 * Keys pressed in text fields and selects are handled by that control (text input, moving the caret or value, Tab focus moves),
 * not as app actions.
 */
export function isTyping(target: EventTarget | null): boolean {
  return (
    (target instanceof HTMLInputElement && !NON_TEXT_INPUTS.has(target.type)) ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

/** Menu and column filter popups. Inside them, Tab / ← / Esc are left to the popup. */
const POPOVER = '.menu, [role="dialog"]';

/** Whether the key is left to a text field or a popup (shared with `useFocusWrap`). If not, Tab switches tabs, except in the detail panel. */
export function tabSwitchesSection(target: EventTarget | null): boolean {
  return !isTyping(target) && !(target instanceof Element && target.closest(POPOVER));
}

/** A control in the detail panel, which Enter presses. */
const DETAIL_CONTROL = ".detail :is(button, a, summary)";

/** Window-wide key bindings. Does nothing while `enabled` is `false` (e.g. while a dialog is open). */
export function useKeyboard(onAction: (action: KeyAction) => void, enabled = true) {
  const handler = useLatest(onAction);
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // Don't handle keys twice that a component already handled itself (←→ in the header row, resize handles, tab strip, etc.).
      if (event.defaultPrevented || isTyping(event.target)) return;
      const action = keyToAction(event);
      if (!action) return;
      // In the detail panel body, ↑↓ use the browser's native scrolling instead of moving rows (j / k still move rows).
      if (
        action.kind === "move" &&
        (event.key === "ArrowUp" || event.key === "ArrowDown") &&
        event.target instanceof Element &&
        event.target.closest(".detail-scroll")
      )
        return;
      // On a control in the detail panel, Enter presses it instead of opening the item in GitHub.
      if (
        action.kind === "openDetail" &&
        event.target instanceof Element &&
        event.target.closest(DETAIL_CONTROL)
      )
        return;
      // Inside a popup, Tab (switch tabs), ← (move to the sidebar), and Esc (clear filters) are left to the popup.
      if (
        (action.kind === "stepSection" ||
          action.kind === "focusSidebar" ||
          action.kind === "dismiss") &&
        !tabSwitchesSection(event.target)
      )
        return;
      event.preventDefault();
      handler.current(action);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handler, enabled]);
}
