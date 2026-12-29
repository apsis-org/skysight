import { useEffect, useRef, useState } from "react";
import {
  type AppError,
  type CreatedIssue_Serialize as CreatedIssue,
  type EditField,
  type NewIssue_Serialize as NewIssue,
  type RepoInfo,
  commands,
} from "../bindings";
import { useLatest } from "../hooks/useLatest";
import { errorMessage, loadErrorMessage } from "../lib/errorMessage";
import { EMPTY_DRAFT, buildIssue, forAnotherRepo, hasInput, initialRepo } from "../lib/newIssue";
import { ChoiceField } from "./ChoiceField";
import { ChevronIcon } from "./Icons";

const FIELDS: readonly { field: EditField; label: string }[] = [
  { field: "labels", label: "Labels" },
  { field: "assignees", label: "Assignees" },
  { field: "project", label: "Projects" },
];

/** Why a field can't be used in the repository. Projects have their own permissions, found out when reading them. */
function whyUnavailable(repo: RepoInfo | null, field: EditField): string | null {
  if (!repo || repo.canTriage || field === "project") return null;
  return "Needs the Triage role or higher in this repository.";
}

/**
 * Dialog for creating an issue in one of the owner's repositories. Closes once the issue is created,
 * except when it could not be added to a project: then it shows the result until closed.
 */
