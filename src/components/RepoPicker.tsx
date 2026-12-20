import { useEffect, useMemo, useRef, useState } from "react";
import {
  type AppError,
  type Condition,
  type FilterChoices,
  type ItemKind,
  type RepoInfo,
  type Selection,
  type View,
  commands,
} from "../bindings";
import { errorMessage } from "../lib/errorMessage";
import { type FilterColumn, NO_PROJECT } from "../lib/columnFilter";
import {
  buildSelection,
  canonicalize,
  conditionOptions,
  repoOptions,
  toggleCondition,
} from "../lib/repoPicker";
import {
  VIEW_FILTERS,
  VIEW_FILTER_LABEL,
  buildView,
  defaultViewName,
  isNameTaken,
  viewFilterValues,
} from "../lib/views";
import { FilterField } from "./FilterField";

/** Values to suggest in a field. */
function suggestions(choices: FilterChoices | null, column: FilterColumn): readonly string[] {
  switch (column) {
    case "labels":
      return choices?.labels.map((label) => label.name) ?? [];
    case "author":
      return choices?.authors ?? [];
    case "assignees":
      return choices?.assignees ?? [];
    case "reviewers":
      return choices?.reviewers ?? [];
    case "project":
      return [NO_PROJECT, ...(choices?.projects ?? [])];
  }
}

/** What the dialog edits. */
export type PickerTarget =
  /** A tab with no views yet. Only repositories and conditions are chosen; the first views are made from them. */
  | { mode: "setup" }
  | {
      mode: "view";
      kind: ItemKind;
      /** The view to change. `null` adds a new one. */
      view: View | null;
      /** Where a new view starts from (the view being shown), since views of a tab mostly share their repositories. */
      base: View | null;
    };

/**
 * Dialog for setting up a tab, and for creating, changing and deleting a view.
 * On open, fetches the owner's repository list from GitHub; issues / PRs are fetched only after saving.
 */
