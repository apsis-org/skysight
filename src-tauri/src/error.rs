use serde::Serialize;
use specta::Type;

/// Error returned to the frontend. `kind` identifies the type so the frontend can switch what it shows.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error, Serialize, Type)]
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
    #[error("No repositories selected to fetch: {0}")]
    SectionNotFound(String),
    /// Tried to open a URL that is not allowed.
    #[error("URL cannot be opened: {0}")]
    UrlNotAllowed(String),
    /// Anything else.
    #[error("Unexpected error: {0}")]
    Unexpected(String),
}

impl AppError {
    /// Whether this is an auth or connection error. It happens the same way for every tab, so it is treated as app-wide status rather than per tab.
    pub fn is_connection(&self) -> bool {
        matches!(
            self,
            AppError::GhNotFound | AppError::NotLoggedIn(_) | AppError::Network(_)
        )
    }
}
