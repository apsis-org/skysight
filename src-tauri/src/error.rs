use serde::{Deserialize, Serialize};
use specta::Type;

/// Error returned to the frontend. `kind` identifies the type so the frontend can switch what it shows.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error, Serialize, Deserialize, Type)]
#[serde(tag = "kind", content = "message", rename_all = "camelCase")]
pub enum AppError {
    /// The `gh` command was not found.
    #[error("GitHub CLI not found")]
    GhNotFound,
    /// `gh auth token` failed, or the API kept returning 401.
    #[error("Not logged in to GitHub CLI: {0}")]
    NotLoggedIn(String),
    /// Cannot connect to GitHub.
    #[error("Cannot connect to GitHub: {0}")]
    Network(String),
    /// GitHub returned the search query as an error.
    #[error("Search query error: {0}")]
    Query(String),
    /// The config file cannot be read or is malformed.
    #[error("Config file error: {0}")]
    Config(String),
    /// There is no fetch setting for the given tab (account or org), e.g. it disappeared after the config file was reloaded.
    #[error("Nothing is set up to fetch: {0}")]
    SectionNotFound(String),
    /// A change to an issue / PR could not be read or saved.
    #[error("Cannot change the item: {0}")]
    Edit(String),
    /// GitHub refused to create an issue, or could not be reached. Nothing was created.
    #[error("Cannot create the issue: {0}")]
    CreateIssue(String),
    /// Creating an issue was sent, but the reply doesn't tell whether it worked (connection lost, timeout, 5xx, unreadable).
    #[error("The issue may have been created: {0}")]
    MaybeCreated(String),
    /// GitHub refused a comment, merge, close or reopen of an issue / PR, or an edit of its body, or could not be reached.
    /// Nothing was changed.
    #[error("GitHub didn't accept the action: {0}")]
    ActionRefused(String),
    /// A comment was sent, but the reply doesn't tell whether it was posted.
    #[error("The comment may have been posted: {0}")]
    MaybeCommented(String),
    /// A merge, close, reopen or edit of the body was sent, but neither the reply nor what was read afterwards tells whether
    /// it was done.
    #[error("The action may have been carried out: {0}")]
    OutcomeUnknown(String),
    /// A merge, close, reopen or edit of the body was sent without a clear reply, and the issue / PR didn't show the change
    /// when read afterwards. GitHub may still be working on it.
    #[error("The change doesn't show: {0}")]
    Unchanged(String),
    /// The body of an issue / PR was changed on GitHub since the user started editing it. Nothing was saved.
    #[error("The body was changed on GitHub")]
    BodyChanged,
    /// The token lacks the `project` scope, which changing projects needs (`read:project` is not enough).
    #[error("The token lacks the project scope")]
    MissingProjectScope,
    /// Tried to open a URL that is not allowed.
    #[error("URL cannot be opened: {0}")]
    UrlNotAllowed(String),
    /// Anything else.
    #[error("Unexpected error: {0}")]
    Unexpected(String),
}

impl AppError {
    /// Whether an action on an issue / PR may have been carried out, or may still be, despite this error.
    pub fn may_have_changed_item(&self) -> bool {
        matches!(
            self,
            AppError::MaybeCommented(_) | AppError::OutcomeUnknown(_) | AppError::Unchanged(_)
        )
    }

    /// Whether this is an auth or connection error. It happens the same way for every tab, so it is treated as app-wide status rather than per tab.
    pub fn is_connection(&self) -> bool {
        matches!(
            self,
            AppError::GhNotFound | AppError::NotLoggedIn(_) | AppError::Network(_)
        )
    }
}
