import {
  type ReactNode,
  useEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import {
  type AppError,
  type Comment_Serialize as Comment,
  type IssueAction,
  type ItemDetail_Serialize as ItemDetail,
  type Item_Serialize as Item,
  type Person_Serialize as Person,
  type PrAction,
  type ReviewThread_Serialize as ReviewThread,
  commands,
} from "../bindings";
import { rememberIssueStatus, rememberPrStatus, useItemStatus } from "../hooks/usePrStatus";
import { errorMessage } from "../lib/errorMessage";
import { focusBodyField, focusDetail } from "../lib/focusTargets";
import { detailState } from "../lib/linked";
import { type ActionKind, isInWantedState, withStatus } from "../lib/prActions";
import { addPostedComment, getPostedComments, settlePostedComments } from "../lib/postedComments";
import {
  type BodyDraft,
  afterFailedSave,
  getPrWork,
  isSameBody,
  startBodyEdit,
  subscribePrWork,
  updatePrWork,
} from "../lib/prWork";
import { relativeAgo } from "../lib/relativeTime";
import { rememberSavedBody, settleSavedBody, withSavedBody } from "../lib/savedBody";
import { Avatar } from "./Avatar";
import { BodyForm } from "./BodyForm";
import { ChipOverflow } from "./ChipOverflow";
import { CommentForm } from "./CommentForm";
import { CloseIcon, ExternalIcon, StateIcon } from "./Icons";
import { IssueActions } from "./IssueActions";
import {
  REVIEWER_STATE_LABEL,
  checksChips,
  personChips,
  reviewerChips,
  linkedChips,
  statusChips,
} from "./ItemRow";
import { LabelList } from "./LabelList";
import { Markdown, followMarkdownLink } from "./Markdown";
import { PrActions } from "./PrActions";

/** Number of fetched details to keep, so moving between rows doesn't refetch (memory only). */
const CACHE_LIMIT = 100;
/** Don't fetch while moving quickly through rows with j / k; fetch once it settles (ms). */
const FETCH_DELAY = 150;

/** Latest detail of each item, and the item's updated time it was fetched for (`null` if it has to be refetched anyway). */
const cache = new Map<string, { updatedAt: string | null; detail: ItemDetail }>();

function remember(id: string, updatedAt: string, detail: ItemDetail) {
  cache.delete(id);
  cache.set(id, { updatedAt, detail });
  settlePostedComments(id, detail.comments);
  settleSavedBody(id, detail);
  if (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

/** Refetch the detail the next time it is shown. Until then, what was fetched is still shown. */
function expireDetail(id: string) {
  const cached = cache.get(id);
  if (cached) cache.set(id, { ...cached, updatedAt: null });
}

/**
 * Fetch a row's body and comments, again when it was updated on GitHub, after `expireDetail`, and when `reloads` changes if
 * that failed. `detail` is `null` until fetched for the first time. `isCurrent` is whether it was fetched for the row as it is
 * now, and `isExpired` whether it still has to be refetched after `expireDetail`.
 */
function useItemDetail(
  { id, updatedAt }: Item,
  reloads: number,
): {
  detail: ItemDetail | null;
  isCurrent: boolean;
  isExpired: boolean;
  error: AppError | null;
} {
  const key = `${id}@${updatedAt}#${reloads}`;
  const [loaded, setLoaded] = useState<{ key: string; error: AppError | null }>({
    key: "",
    error: null,
  });
  const cached = cache.get(id);
  const isExpired = cached?.updatedAt === null;

  // `isExpired` is a dependency because the panel may have been reopened since the action that expired the detail was
  // sent. `reloads` then changes only in the panel that sent it.
  useEffect(() => {
    if (cache.get(id)?.updatedAt === updatedAt) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const result = await commands.getItemDetail(id);
      if (cancelled) return;
      if (result.status === "ok") {
        remember(id, updatedAt, result.data);
        setLoaded({ key, error: null });
      } else {
        setLoaded({ key, error: result.error });
      }
    }, FETCH_DELAY);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [key, id, updatedAt, isExpired]);

  return {
    detail: cached ? withSavedBody(id, cached.detail) : null,
    isCurrent: cached?.updatedAt === updatedAt,
    isExpired,
    error: loaded.key === key ? loaded.error : null,
  };
}

/** Review results marked next to the time. A plain "Commented" review needs no mark: "reviewed" says it. */
const MARKED_REVIEW_STATES = new Set(["APPROVED", "CHANGES_REQUESTED", "DISMISSED"]);

/**
 * An inline review thread: the file and line it is on, then the comment that started it and its replies.
 * Resolved threads start collapsed, as on GitHub.
 */
function Thread({ thread, now }: { thread: ReviewThread; now: Date }) {
  const location = thread.line === null ? thread.path : `${thread.path}:${thread.line}`;
  return (
    <details className="detail-review-thread" open={!thread.isResolved}>
      <summary className="detail-review-thread-summary">
        <code className="detail-review-thread-path">{location}</code>
        {(thread.isOutdated || thread.isResolved) && (
          <span className="detail-review-thread-tags">
            {thread.isOutdated && <span className="detail-review-thread-tag">Outdated</span>}
            {thread.isResolved && <span className="detail-review-thread-tag">Resolved</span>}
          </span>
        )}
      </summary>
      {thread.comments.map((comment) => {
        const login = comment.author?.login ?? "ghost";
        return (
          <div className="detail-review-comment" key={comment.url}>
            <header className="detail-review-comment-header">
              <Avatar login={login} url={comment.author?.avatarUrl ?? null} />
              <span className="detail-post-author">{login}</span>
              <time
                className="detail-post-time"
                dateTime={comment.createdAt}
                title={comment.createdAt}
              >
                {relativeAgo(comment.createdAt, now)}
              </time>
            </header>
            <Markdown html={comment.bodyHtml} />
          </div>
        );
      })}
    </details>
  );
}

/**
 * One entry in the conversation (body, comment, or PR review). Avatar on the left, joined by the conversation's vertical line.
 * The body (`isDescription`) gets a slightly lighter surface to set it apart from comments.
 * A review (`reviewState`) shows its result and, below its message, the inline threads it started.
 * `editor` takes the place of the text, and `button` is shown at the end of the header.
 */
function Post({
  author,
  createdAt,
  html,
  now,
  isDescription = false,
  reviewState = null,
  threads = [],
  button = null,
  editor = null,
}: {
  author: Person | null;
  createdAt: string;
  html: string;
  now: Date;
  isDescription?: boolean;
  reviewState?: string | null;
  threads?: readonly ReviewThread[];
  button?: ReactNode;
  editor?: ReactNode;
}) {
  const login = author?.login ?? "ghost";
  const action = isDescription ? "opened" : reviewState ? "reviewed" : "commented";
  // A review may have no message (e.g. an approval, or only inline comments).
  const showBody = !reviewState || html.trim() !== "";
  return (
    <article className={`detail-post${isDescription ? " detail-post-description" : ""}`}>
      <span className="detail-post-avatar">
        <Avatar login={login} url={author?.avatarUrl ?? null} />
      </span>
      <div className="detail-post-card">
        <header className="detail-post-header">
          <span className="detail-post-author">{login}</span>
          <span className="detail-post-action">{action}</span>
          <time className="detail-post-time" dateTime={createdAt} title={createdAt}>
            {relativeAgo(createdAt, now)}
          </time>
          {isDescription && <span className="detail-post-kind">Description</span>}
          {reviewState && MARKED_REVIEW_STATES.has(reviewState) && (
            <span className={`detail-post-kind review-${reviewState.toLowerCase()}`}>
              {REVIEWER_STATE_LABEL[reviewState] ?? reviewState}
            </span>
          )}
          {button}
        </header>
        {showBody && <div className="detail-post-body">{editor ?? <Markdown html={html} />}</div>}
        {threads.length > 0 && (
          <div className="detail-review-threads">
            {threads.map((thread) => (
              <Thread key={thread.comments[0]?.url ?? thread.path} thread={thread} now={now} />
            ))}
          </div>
        )}
      </div>
    </article>
  );
}

/** Placeholder while the body loads (lines mimicking body text). Screen readers only hear "Loading". */
function PostSkeleton() {
  return (
    <div className="detail-post detail-post-description detail-skeleton" role="status">
      <span className="detail-post-avatar">
        <span className="avatar skeleton-block" />
      </span>
      <div className="detail-post-card">
        <div className="detail-post-header">
          <span className="skeleton-block skeleton-line" style={{ width: "34%" }} />
        </div>
        <div className="detail-post-body" aria-hidden="true">
          {["92%", "78%", "86%", "48%"].map((width) => (
            <span key={width} className="skeleton-block skeleton-line" style={{ width }} />
          ))}
        </div>
        <span className="visually-hidden">Loading…</span>
      </div>
    </div>
  );
}

/** One info row (omitted when empty). */
function Field({ name, children }: { name: string; children: ReactNode }) {
  return (
    <>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </>
  );
}

/**
 * Details of the selected issue / PR, shown to the right of the list. Body and comments are fetched from GitHub when opened.
 * Links inside are never opened in the app; only github.com links open in the browser.
 * Issues and PRs can also be commented on, closed and reopened here, their bodies edited, and PRs merged.
 */
export function DetailPanel({
  owner,
  item: row,
  isListed,
  now,
  onClose,
  onOpenUrl,
  onFocusList,
  onChangeState,
}: {
  /** Tab the item is shown in. Its lists are refetched after an action on the item. */
  owner: string;
  /** The row in the list. May be older than what is shown here. */
  item: Item;
  /** Whether the row is still in the list. It leaves when the item is merged or closed. */
  isListed: boolean;
  now: Date;
  onClose: () => void;
  /** Open a github.com URL in the browser. */
  onOpenUrl: (url: string) => void;
  /** Return focus to the selected row in the list (on ← inside the panel). */
  onFocusList: () => void;
  /** The item is about to be merged, closed or reopened, which may remove its row from the list. */
  onChangeState: () => void;
}) {
  /** Incremented to read the item again. */
  const [reloads, reload] = useReducer((n: number) => n + 1, 0);
  const {
    prStatus,
    issueStatus,
    error: statusError,
    checking,
  } = useItemStatus(row, isListed, reloads);
  const itemStatus = prStatus ?? issueStatus;
  const item = withStatus(row, itemStatus);
  const { detail, isCurrent, isExpired, error } = useItemDetail(item, reloads);
  const work = useSyncExternalStore(subscribePrWork, () => getPrWork(row.id));
  const scrollRef = useRef<HTMLDivElement>(null);

  // When switching to another row, start reading from the top.
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [item.id]);

  /**
   * Send an action for the item. Another row may be shown by the time it finishes, so its outcome is kept per item.
   * `send` returns the comment if one was posted, and remembers the status after the action.
   */
  const run = async (
    kind: ActionKind,
    send: (id: string) => Promise<{ comment: Comment | null } | { error: AppError }>,
  ) => {
    const { id } = row;
    // Read directly, since a second click can come before the button is redrawn.
    if (getPrWork(id).sending !== null) return;
    updatePrWork(id, { sending: kind, failure: null });
    if (kind !== "comment") onChangeState();
    const result = await send(id);
    if ("error" in result) {
      // The comment may have been posted, so show the conversation as it is now.
      if (result.error.kind === "maybeCommented") expireDetail(id);
      updatePrWork(id, { sending: null, failure: { action: kind, error: result.error } });
    } else {
      if (result.comment) addPostedComment(id, result.comment);
      expireDetail(id);
      updatePrWork(id, { sending: null, ...(kind === "comment" && { draft: "" }) });
    }
    reload();
  };
  const runPrAction = (action: PrAction) =>
    run(action.kind, async (id) => {
      const result = await commands.runPrAction(owner, id, action);
      if (result.status === "error") return { error: result.error };
      if (result.data.status) rememberPrStatus(id, result.data.status);
      return { comment: result.data.comment };
    });
  const runIssueAction = (action: IssueAction) =>
    run(action.kind, async (id) => {
      const result = await commands.runIssueAction(owner, id, action);
      if (result.status === "error") return { error: result.error };
      if (result.data.status) rememberIssueStatus(id, result.data.status);
      return { comment: result.data.comment };
    });
  const commentFailed = work.failure?.action === "comment";

  /** Save the body being edited. As in `run`, its outcome is kept per item. */
  const saveBody = async () => {
    const { id, isPullRequest } = row;
    const { bodyEdit, sending } = getPrWork(id);
    if (sending !== null || !bodyEdit) return;
    updatePrWork(id, { sending: "body", bodyFailure: null });
    const result = await commands.updateBody(owner, isPullRequest ? "prs" : "issues", id, {
      body: bodyEdit.draft,
      baseBody: bodyEdit.base.body,
      baseUpdatedAt: bodyEdit.base.updatedAt,
      sentBodies: [...bodyEdit.sent],
    });
    // The body on GitHub is, or may be, another one than what was fetched.
    if (result.status === "ok" || result.error.kind !== "actionRefused") expireDetail(id);
    if (result.status === "ok") {
      if (result.data) rememberSavedBody(id, result.data);
      const replacedBody = result.data ? null : bodyEdit.base.body;
      updatePrWork(id, { sending: null, bodyEdit: null, replacedBody });
    } else {
      // The field is read-only meanwhile, so this is still the edit.
      const failedEdit = afterFailedSave(bodyEdit, result.error);
      updatePrWork(id, { sending: null, bodyEdit: failedEdit, bodyFailure: result.error });
    }
    reload();
  };
  /** Change the edit of the body, unless it ended. */
  const updateBodyEdit = (change: Partial<BodyDraft>) => {
    const { bodyEdit } = getPrWork(row.id);
    if (bodyEdit) updatePrWork(row.id, { bodyEdit: { ...bodyEdit, ...change } });
  };

  // It went through after all (e.g. GitHub was slow to merge), so the failure no longer applies.
  const outdatedFailure =
    work.failure !== null &&
    itemStatus !== null &&
    isInWantedState(work.failure.action, itemStatus);
  useEffect(() => {
    if (outdatedFailure) updatePrWork(row.id, { failure: null });
  }, [outdatedFailure, row.id]);

  // The body that could not be read after saving is shown now (or one that someone else saved since).
  const isReplacedBodyGone =
    work.replacedBody !== null && detail !== null && !isSameBody(detail.body, work.replacedBody);
  useEffect(() => {
    if (isReplacedBodyGone) updatePrWork(row.id, { replacedBody: null });
  }, [isReplacedBodyGone, row.id]);

  // Draft is shown in the header's state pill, so the info section shows only the review state.
  const status = statusChips(item).filter((chip) => chip.key !== "draft");
  const checks = checksChips(item);
  const posted = getPostedComments(item.id);
  const comments: readonly Comment[] = [...(detail?.comments ?? []), ...posted];
  const commentCount = (detail?.commentCount ?? item.commentCount) + posted.length;
  const reviewCount = detail?.reviewCount ?? 0;
  const omitted = detail?.omittedCount ?? 0;
  const omittedKind = item.isPullRequest
    ? omitted === 1
      ? "comment or review"
      : "comments and reviews"
    : omitted === 1
      ? "comment"
      : "comments";
  const { tone, label } = detailState(item, item.isPullRequest, issueStatus?.stateReason ?? null);
  const canComment = itemStatus?.canComment ?? false;
  const canEditBody = itemStatus?.canEditBody ?? false;
  const { bodyEdit } = work;
  /** The body was changed on GitHub meanwhile. The form then shows whether that one could be read. */
  const isBodyConflicting = bodyEdit !== null && work.bodyFailure?.kind === "bodyChanged";
  const actionError = commentFailed ? null : (work.failure?.error ?? null);
  const author = item.author?.login ?? "ghost";
  const hasChanges = item.additions !== null || item.deletions !== null;

  return (
    <aside className="detail" aria-label={`Details of #${item.number}`}>
      <header className="detail-bar">
        <span className="detail-ref" title={item.repository}>
          <span className="detail-repo">{item.repository}</span>
          <span className="detail-number">#{item.number}</span>
        </span>
        <button
          type="button"
          className="toolbar-button icon-button detail-open"
          onClick={() => onOpenUrl(item.url)}
          title="Open in GitHub (o)"
        >
          <ExternalIcon />
          <span>GitHub</span>
        </button>
        <button
          type="button"
          className="toolbar-button icon-button"
          onClick={onClose}
          aria-label="Close details"
          title="Close (Esc)"
        >
          <CloseIcon />
        </button>
      </header>

      {/*
       * → on a list row focuses this; ↑↓ scroll it (the browser's native scrolling).
       * ← returns to the list. Not a Tab stop (reached from the list with →).
       */}
      <div
        className="detail-scroll"
        ref={scrollRef}
        tabIndex={-1}
        onClick={(event) => followMarkdownLink(event, scrollRef.current, onOpenUrl)}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" || event.shiftKey || event.target !== event.currentTarget)
            return;
          // Don't let the window-wide ← (move to the sidebar) handle it.
          event.preventDefault();
          onFocusList();
        }}
      >
        {/* Rebuild the content on every row switch, with a short fade to signal that it changed. */}
        <div className="detail-content" key={item.id}>
          <header className="detail-head">
            <span className={`detail-state state-${tone}`}>
              <StateIcon isPullRequest={item.isPullRequest} tone={tone} />
              {label}
            </span>
            <h2 className="detail-title">{item.title}</h2>
            <p className="detail-byline">
              <span className="detail-byline-author">{author}</span> opened{" "}
              <time dateTime={item.createdAt} title={item.createdAt}>
                {relativeAgo(item.createdAt, now)}
              </time>
              <span className="detail-byline-sep" aria-hidden="true">
                ·
              </span>
              updated{" "}
              <time dateTime={item.updatedAt} title={item.updatedAt}>
                {relativeAgo(item.updatedAt, now)}
              </time>
            </p>
          </header>

          <dl className="detail-fields">
            {status.length > 0 && (
              <Field name="Review">
                <ChipOverflow chips={status} wrap />
              </Field>
            )}
            {checks.length > 0 && (
              <Field name="Checks">
                <ChipOverflow chips={checks} wrap />
              </Field>
            )}
            {item.labels.length > 0 && (
              <Field name="Labels">
                <LabelList labels={item.labels} wrap />
              </Field>
            )}
            {item.assignees.length > 0 && (
              <Field name="Assignees">
                <ChipOverflow chips={personChips(item.assignees)} wrap />
              </Field>
            )}
            {item.reviewers.length > 0 && (
              <Field name="Reviewers">
                <ChipOverflow chips={reviewerChips(item.reviewers)} wrap />
              </Field>
            )}
            {item.linked.length > 0 && (
              <Field name="Linked">
                <ChipOverflow chips={linkedChips(item, onOpenUrl)} wrap />
              </Field>
            )}
            {item.baseRef && item.headRef && (
              <Field name="Branch">
                <span className="detail-branch">
                  <code className="detail-ref-name">{item.baseRef}</code>
                  <span className="detail-branch-arrow" aria-hidden="true">
                    ←
                  </span>
                  <span className="visually-hidden">from</span>
                  <code className="detail-ref-name">{item.headRef}</code>
                </span>
              </Field>
            )}
            {hasChanges && (
              <Field name="Changes">
                <span className="detail-changes">
                  <span className="additions">+{item.additions ?? 0}</span>
                  <span className="deletions">−{item.deletions ?? 0}</span>
                </span>
              </Field>
            )}
            {item.milestone && <Field name="Milestone">{item.milestone}</Field>}
          </dl>

          {item.isPullRequest ? (
            <PrActions
              status={prStatus}
              loadError={statusError}
              checking={checking}
              baseRef={item.baseRef}
              sending={work.sending}
              error={actionError}
              onRun={runPrAction}
              onRecheck={reload}
              onOpenInGitHub={() => onOpenUrl(item.url)}
            />
          ) : (
            <IssueActions
              id={item.id}
              repository={item.repository}
              status={issueStatus}
              loadError={statusError}
              sending={work.sending}
              error={actionError}
              onRun={runIssueAction}
              onRecheck={reload}
            />
          )}

          <section className="detail-thread" aria-label="Conversation">
            <h3 className="detail-thread-heading">
              Conversation
              <span className="detail-thread-count">
                {commentCount} {commentCount === 1 ? "comment" : "comments"}
                {reviewCount > 0 && (
                  <>
                    {" · "}
                    {reviewCount} {reviewCount === 1 ? "review" : "reviews"}
                  </>
                )}
              </span>
            </h3>
            {error && !isBodyConflicting && (
              <p className="detail-error" role="alert">
                {errorMessage(error)}
              </p>
            )}
            {work.replacedBody !== null && !isReplacedBodyGone && !bodyEdit && (
              <p className="picker-note" role="status">
                Your description was saved, but it could not be read from GitHub afterwards. The one
                from before may still be shown here for a while.
              </p>
            )}
            {!detail && !error && !bodyEdit && <PostSkeleton />}
            {(detail || bodyEdit || posted.length > 0) && (
              <div className="detail-thread-list">
                {/* While being edited, shown whether or not the detail could be read, so that what was typed isn't lost. */}
                {(detail || bodyEdit) && (
                  <Post
                    author={item.author}
                    createdAt={item.createdAt}
                    html={detail?.bodyHtml ?? ""}
                    now={now}
                    isDescription
                    button={
                      detail &&
                      isCurrent &&
                      canEditBody &&
                      !bodyEdit && (
                        <button
                          type="button"
                          className="picker-link"
                          aria-label="Edit the description"
                          onClick={() => {
                            // The field can take the focus only once it is shown.
                            flushSync(() =>
                              updatePrWork(item.id, { bodyEdit: startBodyEdit(detail) }),
                            );
                            focusBodyField();
                          }}
                        >
                          Edit
                        </button>
                      )
                    }
                    editor={
                      bodyEdit && (
                        <BodyForm
                          repository={item.repository}
                          edit={bodyEdit}
                          allowed={canEditBody}
                          sending={work.sending}
                          error={work.bodyFailure}
                          latest={isExpired ? null : detail}
                          latestError={error}
                          onChange={(draft) => updateBodyEdit({ draft })}
                          onSave={() => void saveBody()}
                          onOverwrite={({ body, updatedAt }) => {
                            updateBodyEdit({ base: { body, updatedAt } });
                            void saveBody();
                          }}
                          onClose={() => {
                            updatePrWork(item.id, { bodyEdit: null, bodyFailure: null });
                            focusDetail();
                          }}
                          onReload={reload}
                          onOpenUrl={onOpenUrl}
                        />
                      )
                    }
                  />
                )}
                {omitted > 0 && (
                  <p className="detail-older">
                    {omitted} earlier {omittedKind} not shown. <a href={item.url}>Open in GitHub</a>
                  </p>
                )}
                {comments.map((comment) => (
                  <Post
                    key={comment.url}
                    author={comment.author}
                    createdAt={comment.createdAt}
                    html={comment.bodyHtml}
                    now={now}
                    reviewState={comment.reviewState}
                    threads={comment.threads}
                  />
                ))}
              </div>
            )}
          </section>

          {/* Outside the conversation, so it stays while the conversation loads. */}
          {(canComment || work.draft !== "") && (
            <CommentForm
              id={item.id}
              repository={item.repository}
              draft={work.draft}
              allowed={canComment}
              sending={work.sending}
              error={commentFailed ? (work.failure?.error ?? null) : null}
              onRun={item.isPullRequest ? runPrAction : runIssueAction}
              onOpenUrl={onOpenUrl}
            />
          )}
        </div>
      </div>
    </aside>
  );
}
