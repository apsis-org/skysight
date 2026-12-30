import { type MouseEvent, useMemo } from "react";
import { sanitizeHtml } from "../lib/html";

/** Body / comment HTML rendered by GitHub. `empty` is shown when there is nothing in it. */
export function Markdown({
  html,
  empty = "No description provided.",
}: {
  html: string;
  empty?: string;
}) {
  const safe = useMemo(() => sanitizeHtml(html), [html]);
  if (!safe.trim()) return <p className="detail-empty-body">{empty}</p>;
  return <div className="markdown" dangerouslySetInnerHTML={{ __html: safe }} />;
}

/**
 * Handles a click that may be on a link. Prevents navigating to the target, and opens only github.com links.
 * `scope` is where the target of a link to a heading is looked for.
 */
export function followMarkdownLink(
  event: MouseEvent,
  scope: Element | null,
  onOpenUrl: (url: string) => void,
) {
  if (!(event.target instanceof Element)) return;
  const anchor = event.target.closest("a");
  if (!anchor) return;
  event.preventDefault();
  const href = anchor.getAttribute("href") ?? "";
  if (href.startsWith("#")) {
    // Link to a heading within the same body (GitHub prefixes ids with user-content-).
    const id = decodeURIComponent(href.slice(1));
    const target =
      scope?.querySelector(`[id="${CSS.escape(`user-content-${id}`)}"]`) ??
      scope?.querySelector(`[id="${CSS.escape(id)}"]`);
    target?.scrollIntoView({ block: "start" });
    return;
  }
  if (href.startsWith("https://github.com/")) onOpenUrl(href);
}
