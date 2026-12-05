import { useEffect, useMemo, useRef, useState } from "react";
import {
  type AppError,
  type Condition,
  type RepoInfo,
  type Selection,
  commands,
} from "../bindings";
import { errorMessage } from "../lib/errorMessage";
import {
  CONDITION_OPTIONS,
  buildSelection,
  canonicalize,
  repoOptions,
  toggleCondition,
} from "../lib/repoPicker";

/**
 * Dialog for choosing which repositories to fetch and the conditions.
 * On open, fetches the owner's repository list from GitHub; issues / PRs are fetched only after saving with "Apply".
 */
export function RepoPicker({
  owner,
  isViewer,
  selection,
  onClose,
  onSave,
}: {
  owner: string;
  isViewer: boolean;
  selection: Selection | null;
  onClose: () => void;
  /** Save. Returns an error on failure (the dialog stays open). */
  onSave: (selection: Selection | null) => Promise<AppError | null>;
}) {
  const [repos, setRepos] = useState<RepoInfo[] | null>(null);
  const [loadError, setLoadError] = useState<AppError | null>(null);
  const [allRepos, setAllRepos] = useState(selection?.allRepos ?? false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set(selection?.repos ?? []),
  );
  const [conditions, setConditions] = useState<ReadonlySet<Condition>>(
    () => new Set(selection?.conditions ?? ["all"]),
  );
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<AppError | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  useEffect(() => {
    let active = true;
    void commands.listRepos(owner).then((result) => {
      if (!active) return;
      if (result.status === "ok") {
        setRepos(result.data);
        setSelected((prev) => canonicalize(prev, result.data));
      } else {
        setLoadError(result.error);
      }
    });
    return () => {
      active = false;
    };
  }, [owner]);

  const options = useMemo(
    () => (repos ? repoOptions(repos, selected, query) : []),
    [repos, selected, query],
  );
  const next = buildSelection(allRepos, selected, conditions);

  const save = async (value: Selection | null) => {
    setSaving(true);
    setSaveError(null);
    const error = await onSave(value);
    setSaving(false);
    if (error) setSaveError(error);
    else onClose();
  };

  const toggleRepo = (name: string) => {
    setSelected((prev) => {
      const nextSet = new Set(prev);
      if (nextSet.has(name)) nextSet.delete(name);
      else nextSet.add(name);
      return nextSet;
    });
  };

  return (
    <div
      className="modal-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget && !saving) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="picker"
        role="dialog"
        aria-modal="true"
        aria-labelledby="picker-title"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing && !saving) {
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <header className="picker-header">
          <h2 id="picker-title">{owner}</h2>
          <p className="picker-sub">
            Choose which repositories and issues / PRs to fetch for this{" "}
            {isViewer ? "account" : "organization"}. Nothing is fetched until you apply.
          </p>
        </header>

        <fieldset className="picker-section">
          <legend>Show</legend>
          <div className="picker-conditions">
            {CONDITION_OPTIONS.map((option) => (
              <label key={option.value} className="picker-option">
                <input
                  type="checkbox"
                  checked={conditions.has(option.value)}
                  onChange={() => setConditions((prev) => toggleCondition(prev, option.value))}
                />
                {option.label}
                {option.hint && <span className="picker-hint">{option.hint}</span>}
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset className="picker-section picker-repos">
          <legend>Repositories</legend>
          <div className="picker-repos-head">
            <label className="picker-option">
              <input
                type="checkbox"
                checked={allRepos}
                onChange={(event) => setAllRepos(event.target.checked)}
              />
              All repositories
              <span className="picker-hint">including ones created later</span>
            </label>
            <span className="spacer" />
            {!allRepos && (
              <span className="picker-count">
                {selected.size} selected
                {selected.size > 0 && (
                  <button
                    type="button"
                    className="picker-link"
                    onClick={() => setSelected(new Set())}
                  >
                    Clear
                  </button>
                )}
              </span>
            )}
          </div>
          {/* Show why the list can't be used, right above the list. */}
          {allRepos && (
            <p className="picker-note">Uncheck “All repositories” to pick individually</p>
          )}
          <input
            className="picker-search"
            type="search"
            placeholder="Filter repositories"
            aria-label="Filter repositories"
            value={query}
            disabled={allRepos}
            onChange={(event) => setQuery(event.target.value)}
          />
          <div className="picker-list" aria-disabled={allRepos}>
            {loadError && <p className="picker-empty error-text">{errorMessage(loadError)}</p>}
            {!loadError && !repos && <p className="picker-empty">Loading repositories…</p>}
            {repos && options.length === 0 && (
              <p className="picker-empty">
                {query.trim() ? `No repositories match “${query.trim()}”.` : "No repositories."}
              </p>
            )}
            {options.map((option) => (
              <label key={option.name} className="picker-option picker-repo">
                <input
                  type="checkbox"
                  disabled={allRepos}
                  checked={allRepos || selected.has(option.name)}
                  onChange={() => toggleRepo(option.name)}
                />
                <span className="picker-name">{option.name}</span>
                {option.isPrivate && <span className="badge attr">Private</span>}
                {option.isArchived && <span className="badge attr">Archived</span>}
                {option.missing && <span className="badge attr">Not found</span>}
              </label>
            ))}
          </div>
        </fieldset>

        {saveError && (
          <p className="error" role="alert">
            {errorMessage(saveError)}
          </p>
        )}

        <footer className="picker-footer">
          {selection && (
            <button
              type="button"
              className="picker-button danger"
              disabled={saving}
              onClick={() => void save(null)}
              title="Remove this tab's selection and stop fetching it"
            >
              Stop fetching
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="picker-button" disabled={saving} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="picker-button primary"
            disabled={!next || saving}
            onClick={() => void save(next)}
            title={next ? undefined : "Choose at least one condition and one repository to apply"}
          >
            {saving ? "Applying…" : "Apply"}
          </button>
        </footer>
      </div>
    </div>
  );
}
