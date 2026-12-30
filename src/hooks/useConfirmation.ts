import { useEffect, useRef, useState } from "react";
import { focusDetail } from "../lib/focusTargets";
import { useLatest } from "./useLatest";

/**
 * Asks before an action in the detail panel. The question takes the place of the button that asked, starts with the focus
 * on Cancel, and is canceled with Esc. `Q` tells the questions apart.
 */
export function useConfirmation<Q extends string>(
  /** Whether something is being sent. The question can't be canceled meanwhile. */
  busy: boolean,
  /** Whether what the question is about can still be done. The question goes away once it can't. */
  isPossible: (question: Q) => boolean,
) {
  const [asked, setAsked] = useState<Q | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const askButtons = useRef(new Map<Q, HTMLButtonElement | null>());

  const stillPossible = asked !== null && isPossible(asked);
  // Ask again rather than bringing the question (and the focus) back once it is possible again.
  // Updated during render rather than in an effect (React's recommendation).
  if (asked !== null && !stillPossible) setAsked(null);
  const confirming = stillPossible ? asked : null;

  useEffect(() => {
    if (confirming) cancelRef.current?.focus();
  }, [confirming]);

  // The focused button may have been removed or disabled. Keep the focus in the panel, so its keys still work.
  const previous = useRef({ confirming, busy });
  useEffect(() => {
    const ended =
      (previous.current.confirming !== null && confirming === null) ||
      (previous.current.busy && !busy);
    previous.current = { confirming, busy };
    if (ended && document.activeElement === document.body) focusDetail();
  }, [confirming, busy]);

  /** Focuses the button that asks the question, once it is shown (and enabled) again. */
  const focusAskButton = (question: Q) =>
    setTimeout(() => askButtons.current.get(question)?.focus());
  const cancel = useLatest(() => {
    if (asked === null) return;
    setAsked(null);
    focusAskButton(asked);
  });
  const cancelable = confirming !== null && !busy;
  // Listen on the document, so it works wherever the focus is, and comes before the window-wide Esc (close the panel).
  useEffect(() => {
    if (!cancelable) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      event.preventDefault();
      cancel.current();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [cancelable, cancel]);

  return {
    /** The question being asked. */
    confirming,
    focusAskButton,
    /** Props of the button that asks a question. */
    askProps: (question: Q) => ({
      ref: (button: HTMLButtonElement | null) => {
        askButtons.current.set(question, button);
      },
      "aria-disabled": busy,
      onClick: () => {
        if (!busy) setAsked(question);
      },
    }),
    /** Props of the button that cancels. */
    cancelProps: {
      ref: cancelRef,
      "aria-disabled": busy,
      onClick: () => {
        if (!busy) cancel.current();
      },
    },
    /** Props of the button that confirms. The question ends once `run` finishes. */
    confirmProps: (canRun: boolean, run: () => Promise<void>) => ({
      "aria-disabled": busy || !canRun,
      onClick: (event: { detail: number }) => {
        // The second click of a double click on the button that asked doesn't confirm.
        if (busy || !canRun || event.detail > 1) return;
        void run().then(() => setAsked(null));
      },
    }),
  };
}
