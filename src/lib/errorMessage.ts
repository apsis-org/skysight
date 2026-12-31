import type { AppError } from "../bindings";

/** Turns an error into a message for the UI. */
export function errorMessage(error: AppError): string {
  switch (error.kind) {
    case "ghNotFound":
      return "GitHub CLI was not found. Install gh, or set ghPath in the config file to its path.";
    case "notLoggedIn":
      return `GitHub CLI is not logged in. Run gh auth login in a terminal. (${error.message})`;
    case "network":
      return `Offline. Showing the latest results; Skysight refetches when the connection is back. (${error.message})`;
    case "query":
      return `Search query error: ${error.message}`;
    case "config":
      return `Config file error: ${error.message}`;
    case "sectionNotFound":
      return `Nothing is set up for ${error.message}. The config file may have changed.`;
    case "edit":
      return error.message;
    case "createIssue":
      return `Could not create the issue: ${error.message}`;
    case "maybeCreated":
      return `The issue may have been created already. Check GitHub before you try again. (${error.message})`;
    case "actionRefused":
      return `GitHub didn't accept this: ${error.message}`;
    case "maybeCommented":
      return `The comment may have been posted already. Check the conversation before you send it again. (${error.message})`;
    case "outcomeUnknown":
      return `GitHub didn't confirm this, and the result could not be read afterwards. Check the state on GitHub before you try again. (${error.message})`;
    case "unchanged":
      return `GitHub didn't confirm this, and it may still go through. ${error.message}`;
    case "bodyChanged":
      return "The description was changed on GitHub after you started editing, so yours was not saved.";
    case "missingProjectScope":
      return "Changing projects needs an extra permission. Run gh auth refresh -s project in a terminal, then try again.";
    case "urlNotAllowed":
      return `This URL cannot be opened: ${error.message}`;
    case "unexpected":
      return `Unexpected error: ${error.message}`;
  }
}

/** Like `errorMessage`, for something read only once and shown with a "Try again" button: it isn't refetched by itself. */
export function loadErrorMessage(error: AppError): string {
  return error.kind === "network"
    ? `Cannot connect to GitHub. Check your connection, then try again. (${error.message})`
    : errorMessage(error);
}