export function NewIssueDialog({
  owner,
  repository,
  onCreate,
  onClose,
  onOpenUrl,
}: {
  owner: string;
  /** Repository to start with (`owner/name`). `null` leaves it to the user. */
  repository: string | null;
  /** `reference` is the repository as `owner/name`. */
  onCreate: (
    reference: string,
    issue: NewIssue,
  ) => Promise<{ created: CreatedIssue } | { error: AppError }>;
  onClose: () => void;
  onOpenUrl: (url: string) => void;
}) {
  const [repos, setRepos] = useState<RepoInfo[] | null>(null);
  const [loadError, setLoadError] = useState<AppError | null>(null);
  /** Incrementing this reads the repositories again. */
  const [attempt, setAttempt] = useState(0);
  const [repo, setRepo] = useState<RepoInfo | null>(null);
  /** Incremented when the user chooses a repository, so that the fields below start over. */
  const [repoChoice, setRepoChoice] = useState(0);
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [creating, setCreating] = useState(false);
  /** Set as soon as sending starts, so a second click before the next render doesn't send again. */
  const sending = useRef(false);
  const [error, setError] = useState<AppError | null>(null);
  /** Asking whether to discard what was entered. */
  const [confirming, setConfirming] = useState(false);
  /** The created issue, if it could not be added to a project. */
  const [partial, setPartial] = useState<{ reference: string; issue: CreatedIssue } | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => titleRef.current?.focus(), []);
  useEffect(() => {
    if (confirming) keepRef.current?.focus();
  }, [confirming]);
  useEffect(() => {
    if (partial) closeRef.current?.focus();
  }, [partial]);

  useEffect(() => {
    let active = true;
    void commands.listRepos(owner).then((result) => {
      if (!active) return;
      if (result.status === "ok") {
        setRepos(result.data.filter((r) => r.canCreateIssues));
        setRepo(initialRepo(result.data, owner, repository));
      } else {
        setLoadError(result.error);
      }
    });
    return () => {
      active = false;
    };
  }, [owner, repository, attempt]);

  const issue = buildIssue(repo, draft);
  const repoUrl = repo && `https://github.com/${owner}/${repo.name}`;

  const create = async () => {
    if (!repo || !issue || sending.current) return;
    sending.current = true;
    setCreating(true);
    setError(null);
    const reference = `${owner}/${repo.name}`;
    const result = await onCreate(reference, issue);
    sending.current = false;
    setCreating(false);
    if ("error" in result) setError(result.error);
    else if (result.created.projectError) setPartial({ reference, issue: result.created });
    else onClose();
  };

  /** Close, or ask first if something was entered. */
  const requestClose = () => {
    if (creating) return;
    if (!partial && hasInput(draft)) setConfirming(true);
    else onClose();
  };

  const keepEditing = () => {
    setConfirming(false);
    titleRef.current?.focus();
  };

  const escape = useLatest(() => (confirming ? keepEditing() : requestClose()));
  // Listen on the document, so it also works after the focused button was disabled or removed.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      event.preventDefault();
      escape.current();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [escape]);

  return (
    <div
      className="modal-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
      onMouseDown={(event) => {
        // Keep focus in the dialog, which may stay open to ask.
        if (event.target === event.currentTarget) event.preventDefault();
      }}
    >
      <div
        className="picker"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-issue-title"
        tabIndex={-1}
      >
        <header className="picker-header">
          <h2 id="new-issue-title">{partial ? "Issue created" : "New issue"}</h2>
          <p className="picker-sub">{partial ? partial.reference : owner}</p>
        </header>

        {partial ? (
          <>
            <p className="new-issue-result" role="alert">
              {partial.reference}#{partial.issue.number} was created, but it could not be added to{" "}
              {draft.chosen.project.length > 1
                ? "all of the projects you chose"
                : "the project you chose"}
              .
            </p>
            {partial.issue.projectError && (
              <p className="new-issue-result error-text">
                {errorMessage(partial.issue.projectError)}
              </p>
            )}
            <footer className="picker-footer">
              <span className="spacer" />
              <button
                type="button"
                className="picker-button"
                onClick={() => onOpenUrl(partial.issue.url)}
              >
                Open on GitHub
              </button>
              <button ref={closeRef} type="button" className="picker-button" onClick={onClose}>
                Close
              </button>
            </footer>
          </>
        ) : (
          <>
            <div className="picker-body">
              <div className="picker-section">
                <label className="picker-label" htmlFor="new-issue-repo">
                  Repository
                </label>
                <span className="new-issue-select">
                  <select
                    id="new-issue-repo"
                    value={repo?.id ?? ""}
                    disabled={!repos || creating}
                    onChange={(event) => {
                      setRepo(repos?.find((r) => r.id === event.target.value) ?? null);
                      setRepoChoice((n) => n + 1);
                      setDraft(forAnotherRepo);
                    }}
                  >
                    <option value="" disabled>
                      {repos || loadError
                        ? "Choose a repository"
                        : (repository?.split("/")[1] ?? "Loading repositories…")}
                    </option>
                    {repos?.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                  <ChevronIcon />
                </span>
                {loadError && (
                  <p className="picker-note error-text">
                    {loadErrorMessage(loadError)}{" "}
                    <button
                      type="button"
                      className="picker-link"
                      onClick={() => {
                        setLoadError(null);
                        setAttempt((n) => n + 1);
                      }}
                    >
                      Try again
                    </button>
                  </p>
                )}
                {repos?.length === 0 && (
                  <p className="picker-note">
                    There are no repositories where you can create issues.
                  </p>
                )}
                {/* Shown before the repository is known too, so the dialog doesn't change its height once it is. */}
                {!loadError && repos?.length !== 0 && (
                  <p className="picker-note">
                    Issue templates are not loaded here.{" "}
                    <button
                      type="button"
                      className="picker-link"
                      style={{ visibility: repoUrl ? undefined : "hidden" }}
                      onClick={() => onOpenUrl(`${repoUrl}/issues/new/choose`)}
                    >
                      Use GitHub’s form
                    </button>
                  </p>
                )}
              </div>

              <div className="picker-section">
                <label className="picker-label" htmlFor="new-issue-name">
                  Title
                </label>
                <input
                  ref={titleRef}
                  id="new-issue-name"
                  className="picker-search"
                  type="text"
                  autoComplete="off"
                  value={draft.title}
                  readOnly={creating}
                  onChange={(event) => {
                    const title = event.target.value;
                    setDraft((prev) => ({ ...prev, title }));
                  }}
                />
              </div>

              <div className="picker-section">
                <label className="picker-label" htmlFor="new-issue-body">
                  Body
                </label>
                <textarea
                  id="new-issue-body"
                  className="new-issue-body"
                  placeholder="Markdown"
                  value={draft.body}
                  readOnly={creating}
                  onChange={(event) => {
                    const body = event.target.value;
                    setDraft((prev) => ({ ...prev, body }));
                  }}
                />
              </div>

              <div className="picker-section">
                {FIELDS.map(({ field, label }) => (
                  <ChoiceField
                    key={`${repoChoice}:${field}`}
                    label={label}
                    field={field}
                    repositoryId={repo?.id ?? null}
                    pending={repository !== null && !repos && !loadError}
                    unavailable={whyUnavailable(repo, field)}
                    disabled={creating}
                    values={draft.chosen[field]}
                    onChange={(values) =>
                      setDraft((prev) => ({
                        ...prev,
                        chosen: { ...prev.chosen, [field]: values },
                      }))
                    }
                  />
                ))}
              </div>
            </div>

            {error && (
              <p className="error" role="alert">
                {errorMessage(error)}{" "}
                {error.kind === "maybeCreated" && repoUrl && (
                  <button
                    type="button"
                    className="picker-link"
                    onClick={() => onOpenUrl(`${repoUrl}/issues`)}
                  >
                    Open its issues on GitHub
                  </button>
                )}
              </p>
            )}

            {confirming ? (
              <footer className="picker-footer">
                <span role="alert">Discard this issue?</span>
                <span className="spacer" />
                <button ref={keepRef} type="button" className="picker-button" onClick={keepEditing}>
                  Keep editing
                </button>
                <button type="button" className="picker-button danger" onClick={onClose}>
                  Discard
                </button>
              </footer>
            ) : (
              <footer className="picker-footer">
                <span className="spacer" />
                <button
                  type="button"
                  className="picker-button"
                  disabled={creating}
                  onClick={requestClose}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="picker-button primary"
                  disabled={!issue || creating}
                  onClick={() => void create()}
                  title={issue ? undefined : "Choose a repository and enter a title"}
                >
                  {creating ? "Creating…" : "Create issue"}
                </button>
              </footer>
            )}
          </>
        )}
      </div>
    </div>
  );
}
