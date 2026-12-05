import { useState } from "react";

/**
 * Person avatar (author, assignee, reviewer). Shows `title` (login by default) on hover.
 * Images load only from `avatars.githubusercontent.com`, as allowed by the CSP.
 * Falls back to the name's initial when there is no URL or it fails to load.
 */
export function Avatar({
  login,
  url,
  title,
  className,
}: {
  login: string;
  url: string | null;
  title?: string;
  className?: string;
}) {
  // Remember the failed URL so a new URL is tried again.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const label = title ?? login;
  const classes = `avatar${className ? ` ${className}` : ""}`;

  if (!url || failedUrl === url) {
    return (
      <span className={`${classes} avatar-fallback`} role="img" aria-label={label} title={label}>
        {login.slice(0, 1).toUpperCase()}
      </span>
    );
  }
  return (
    <img
      className={classes}
      src={url}
      alt={label}
      title={label}
      width={20}
      height={20}
      loading="lazy"
      // Don't send the referrer to GitHub when fetching the image.
      referrerPolicy="no-referrer"
      onError={() => setFailedUrl(url)}
    />
  );
}
