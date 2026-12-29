import { useEffect, useId, useRef, useState } from "react";
import {
  type AppError,
  type EditChoice_Serialize as EditChoice,
  type EditField,
  type EditValue_Serialize as EditValue,
  commands,
} from "../bindings";
import { searchChoices } from "../lib/cellEdit";
import { loadErrorMessage } from "../lib/errorMessage";
import { CHOICE_TEXT, ChoiceName, MAX_SHOWN } from "./ChoiceName";
import { ChevronIcon } from "./Icons";

/**
 * A field of a new issue whose values are chosen from those of the repository. Reads the choices from GitHub on its own,
 * so one field failing doesn't affect the others. Give it a `key` with the repository, so that it starts over with another one.
 */
export function ChoiceField({
  label,
  field,
  repositoryId,
  pending,
  unavailable,
  disabled,
  values,
  onChange,
}: {
  label: string;
  field: EditField;
  /** `null` until a repository is chosen. */
  repositoryId: string | null;
  /** Whether the repository is known but its ID is still being read. The field already looks and opens as usual. */
  pending: boolean;
  /** Why nothing can be chosen (e.g. missing permission). `null` if it can. */
  unavailable: string | null;
  disabled: boolean;
  values: readonly EditValue[];
  onChange: (values: readonly EditValue[]) => void;
}) {
  const id = useId();
  const text = CHOICE_TEXT[field];
  const [choices, setChoices] = useState<readonly EditChoice[] | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  /** Incrementing this reads the choices again. */
  const [attempt, setAttempt] = useState(0);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const controlRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const readable = repositoryId !== null && unavailable === null;

  useEffect(() => {
    if (!readable) return;
    let active = true;
    void commands.getNewIssueChoices(repositoryId, field).then((result) => {
      if (!active) return;
      if (result.status === "ok") setChoices(result.data);
      else setError(result.error);
    });
    return () => {
      active = false;
    };
  }, [readable, repositoryId, field, attempt]);

  useEffect(() => {
    if (open) searchRef.current?.focus();
  }, [open]);

  const chosen = new Set(values.map((value) => value.id));
  const toggle = (value: EditValue) =>
    onChange(chosen.has(value.id) ? values.filter((v) => v.id !== value.id) : [...values, value]);
  const matching = searchChoices(choices ?? [], query);
  const shown = matching.slice(0, MAX_SHOWN);
  // Can be opened while the choices are being read, so that a click right after the dialog opened isn't ignored.
  const usable = (readable || pending) && !disabled && error === null && choices?.length !== 0;
  const panelShown = open && usable;

  // Listen on the document: WebKit doesn't focus a clicked checkbox, so the focus moves out to the dialog.
  useEffect(() => {
    if (!panelShown) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      const control = controlRef.current;
      const target = event.target as Node;
      // Leave it alone when the focus is on something else in the dialog.
      if (!control?.contains(target) && !target.contains(control)) return;
      // Close only the choices, not the dialog.
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [panelShown]);

  // Clicking elsewhere closes the choices.
  useEffect(() => {
    if (!panelShown) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element;
      if (controlRef.current?.contains(target)) return;
      // Outside the dialog, close only the choices, not the dialog.
      if (target.classList.contains("modal-backdrop")) event.stopPropagation();
      setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [panelShown]);

  const placeholder =
    repositoryId === null && !pending
      ? "Choose a repository first"
      : unavailable !== null || error
        ? "Not available"
        : choices?.length === 0
          ? text.none
          : text.add;
  const note = unavailable ?? (error && loadErrorMessage(error));

  return (
    <div className="filter-field choice-field">
      <span id={`${id}-label`} className="filter-field-label">
        {label}
      </span>
      <div ref={controlRef} className="filter-field-control">
        <button
          ref={buttonRef}
          id={`${id}-button`}
          type="button"
          className="choice-field-button"
          disabled={!usable}
          aria-expanded={panelShown}
          aria-labelledby={`${id}-label ${id}-button`}
          aria-describedby={note ? `${id}-note` : undefined}
          onClick={() => {
            setQuery("");
            setOpen(!open);
          }}
        >
          {values.length === 0 && <span className="choice-field-none">{placeholder}</span>}
          {values.map((value) => (
            <ChoiceName key={value.id} field={field} value={value} />
          ))}
          <ChevronIcon />
        </button>
        {note && (
          <p id={`${id}-note`} className="picker-note">
            {note}{" "}
            {error && (
              <button
                type="button"
                className="picker-link"
                disabled={disabled}
                onClick={() => {
                  setError(null);
                  setAttempt((n) => n + 1);
                }}
              >
                Try again
              </button>
            )}
          </p>
        )}
        {panelShown && (
          <div className="choice-field-panel" role="group" aria-labelledby={`${id}-label`}>
            <input
              ref={searchRef}
              className="column-filter-search"
              type="search"
              placeholder={text.find}
              aria-label={text.find}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <div className="column-filter-options">
              {shown.map(({ value }) => (
                <div key={value.id} className="cell-editor-option">
                  <label className="menu-item column-filter-item">
                    <input
                      type="checkbox"
                      checked={chosen.has(value.id)}
                      onChange={() => toggle(value)}
                    />
                    <ChoiceName field={field} value={value} />
                  </label>
                </div>
              ))}
              {matching.length === 0 && (
                <p className="column-filter-empty">
                  {choices === null ? "Loading…" : text.noMatch}
                </p>
              )}
              {matching.length > shown.length && (
                <p className="column-filter-empty">
                  {matching.length - shown.length} more. Type to narrow them down.
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
