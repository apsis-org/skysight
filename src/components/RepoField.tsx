import { useEffect, useId, useRef, useState } from "react";
import type { RepoInfo } from "../bindings";
import { usePanelDismiss } from "../hooks/usePanelDismiss";
import { searchRepos } from "../lib/newIssue";
import { ChevronIcon } from "./Icons";

/** Button with the chosen repository. Opens a list of repositories that typing narrows down. */
export function RepoField({
  labelId,
  repos,
  value,
  pendingName,
  disabled,
  onChange,
}: {
  /** ID of the element with the field's name. */
  labelId: string;
  /** `null` while they are being read. */
  repos: readonly RepoInfo[] | null;
  value: RepoInfo | null;
  /** Name to show until `repos` are read, if it is known which one will be chosen. */
  pendingName: string | null;
  disabled: boolean;
  onChange: (repo: RepoInfo) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  /** Option moved to with the arrow keys. `null` until then. */
  const [picked, setPicked] = useState<number | null>(null);
  const controlRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const shown = open && !disabled;
  const options = searchRepos(repos ?? [], query);
  // Start at the best match, or at the chosen repository while nothing is typed.
  const active =
    picked ??
    (query.trim()
      ? 0
      : Math.max(
          0,
          options.findIndex((repo) => repo.id === value?.id),
        ));

  usePanelDismiss(shown, controlRef, buttonRef, () => setOpen(false));

  useEffect(() => {
    if (shown) searchRef.current?.focus();
  }, [shown]);

  useEffect(() => {
    if (shown) listRef.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [shown, active, repos, query]);

  const choose = (repo: RepoInfo) => {
    setOpen(false);
    buttonRef.current?.focus();
    if (repo.id !== value?.id) onChange(repo);
  };

  const name = value?.name ?? (repos ? null : pendingName);

  return (
    <div ref={controlRef} className="filter-field-control">
      <button
        ref={buttonRef}
        id={`${id}-button`}
        type="button"
        className="choice-field-button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={shown}
        aria-labelledby={`${labelId} ${id}-button`}
        onClick={() => {
          setQuery("");
          setPicked(null);
          setOpen(!open);
        }}
      >
        {name === null ? (
          <span className="choice-field-none">Choose a repository</span>
        ) : (
          <span className="column-filter-name">{name}</span>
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
            placeholder="Find a repository"
            aria-label="Find a repository"
            aria-autocomplete="list"
            aria-expanded={options.length > 0}
            aria-controls={`${id}-list`}
            aria-activedescendant={options[active] ? `${id}-${active}` : undefined}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setPicked(null);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const next = active + (event.key === "ArrowDown" ? 1 : -1);
                setPicked(Math.max(0, Math.min(options.length - 1, next)));
              } else if (event.key === "Enter") {
                event.preventDefault();
                const repo = options[active];
                if (repo) choose(repo);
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
            {options.map((repo, index) => (
              <div
                key={repo.id}
                id={`${id}-${index}`}
                className={`menu-item repo-option${index === active ? " active" : ""}`}
                role="option"
                aria-selected={repo.id === value?.id}
                onClick={() => choose(repo)}
              >
                <span className="column-filter-name">{repo.name}</span>
                {repo.isPrivate && <span className="badge attr">Private</span>}
              </div>
            ))}
          </div>
          {options.length === 0 && (
            <p className="column-filter-empty">
              {repos ? "No matching repositories." : "Loading…"}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
