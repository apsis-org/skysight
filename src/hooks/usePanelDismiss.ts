import { type RefObject, useEffect } from "react";
import { useLatest } from "./useLatest";

/**
 * Closes a panel of choices in a dialog or in the detail panel with Escape or by clicking elsewhere, without closing what it is in.
 * `controlRef` holds both the panel and `buttonRef`, the button that opens it, which gets the focus back after Escape.
 */
export function usePanelDismiss(
  shown: boolean,
  controlRef: RefObject<HTMLElement | null>,
  buttonRef: RefObject<HTMLElement | null>,
  close: () => void,
) {
  const latestClose = useLatest(close);

  useEffect(() => {
    if (!shown) return;
    // Listen on the document: WebKit doesn't focus a clicked checkbox, so the focus moves out to the dialog.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      const control = controlRef.current;
      const target = event.target as Node;
      // Leave it alone when the focus is on something else there.
      if (!control?.contains(target) && !target.contains(control)) return;
      event.preventDefault();
      event.stopPropagation();
      latestClose.current();
      buttonRef.current?.focus();
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element;
      if (controlRef.current?.contains(target)) return;
      if (target.classList.contains("modal-backdrop")) event.stopPropagation();
      latestClose.current();
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [shown, controlRef, buttonRef, latestClose]);
}
