//! Gets a token with `gh auth token` and keeps it in memory only.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;

use crate::error::AppError;

/// GUI apps don't inherit the shell's PATH, so `gh` is looked up via the config file's `ghPath`, then these paths in order.
const GH_CANDIDATES: [&str; 2] = ["/opt/homebrew/bin/gh", "/usr/local/bin/gh"];

/// Returns the first existing path among the candidates (`configured`, then `GH_CANDIDATES`).
fn resolve_gh_path(configured: Option<&str>, exists: impl Fn(&Path) -> bool) -> Option<PathBuf> {
    configured
        .into_iter()
        .chain(GH_CANDIDATES)
        .map(PathBuf::from)
        .find(|path| exists(path))
}

/// Runs `gh auth token` to get a token.
fn fetch_token(gh_path: Option<&str>) -> Result<String, AppError> {
    let gh = resolve_gh_path(gh_path, Path::is_file).ok_or(AppError::GhNotFound)?;
    let output = Command::new(&gh)
        .args(["auth", "token"])
        .output()
        .map_err(|e| AppError::Unexpected(format!("Cannot run {}: {e}", gh.display())))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(AppError::NotLoggedIn(stderr));
    }

    let token = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if token.is_empty() {
        return Err(AppError::NotLoggedIn("Token is empty".into()));
    }
    Ok(token)
}

/// Where the token lives. Never written to disk or exposed to the frontend.
#[derive(Default)]
pub struct TokenStore {
    token: Mutex<Option<String>>,
}

impl TokenStore {
    /// Returns the held token, or gets one with `gh auth token` if there is none. `gh_path` is the config file's `ghPath`.
    pub fn get(&self, gh_path: Option<&str>) -> Result<String, AppError> {
        let mut guard = self.lock()?;
        if let Some(token) = guard.as_ref() {
            return Ok(token.clone());
        }
        let token = fetch_token(gh_path)?;
        *guard = Some(token.clone());
        Ok(token)
    }

    /// Discards the held token (when the API returns 401, so it gets fetched again).
    pub fn invalidate(&self) -> Result<(), AppError> {
        *self.lock()? = None;
        Ok(())
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, Option<String>>, AppError> {
        self.token
            .lock()
            .map_err(|_| AppError::Unexpected("Failed to lock the token".into()))
    }
}

/// Calls GitHub with a token from `get`. If the API returns 401 or the token lacks the `project` scope, discards the token,
/// gets a new one and retries once. If the scope is still missing, the token is discarded so that the next call uses one
/// refreshed in the meantime. `call` runs again as a whole, so it must not contain a step that can't be repeated.
pub async fn with_token<T, G, GFut, F, Fut>(
    get: G,
    invalidate: impl Fn() -> Result<(), AppError>,
    call: F,
) -> Result<T, AppError>
where
    G: Fn() -> GFut,
    GFut: Future<Output = Result<String, AppError>>,
    F: Fn(String) -> Fut,
    Fut: Future<Output = Result<T, AppError>>,
{
    match call(get().await?).await {
        Err(AppError::NotLoggedIn(_) | AppError::MissingProjectScope) => {
            invalidate()?;
            let result = call(get().await?).await;
            if matches!(result, Err(AppError::MissingProjectScope)) {
                invalidate()?;
            }
            result
        }
        result => result,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefers_configured_path() {
        let found = resolve_gh_path(Some("/my/gh"), |_| true);
        assert_eq!(found, Some(PathBuf::from("/my/gh")));
    }

    #[test]
    fn falls_back_to_homebrew_paths() {
        let found = resolve_gh_path(Some("/missing/gh"), |p| p == Path::new("/usr/local/bin/gh"));
        assert_eq!(found, Some(PathBuf::from("/usr/local/bin/gh")));
        let found = resolve_gh_path(None, |p| p != Path::new("/missing/gh"));
        assert_eq!(found, Some(PathBuf::from("/opt/homebrew/bin/gh")));
    }

    #[test]
    fn returns_none_when_nothing_exists() {
        assert_eq!(resolve_gh_path(Some("/my/gh"), |_| false), None);
    }
}
