import { Fragment, type ReactNode, memo } from "react";
import type {
  EditField,
  Item_Serialize as Item,
  Person_Serialize as Person,
  Reviewer_Serialize as Reviewer,
} from "../bindings";
import { checksInfo } from "../lib/checks";
import { FIELD_NOUN, editableField } from "../lib/cellEdit";
import { type ColumnId, columnAlign } from "../lib/columns";
import { linkedRef, linkedTitle, linkedTone } from "../lib/linked";
import { relativeTime } from "../lib/relativeTime";
import { repoName } from "../lib/repoTree";
import { Avatar } from "./Avatar";
import { type Chip, ChipOverflow } from "./ChipOverflow";
import { CommentIcon } from "./Icons";
import { LabelList } from "./LabelList";

const REVIEW_LABEL: Record<string, string> = {
  APPROVED: "Approved",
  CHANGES_REQUESTED: "Changes requested",
  REVIEW_REQUIRED: "Review required",
};

/** Short review-state text for the Status column (to keep the column narrow). The full name goes in title. */
const REVIEW_SHORT_LABEL: Record<string, string> = {
  APPROVED: "Approved",
  CHANGES_REQUESTED: "Changes",
  REVIEW_REQUIRED: "Needs review",
};

/** Review result per reviewer. `null` means review requested (including re-requests). */
export const REVIEWER_STATE_LABEL: Record<string, string> = {
  APPROVED: "Approved",
  CHANGES_REQUESTED: "Changes requested",
  COMMENTED: "Commented",
  DISMISSED: "Dismissed",
};

export function personChips(people: readonly Person[]): Chip[] {
  return people.map((person) => ({
    key: person.login,
    name: person.login,
    node: <Avatar login={person.login} url={person.avatarUrl} />,
  }));
}

export function reviewerChips(reviewers: readonly Reviewer[]): Chip[] {
  return reviewers.map((reviewer) => {
    const stateLabel = reviewer.state
      ? (REVIEWER_STATE_LABEL[reviewer.state] ?? reviewer.state)
      : "Review requested";
    const name = `${reviewer.name} (${stateLabel})`;
    const className = reviewer.state
      ? `review-${reviewer.state.toLowerCase()}`
      : "review-requested";
    return {
      key: reviewer.name,
      name,
      node: (
        <Avatar
          login={reviewer.name}
          url={reviewer.avatarUrl}
          title={name}
          className={`reviewer ${className}`}
        />
      ),
    };
  });
}

/**
 * Chips for the "Linked" column. The counterpart is a PR in the issue list, or an issue in the PR list.
 * Clicking opens the counterpart, not the row: a span receives the click and stops it from reaching the row.
 */
export function linkedChips(item: Item, onOpenLinked: (url: string) => void): Chip[] {
  return item.linked.map((linked) => {
    const title = linkedTitle(linked, item.repository);
    const tone = linkedTone(linked, !item.isPullRequest);
    return {
      key: linked.url,
      name: title,
      node: (
        <span
          className={`badge linked linked-${tone}`}
          title={title}
          onClick={(event) => {
            event.stopPropagation();
            onOpenLinked(linked.url);
          }}
        >
          {linkedRef(linked, item.repository)}
        </span>
      ),
    };
  });
}

/** Names of the projects the issue belongs to, for the "Project" column. */
export function projectChips(item: Item): Chip[] {
  return item.projects.map((project) => ({
    key: project.url,
    name: project.title,
    node: (
      <span className="badge project" title={project.title}>
        {project.title}
      </span>
    ),
  }));
}

/** Chips for the "Status" column (draft, review state). */
export function statusChips(item: Item): Chip[] {
  const chips: Chip[] = [];
  if (item.isDraft) {
    chips.push({ key: "draft", name: "Draft", node: <span className="badge">Draft</span> });
  }
  if (item.reviewDecision) {
    const name = REVIEW_LABEL[item.reviewDecision] ?? item.reviewDecision;
    chips.push({
      key: "review",
      name,
      node: (
        <span className={`badge review-${item.reviewDecision.toLowerCase()}`} title={name}>
          {REVIEW_SHORT_LABEL[item.reviewDecision] ?? name}
        </span>
      ),
    });
  }
  return chips;
}

/** CI status chip for the "Checks" column. Empty for PRs without CI and for issues. */
export function checksChips(item: Item): Chip[] {
  const checks = checksInfo(item.checks);
  if (!checks) return [];
  return [
    {
      key: "checks",
      name: checks.title,
      node: (
        <span className={`badge checks-${checks.tone}`} title={checks.title}>
          {checks.label}
        </span>
      ),
    },
  ];
}

