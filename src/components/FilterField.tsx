import { useEffect, useId, useRef, useState } from "react";
import type { Label } from "../bindings";
import { emojify } from "../lib/emoji";
import { type FilterSuggestion, suggestValues } from "../lib/filterSuggestions";
import { addValue } from "../lib/views";
import { CloseIcon } from "./Icons";
import { LabelChip } from "./LabelList";
import { filterOptionLabel } from "../lib/columnFilter";

/**
 * A field of the view editor holding any number of values (labels, logins, projects).
 * Suggests values found in the fetched items; any other value can be typed in.
 */
export function FilterField({
  label,
  values,
  choices,
  labels,
  onChange,
}: {
  label: string;
  values: readonly string[];
  /** Values to suggest. */
  choices: readonly string[];
  /** For the label field: the known labels, to draw values in their colors. */
  labels?: readonly Label[];
  onChange: (values: readonly string[]) => void;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  /** The option picked with ↑↓. `null` until then, so Enter takes the best match. */
  const [picked, setPicked] = useState<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const { options, best, confirmed } = suggestValues(choices, values, query);
  const active = picked !== null && picked < options.length ? picked : best;
  const shown = open && options.length > 0;

  useEffect(() => {
    if (!shown) return;
    listRef.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [shown, active]);

  const add = (value: string) => {
    onChange(addValue(values, value));
    setQuery("");
    setPicked(null);
  };

  const chip = (value: string) => {
    if (!labels) return <span className="badge attr">{filterOptionLabel(value)}</span>;
    const known = labels.find((l) => l.name.toLowerCase() === value.toLowerCase());
    return <LabelChip label={known ?? { name: value, color: "ededed" }} />;
  };

  const optionText = (option: FilterSuggestion) => {
    if (option.typed) return `Use “${option.value}”`;
    return labels ? chip(option.value) : filterOptionLabel(option.value);
  };

  return (
    <div className="filter-field">
      <label className="filter-field-label" htmlFor={id}>
        {label}
      </label>
      <div className="filter-field-control">
        <div
          className="filter-field-box"
          onPointerDown={(event) => {
            // Clicking the empty part of the box puts the cursor in the input.
            if (event.target !== event.currentTarget) return;
            event.preventDefault();
            inputRef.current?.focus();
          }}
        >
          {values.map((value) => (
            <span key={value} className="filter-field-value">
              {chip(value)}
              <button
                type="button"
                aria-label={`Remove ${emojify(filterOptionLabel(value))}`}
                onClick={() => {
                  onChange(values.filter((v) => v !== value));
                  inputRef.current?.focus();
                }}
              >
                <CloseIcon />
              </button>
            </span>
          ))}
          <input
            ref={inputRef}
            id={id}
            type="text"
            role="combobox"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            aria-autocomplete="list"
            aria-expanded={shown}
            aria-controls={`${id}-list`}
            aria-activedescendant={shown && active >= 0 ? `${id}-${active}` : undefined}
            placeholder={values.length === 0 ? "Any" : undefined}
            value={query}
            onFocus={() => setOpen(true)}
            onBlur={() => {
              // Keep what was typed but not confirmed, so it isn't silently lost on save.
              if (query.trim()) add(confirmed);
              setOpen(false);
              setPicked(null);
            }}
            onChange={(event) => {
              setQuery(event.target.value);
              setPicked(null);
              setOpen(true);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              switch (event.key) {
                case "ArrowDown":
                case "ArrowUp": {
                  event.preventDefault();
                  if (!shown) {
                    setOpen(true);
                    break;
                  }
                  const step = event.key === "ArrowDown" ? 1 : -1;
                  const from = active < 0 && step < 0 ? options.length : active;
                  setPicked(Math.min(options.length - 1, Math.max(0, from + step)));
                  break;
                }
                case "Enter": {
                  event.preventDefault();
                  const option = shown ? options[active] : undefined;
                  if (option) add(option.value);
                  else if (query.trim()) add(confirmed);
                  break;
                }
                case "Escape":
                  // Close only the suggestions, not the dialog.
                  if (!shown) break;
                  event.preventDefault();
                  event.stopPropagation();
                  setOpen(false);
                  break;
                case "Backspace":
                  if (query === "" && values.length > 0) onChange(values.slice(0, -1));
                  break;
              }
            }}
          />
        </div>
        {shown && (
          <ul
            ref={listRef}
            id={`${id}-list`}
            className="filter-field-options"
            role="listbox"
            aria-label={`${label} suggestions`}
            // Keep focus in the input while choosing with the mouse.
            onMouseDown={(event) => event.preventDefault()}
          >
            {options.map((option, index) => (
              <li
                key={option.typed ? "typed" : option.value}
                id={`${id}-${index}`}
                role="option"
                aria-selected={index === active}
                onClick={() => add(option.value)}
              >
                {optionText(option)}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
