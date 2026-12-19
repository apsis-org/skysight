import { type RefObject, useEffect, useRef } from "react";
import type { ItemKind, ViewSummary_Serialize as ViewSummary } from "../bindings";
import { describeView } from "../lib/views";
import { PlusIcon } from "./Icons";

/**
 * Buttons that switch between the tab's saved views. Pressing the view being shown opens it for editing.
 * Scrolls horizontally when there are more than fit; "+" always stays visible.
 */
export function ViewBar({
  views,
  activeName,
  kind,
  refocusRef,
  onSelect,
  onEdit,
  onAdd,
}: {
  views: readonly ViewSummary[];
  activeName: string;
  kind: ItemKind;
  /** Set when a view was switched from the focused button. The list is remounted then, so focus is put back here. */
  refocusRef: RefObject<boolean>;
  onSelect: (name: string) => void;
  onEdit: () => void;
  onAdd: () => void;
}) {
  const activeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (refocusRef.current) {
      refocusRef.current = false;
      activeRef.current?.focus({ preventScroll: true });
    }
  }, [activeName, refocusRef]);

  return (
    <div className="view-bar" role="group" aria-label="Views">
      <div className="view-list">
        {views.map(({ view, hasError }) => {
          const active = view.name === activeName;
          const summary = describeView(view, kind);
          return (
            <button
              key={view.name}
              ref={active ? activeRef : undefined}
              type="button"
              className={`view-button${active ? " selected" : ""}`}
              aria-pressed={active}
              title={active ? `${summary}. Click to edit` : summary}
              onClick={(event) => {
                if (active) {
                  onEdit();
                  return;
                }
                refocusRef.current = event.currentTarget === document.activeElement;
                onSelect(view.name);
              }}
            >
              <span className="view-name">{view.name}</span>
              {hasError && (
                <span className="tab-error" role="img" aria-label="Has errors">
                  !
                </span>
              )}
            </button>
          );
        })}
      </div>
      <button
        type="button"
        className="toolbar-button icon-button view-add"
        aria-label="New view"
        title="New view"
        onClick={onAdd}
      >
        <PlusIcon />
      </button>
    </div>
  );
}
