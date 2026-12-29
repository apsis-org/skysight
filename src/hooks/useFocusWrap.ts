import { useEffect } from "react";
import { isInDetail, stepDetailFocus } from "../lib/focusTargets";
import { tabSwitchesSection } from "./useKeyboard";

/** Elements that are Tab stops. */
const TABBABLE = [
  "button:not([disabled])",
  "a[href]",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

function tabbables(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(TABBABLE)].filter(
    (element) =>
      element.tabIndex >= 0 &&
      element.getClientRects().length > 0 &&
      getComputedStyle(element).visibility !== "hidden",
  );
}

/**
 * Wrap Tab focus within the screen: Tab on the last control goes to the first, Shift+Tab on the first goes to the last.
 * The app window has no outside controls like a browser's address bar, so leaving the document
 * moves focus to the root element (body), an invisible stop with no focus ring. Does nothing while a dialog is open.
 * Also does nothing when there are tabs and Tab switches between them (`tabSwitchesSection` in `useKeyboard`).
 * Focus is wrapped here only when Tab is pressed in a text field or inside a popup.
 * In the detail panel, Tab moves between the panel's own controls instead.
 */
export function useFocusWrap() {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || event.defaultPrevented || event.metaKey || event.ctrlKey) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      if (isInDetail(event.target)) {
        // While typing in an input method, Tab chooses a candidate.
        if (event.isComposing) return;
        event.preventDefault();
        stepDetailFocus(event.shiftKey ? -1 : 1);
        return;
      }
      if (tabSwitchesSection(event.target) && document.querySelector('.tabs [role="tab"]')) return;
      const elements = tabbables();
      const first = elements[0];
      const last = elements[elements.length - 1];
      if (!first || !last) return;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || active === document.body)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);
}
