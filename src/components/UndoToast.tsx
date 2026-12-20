import { useEffect } from "react";

/** How long "Undo" is offered. Must be shorter than `HOLD` in `src-tauri/src/poller.rs`, which waits for it to disappear. */
const UNDO_MS = 10_000;

/** What was just changed. */
export type UndoNotice = {
  message: string;
  /** ID to undo. `null` shows only the message. */
  change: number | null;
};

/** Message shown after a change, with a button to undo it. Disappears by itself. */
export function UndoToast({
  notice,
  onUndo,
  onDismiss,
}: {
  notice: UndoNotice | null;
  onUndo: (change: number) => void;
  onDismiss: () => void;
}) {
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(onDismiss, UNDO_MS);
    return () => clearTimeout(timer);
  }, [notice, onDismiss]);

  const change = notice?.change ?? null;
  return (
    <div className="undo-toast" role="status">
      {notice && (
        <>
          <span>{notice.message}</span>
          {change !== null && (
            <button type="button" onClick={() => onUndo(change)}>
              Undo
            </button>
          )}
        </>
      )}
    </div>
  );
}
