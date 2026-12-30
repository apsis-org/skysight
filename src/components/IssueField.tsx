import { useEffect, useId, useRef, useState } from "react";
import { type AppError, type IssueCandidate, commands } from "../bindings";
import { usePanelDismiss } from "../hooks/usePanelDismiss";
import { loadErrorMessage } from "../lib/errorMessage";
import { linkedTone, stateLabel } from "../lib/linked";
import { ChevronIcon, StateIcon } from "./Icons";

/** Search once typing settles (ms). */
const SEARCH_DELAY = 300;

/** What was found, and for which search. */
type Found = { search: string; issues: readonly IssueCandidate[]; error: AppError | null };

/** Button with the chosen issue. Opens a list of the repository's issues, searched on GitHub by title or number. */
export function IssueField({
  labelId,
  id: issueId,
  repository,
  value,
  disabled,
  onChange,
}: {
  /** ID of the element with the field's name. */
  labelId: string;
  /** ID of the issue being closed, which is not offered. */
  id: string;
  /** Repository to search (`owner/name`). */
  repository: string;
  value: IssueCandidate | null;
  disabled: boolean;
  onChange: (issue: IssueCandidate) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  /** Incrementing this searches again. */
  const [attempt, setAttempt] = useState(0);
  const [found, setFound] = useState<Found | null>(null);
  /** Option moved to with the arrow keys. */
  const [active, setActive] = useState(0);
  const controlRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const shown = open && !disabled;
  const text = query.trim();
  const search = `${attempt} ${text}`;
  // Never offer what an earlier search found: Enter would choose an issue that doesn't match what is typed.
  const current = found?.search === search ? found : null;
  const options = current?.issues ?? [];

  usePanelDismiss(shown, controlRef, buttonRef, () => setOpen(false));

  useEffect(() => {
    if (shown) searchRef.current?.focus();
  }, [shown]);

  useEffect(() => {
    if (!shown) return;
    let cancelled = false;
    const timer = window.setTimeout(
      async () => {
        const result = await commands.findDuplicateCandidates(issueId, repository, text);
        if (cancelled) return;
        setFound(
          result.status === "ok"
            ? { search, issues: result.data, error: null }
            : { search, issues: [], error: result.error },
        );
      },
      text === "" ? 0 : SEARCH_DELAY,
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [shown, issueId, repository, text, search]);

  useEffect(() => {
    if (shown) listRef.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [shown, active, found]);

  const choose = (issue: IssueCandidate) => {
    setOpen(false);
    buttonRef.current?.focus();
    onChange(issue);
  };

  return (
    <div
      ref={controlRef}
      className="filter-field-control"
      onBlur={(event) => {
        // Tab moved on to another control. WebKit doesn't focus a clicked button but a focusable ancestor of it:
        // closing then would remove the button before its click.
        const next = event.relatedTarget;
        if (next && !event.currentTarget.contains(next) && !next.contains(event.currentTarget))
          setOpen(false);
      }}
    >
      <button
        ref={buttonRef}
        id={`${id}-button`}
        type="button"
        className="choice-field-button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={shown}
        aria-labelledby={`${labelId} ${id}-button`}
        title={value ? `#${value.number} ${value.title}` : undefined}
        onClick={() => {
          setQuery("");
          setActive(0);
          // Read the latest issues again each time.
          setAttempt((n) => n + 1);
          setOpen(!open);
          // WebKit doesn't focus a clicked button. Once open, the search field takes the focus.
          buttonRef.current?.focus();
        }}
      >
        {value ? (
          <span className="column-filter-name">
            #{value.number} {value.title}
          </span>
        ) : (
          <span className="choice-field-none">Choose the original issue</span>
        )}
        <ChevronIcon />
      </button>
      {shown && (
        <div className="choice-field-panel below">
          <input
            ref={searchRef}
            className="column-filter-search"
            type="search"
            role="combobox"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="Find by title or number"
            aria-label="Find an issue by title or number"
            aria-autocomplete="list"
            aria-expanded={options.length > 0}
            aria-controls={`${id}-list`}
            aria-activedescendant={options[active] ? `${id}-${active}` : undefined}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={(event) => {
              // WebKit sends the Enter that confirms a conversion after the composition ended, but with code 229.
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const next = active + (event.key === "ArrowDown" ? 1 : -1);
                setActive(Math.max(0, Math.min(options.length - 1, next)));
              } else if (event.key === "Enter") {
                event.preventDefault();
                const issue = options[active];
                if (issue) choose(issue);
              }
            }}
          />
          <div
            ref={listRef}
            id={`${id}-list`}
            className="column-filter-options"
            role="listbox"
            aria-labelledby={labelId}
            // Keep focus in the search field while choosing with the mouse.
            onMouseDown={(event) => event.preventDefault()}
          >
            {options.map((issue, index) => {
              const state = { state: issue.state, isDraft: false };
              const tone = linkedTone(state, false);
              return (
                <div
                  key={issue.id}
                  id={`${id}-${index}`}
                  className={`menu-item repo-option issue-option${index === active ? " active" : ""}`}
                  role="option"
                  aria-selected={issue.id === value?.id}
                  title={issue.title}
                  onClick={() => choose(issue)}
                >
                  <span className={`issue-option-state state-${tone}`}>
                    <StateIcon isPullRequest={false} tone={tone} />
                    <span className="visually-hidden">{stateLabel(state)}</span>
                  </span>
                  <span className="issue-option-number">#{issue.number}</span>
                  <span className="column-filter-name">{issue.title}</span>
                </div>
              );
            })}
          </div>
          {options.length === 0 && (
            <p className="column-filter-empty" role="status">
              {!current ? (
                "Searching…"
              ) : current.error ? (
                <>
                  {loadErrorMessage(current.error)}{" "}
                  <button
                    type="button"
                    className="picker-link"
                    onClick={() => {
                      searchRef.current?.focus();
                      setAttempt((n) => n + 1);
                    }}
                  >
                    Try again
                  </button>
                </>
              ) : text === "" ? (
                "No other issues in this repository."
              ) : (
                "No matching issues. Type whole words of the title, or the number."
              )}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
