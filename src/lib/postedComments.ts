import type { Comment_Serialize as Comment } from "../bindings";

/**
 * Comments posted here that the conversation read from GitHub doesn't have yet, per issue / PR (memory only). A read right after
 * posting may not include them.
 */
const posted = new Map<string, readonly Comment[]>();

/** Show a comment that was just posted without waiting for the conversation to be read again. */
export function addPostedComment(id: string, comment: Comment): void {
  posted.set(id, [...getPostedComments(id), comment]);
}

/** Comments to show after those read from GitHub (oldest first). */
export function getPostedComments(id: string): readonly Comment[] {
  return posted.get(id) ?? [];
}

/**
 * Forget the comments that the conversation just read has. Also those older than its latest entry: it was read after they
 * were posted, so they were deleted, or are among the earlier entries that aren't fetched.
 */
export function settlePostedComments(id: string, conversation: readonly Comment[]): void {
  const urls = new Set(conversation.map((comment) => comment.url));
  const missing = getPostedComments(id).filter(
    ({ url, createdAt }) =>
      !urls.has(url) && conversation.every((comment) => comment.createdAt <= createdAt),
  );
  if (missing.length > 0) posted.set(id, missing);
  else posted.delete(id);
}