export function RepoPicker({
  owner,
  isViewer,
  target,
  viewNames,
  onClose,
  onSetUp,
  onSaveView,
  onDeleteView,
}: {
  owner: string;
  isViewer: boolean;
  target: PickerTarget;
  /** Names of the tab's views of the same kind (names can't be used twice). */
  viewNames: readonly string[];
  onClose: () => void;
  // Each returns an error on failure (the dialog stays open).
  onSetUp: (selection: Selection) => Promise<AppError | null>;
  onSaveView: (kind: ItemKind, original: string | null, view: View) => Promise<AppError | null>;
  onDeleteView: (kind: ItemKind, name: string) => Promise<AppError | null>;
}) {
  const kind = target.mode === "view" ? target.kind : null;
  const original = target.mode === "view" ? target.view : null;
  const repoSource = target.mode === "view" ? (target.view ?? target.base) : null;
  const [repos, setRepos] = useState<RepoInfo[] | null>(null);
  const [loadError, setLoadError] = useState<AppError | null>(null);
  // `null` until the name is edited. An emptied name is "", so the default doesn't come back.
  const [typedName, setTypedName] = useState<string | null>(original?.name ?? null);
  const [allRepos, setAllRepos] = useState(repoSource?.allRepos ?? false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set(repoSource?.repos ?? []),
  );
  const [conditions, setConditions] = useState<ReadonlySet<Condition>>(
    () => new Set(original?.conditions ?? ["all"]),
  );
  const [filters, setFilters] = useState(() => viewFilterValues(original));
  const [choices, setChoices] = useState<FilterChoices | null>(null);
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<AppError | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  const nameRef = useRef<HTMLInputElement>(null);
  const isNewView = kind !== null && original === null;

  useEffect(() => {
    if (isNewView) {
      // Start at the name, selected so that typing replaces the default.
      nameRef.current?.focus();
      nameRef.current?.select();
    } else {
      dialogRef.current?.focus();
    }
  }, [isNewView]);

  useEffect(() => {
    if (kind === null) return;
    let active = true;
    void commands.getFilterChoices(owner, kind).then((result) => {
      // Without suggestions, values can still be typed in, so don't show an error.
      if (active && result.status === "ok") setChoices(result.data);
    });
    return () => {
      active = false;
    };
  }, [owner, kind]);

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
  const selection = buildSelection(allRepos, selected, conditions);
  const name = typedName ?? defaultViewName(conditions, viewNames);
  const nameTaken = kind !== null && isNameTaken(viewNames, name, original?.name ?? null);
  const view = kind === null ? null : buildView(name, selection, filters);
  const canSave = kind === null ? selection !== null : view !== null && !nameTaken;

  /** Run a save or delete, and close the dialog if it succeeded. */
  const submit = async (action: () => Promise<AppError | null>) => {
    setSaving(true);
    setSaveError(null);
    const error = await action();
    setSaving(false);
    if (error) setSaveError(error);
    else onClose();
  };

  const save = () => {
    if (!canSave || saving) return;
    if (kind === null) {
      if (selection) void submit(() => onSetUp(selection));
    } else if (view) {
      void submit(() => onSaveView(kind, original?.name ?? null, view));
    }
  };

  const missing = [
    kind !== null && !name.trim() ? "a name" : null,
    conditions.size === 0 ? "at least one condition" : null,
    !allRepos && selected.size === 0 ? "at least one repository" : null,
  ].filter((part) => part !== null);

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
          <h2 id="picker-title">
            {kind === null
              ? owner
              : `${original ? "Edit" : "New"} ${kind === "issues" ? "issue" : "PR"} view`}
          </h2>
          <p className="picker-sub">
            {kind === null ? (
              <>
                Choose which repositories and issues / PRs to fetch for this{" "}
                {isViewer ? "account" : "organization"}. Nothing is fetched until you apply.
              </>
            ) : (
              owner
            )}
          </p>
        </header>

        <div className="picker-body">
          {kind !== null && (
            <div className="picker-section">
              <label className="picker-label" htmlFor="picker-name">
                Name
              </label>
              <input
                ref={nameRef}
                id="picker-name"
                className="picker-search"
                type="text"
                autoComplete="off"
                value={name}
                aria-invalid={nameTaken}
                aria-describedby={nameTaken ? "picker-name-error" : undefined}
                onChange={(event) => setTypedName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) save();
                }}
              />
              {nameTaken && (
                <p id="picker-name-error" className="picker-note error-text">
                  Another view already has this name.
                </p>
              )}
            </div>
          )}

          <fieldset className="picker-section">
            <legend>Show</legend>
            <div className="picker-conditions">
              {conditionOptions(kind).map((option) => (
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

          {kind !== null && (
            <fieldset className="picker-section">
              <legend>Narrow down</legend>
              {VIEW_FILTERS[kind].map((column) => (
                <FilterField
                  key={column}
                  label={VIEW_FILTER_LABEL[column]}
                  values={filters[column]}
                  choices={suggestions(choices, column)}
                  labels={column === "labels" ? (choices?.labels ?? []) : undefined}
                  onChange={(values) => setFilters((prev) => ({ ...prev, [column]: values }))}
                />
              ))}
              <p className="picker-note">
                With several values in a field, items that have any of them are shown.
              </p>
            </fieldset>
          )}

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
        </div>

        {saveError && (
          <p className="error" role="alert">
            {errorMessage(saveError)}
          </p>
        )}

        <footer className="picker-footer">
          {kind !== null && original && (
            <button
              type="button"
              className="picker-button danger"
              disabled={saving}
              onClick={() => void submit(() => onDeleteView(kind, original.name))}
            >
              Delete view
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="picker-button" disabled={saving} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="picker-button primary"
            disabled={!canSave || saving}
            onClick={save}
            title={missing.length > 0 ? `To save, add ${missing.join(" and ")}` : undefined}
          >
            {kind === null ? (saving ? "Applying…" : "Apply") : saving ? "Saving…" : "Save"}
          </button>
        </footer>
      </div>
    </div>
  );
}