/** Whether there is anything for the "Status" column (config file tags are shown before the title, so they don't count). */
export function hasStatus(item: Item): boolean {
  return item.isDraft || item.reviewDecision !== null;
}

/**
 * One row of the list. Columns follow the same grid definition as ListHeader (the parent's `--grid-columns`).
 * `columns` are the visible columns (matching ListHeader's columns).
 * Memoized so that moving the selection redraws only the two rows that change, even in a list of 1,000.
 * The callbacks and `columns` passed in must therefore stay the same between renders.
 */
export const ItemRow = memo(function ItemRow({
  item,
  index,
  selected,
  tabbable,
  columns,
  now,
  onSelect,
  onOpen,
  onOpenLinked,
  onEdit,
  onHoverCell,
  editingField = null,
  edgeColumn = null,
  edgeHidden = false,
  wrapLabels = false,
  showRepo = false,
  tagSlot = false,
}: {
  item: Item;
  index: number;
  selected: boolean;
  /** Whether this row is a Tab stop. Only one row in the list (the selected one, or the first) (roving tabindex). */
  tabbable: boolean;
  columns: readonly ColumnId[];
  now: Date;
  /** Also select on focus via Tab etc., so it looks the same as the row Enter opens. */
  onSelect: (item: Item) => void;
  onOpen: (item: Item) => void;
  /** When a chip in the "Linked" column is clicked. `url` is the linked item's URL. */
  onOpenLinked: (item: Item, url: string) => void;
  /** When a cell that can be changed is clicked. `anchor` is the cell. */
  onEdit: (item: Item, field: EditField, anchor: HTMLElement) => void;
  /** When the pointer enters a cell that can be changed (`field`), or leaves it (`null`). */
  onHoverCell: (item: Item, field: EditField | null) => void;
  /** The field of this row whose editor is open. */
  editingField?: EditField | null;
  /** Column partially visible at the right edge. Fits its content to the visible width (hidden if `edgeHidden`). */
  edgeColumn?: ColumnId | null;
  edgeHidden?: boolean;
  /** Whether to wrap and show all labels instead of collapsing into "+N" (title wrapping is CSS-only). */
  wrapLabels?: boolean;
  /** Whether to show the repository name before the title (when the list spans multiple repositories, to tell their rows apart). */
  showRepo?: boolean;
  /**
   * Whether to reserve a fixed-width tag slot (CSS `--tag-slot`) before the title. True when any row in the list has a tag.
   * Rows without tags also reserve the space, so titles start at the same position on every row.
   */
  tagSlot?: boolean;
}) {
  const edge = (id: ColumnId) =>
    id === edgeColumn ? (edgeHidden ? " edge-hidden" : " edge-clip") : "";
  /** Column alignment class (looked up from the column definition, same as the header). */
  const align = (id: ColumnId) => ` align-${columnAlign(id)}`;
  /** A cell that opens its editor when clicked, or a plain cell (clicking opens the row) if it can't be changed. Mouse only. */
  const editable = (id: ColumnId, className: string, content: ReactNode) => {
    const field = editableField(item, id);
    if (field === null) return <span className={className}>{content}</span>;
    return (
      <button
        type="button"
        tabIndex={-1}
        className={`${className} cell-edit`}
        data-field={field}
        aria-label={`Change ${FIELD_NOUN[field]} of #${item.number}`}
        aria-haspopup="dialog"
        aria-expanded={editingField === field}
        onPointerEnter={() => onHoverCell(item, field)}
        onPointerLeave={() => onHoverCell(item, null)}
        onClick={(event) => {
          event.stopPropagation();
          onEdit(item, field, event.currentTarget);
        }}
      >
        {content}
      </button>
    );
  };
  const cell = (id: ColumnId) => {
    switch (id) {
      case "number":
        return <span className={`cell cell-number${align(id)}${edge(id)}`}>#{item.number}</span>;
      case "status":
        return (
          <span className={`cell cell-chips${edge(id)}`}>
            <ChipOverflow chips={statusChips(item)} />
          </span>
        );
      case "checks":
        return (
          <span className={`cell cell-chips${align(id)}${edge(id)}`}>
            <ChipOverflow chips={checksChips(item)} />
          </span>
        );
      case "title":
        return (
          <span className={`cell cell-title${edge(id)}`}>
            {/* Repository name while searching by number (to tell apart the same number in different repositories). */}
            {showRepo && <span className="title-repo">{repoName(item.repository)}</span>}
            {/* Config file tags (attribute labels) go before the title so they read together with what the row is. */}
            {tagSlot && (
              <span className="title-tags">
                {item.tags.map((tag) => (
                  <span key={tag} className="badge tag" title={`Tag from your config: ${tag}`}>
                    {tag}
                  </span>
                ))}
              </span>
            )}
            <span className="title-text">{item.title}</span>
          </span>
        );
      case "labels":
        return editable(
          id,
          `cell cell-chips${edge(id)}`,
          <LabelList labels={item.labels} wrap={wrapLabels} />,
        );
      case "linked":
        return (
          <span className={`cell cell-chips${align(id)}${edge(id)}`}>
            <ChipOverflow chips={linkedChips(item, (url) => onOpenLinked(item, url))} />
          </span>
        );
      case "author":
        return (
          <span className={`cell cell-chips cell-avatars${align(id)}${edge(id)}`}>
            {/* Deleted users are shown as ghost, as on GitHub. */}
            <Avatar login={item.author?.login ?? "ghost"} url={item.author?.avatarUrl ?? null} />
          </span>
        );
      case "assignees":
        return editable(
          id,
          `cell cell-chips cell-avatars${align(id)}${edge(id)}`,
          <ChipOverflow chips={personChips(item.assignees)} />,
        );
      case "reviewers":
        return (
          <span className={`cell cell-chips cell-avatars${align(id)}${edge(id)}`}>
            <ChipOverflow chips={reviewerChips(item.reviewers)} />
          </span>
        );
      case "milestone":
        return (
          <span
            className={`cell cell-text${align(id)}${edge(id)}`}
            title={item.milestone ?? undefined}
          >
            {item.milestone ?? ""}
          </span>
        );
      case "project":
        return editable(
          id,
          `cell cell-chips${align(id)}${edge(id)}`,
          <ChipOverflow chips={projectChips(item)} />,
        );
      case "branch": {
        const branch = item.baseRef && item.headRef ? `${item.baseRef} ← ${item.headRef}` : "";
        return (
          <span className={`cell cell-text cell-branch${edge(id)}`} title={branch || undefined}>
            {branch}
          </span>
        );
      }
      case "changes":
        return (
          <span
            className={`cell cell-changes${align(id)}${edge(id)}`}
            aria-label={`${item.additions ?? 0} lines added, ${item.deletions ?? 0} lines deleted`}
          >
            {item.additions !== null && <span className="additions">+{item.additions}</span>}{" "}
            {item.deletions !== null && <span className="deletions">−{item.deletions}</span>}
          </span>
        );
      case "comments":
        return (
          <span
            className={`cell cell-comments${align(id)}${edge(id)}`}
            aria-label={`${item.commentCount} ${item.commentCount === 1 ? "comment" : "comments"}`}
          >
            {item.commentCount > 0 && (
              <>
                <CommentIcon /> {item.commentCount}
              </>
            )}
          </span>
        );
      case "created":
        return (
          <time
            className={`cell cell-time cell-created${align(id)}${edge(id)}`}
            dateTime={item.createdAt}
          >
            {relativeTime(item.createdAt, now)}
          </time>
        );
      case "updated":
        return (
          <time
            className={`cell cell-time cell-updated${align(id)}${edge(id)}`}
            dateTime={item.updatedAt}
          >
            {/* When pinned right, the cell draws a fade over columns hidden to its left, so text clipping happens inside. */}
            <span className="cell-clip">{relativeTime(item.updatedAt, now)}</span>
          </time>
        );
    }
  };

  return (
    <li data-index={index}>
      {/* Not a button, since cells that can be changed are buttons. Enter is handled window-wide (useKeyboard). */}
      <div
        role="group"
        aria-label={`#${item.number} ${item.title}`}
        className={`row${selected ? " selected" : ""}`}
        data-id={item.id}
        tabIndex={tabbable ? 0 : -1}
        aria-current={selected ? "true" : undefined}
        onFocus={() => onSelect(item)}
        onClick={() => onOpen(item)}
        onKeyDown={(event) => {
          if (event.key !== " " || event.target !== event.currentTarget) return;
          event.preventDefault();
          if (!event.repeat) onOpen(item);
        }}
        title={item.url}
      >
        {columns.map((id) => (
          <Fragment key={id}>{cell(id)}</Fragment>
        ))}
      </div>
    </li>
  );
});
