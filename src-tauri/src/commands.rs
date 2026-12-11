//! Commands called from the frontend.

use std::sync::Arc;

use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use crate::cache::{SectionData, SectionId};
use crate::config::Selection;
use crate::error::AppError;
use crate::github::{ItemDetail, ItemKind, RepoInfo};
use crate::poller::{Engine, SectionSummary, Status};

/// Only external URLs starting with this prefix are opened.
const ALLOWED_URL_PREFIX: &str = "https://github.com/";

type EngineState<'a> = State<'a, Arc<Engine>>;

/// List of tabs (your account and the orgs you belong to): ID, repositories and filters to fetch, and counts.
#[tauri::command]
#[specta::specta]
pub fn list_sections(engine: EngineState<'_>) -> Result<Vec<SectionSummary>, AppError> {
    engine.list_sections()
}

/// Issue / PR list for a tab. Returns it from the cache if already fetched, otherwise fetches it.
#[tauri::command]
#[specta::specta]
pub async fn get_section(
    app: AppHandle,
    engine: EngineState<'_>,
    id: SectionId,
    kind: ItemKind,
) -> Result<SectionData, AppError> {
    engine.get_section(&app, &id, kind).await
}

/// Refetches the given tab (or all tabs if omitted). Results are notified via `section-updated`.
#[tauri::command]
#[specta::specta]
pub async fn refresh(
    app: AppHandle,
    engine: EngineState<'_>,
    id: Option<SectionId>,
) -> Result<(), AppError> {
    match id {
        Some(id) => engine.refresh_section(&app, &id).await,
        None => {
            engine.refresh_all(&app).await;
            Ok(())
        }
    }
}

/// List of the owner's repositories (shown in the screen for choosing repositories to fetch).
#[tauri::command]
#[specta::specta]
pub async fn list_repos(engine: EngineState<'_>, owner: String) -> Result<Vec<RepoInfo>, AppError> {
    engine.list_repos(&owner).await
}

/// Body and comments of one issue / PR (shown in the detail panel). `id` is the row's `id` in the list (GraphQL node ID).
#[tauri::command]
#[specta::specta]
pub async fn get_item_detail(engine: EngineState<'_>, id: String) -> Result<ItemDetail, AppError> {
    engine.item_detail(&id).await
}

/// Saves the repositories and filters to fetch to the config file and starts fetching that tab (`None` stops fetching).
/// Returns without waiting for the fetch to finish; results are notified via `section-updated`.
#[tauri::command]
#[specta::specta]
pub fn save_selection(
    app: AppHandle,
    engine: EngineState<'_>,
    owner: String,
    selection: Option<Selection>,
) -> Result<(), AppError> {
    let fetch = selection.is_some();
    engine.save_selection(&app, &owner, selection)?;
    if fetch {
        let engine = Arc::clone(&engine);
        tauri::async_runtime::spawn(async move {
            let _ = engine.refresh_section(&app, &owner).await;
        });
    }
    Ok(())
}

/// Toggles whether a tab is shown and saves it to the config file. Hidden tabs are not fetched.
/// If a tab shown again has repositories selected, starts fetching it right away (results are notified via `section-updated`).
#[tauri::command]
#[specta::specta]
pub fn set_hidden(
    app: AppHandle,
    engine: EngineState<'_>,
    owner: String,
    hidden: bool,
) -> Result<(), AppError> {
    engine.set_hidden(&app, &owner, hidden)?;
    if !hidden {
        let engine = Arc::clone(&engine);
        tauri::async_runtime::spawn(async move {
            // For a tab with no repositories selected, this only errors because there is nothing to fetch, so ignore it.
            let _ = engine.refresh_section(&app, &owner).await;
        });
    }
    Ok(())
}

/// Changes the auto-refresh interval (minutes) and saves it to the config file. Only values in `POLL_INTERVAL_CHOICES` are allowed.
/// The new interval takes effect immediately, without waiting for the next fetch (status is notified via `status-changed`).
#[tauri::command]
#[specta::specta]
pub fn set_poll_interval(
    app: AppHandle,
    engine: EngineState<'_>,
    minutes: u32,
) -> Result<(), AppError> {
    engine.set_poll_interval(&app, minutes)
}

/// Auth status, last updated time, remaining rate limit, and error.
#[tauri::command]
#[specta::specta]
pub fn get_status(engine: EngineState<'_>) -> Result<Status, AppError> {
    engine.status()
}

fn is_allowed_url(url: &str) -> bool {
    url.starts_with(ALLOWED_URL_PREFIX) && !url.chars().any(char::is_whitespace)
}

/// Opens a URL in the default browser. Only github.com URLs are allowed.
#[tauri::command]
#[specta::specta]
pub fn open_url(app: AppHandle, url: String) -> Result<(), AppError> {
    if !is_allowed_url(&url) {
        return Err(AppError::UrlNotAllowed(url));
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| AppError::Unexpected(e.to_string()))
}

/// Restarts the app to switch to the update installed in the background (`Status::update_ready`).
#[tauri::command]
#[specta::specta]
pub fn restart_app(app: AppHandle) {
    app.request_restart();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_only_github_urls() {
        assert!(is_allowed_url(
            "https://github.com/apsis-org/skysight/issues/1"
        ));
        assert!(!is_allowed_url("http://github.com/apsis-org/skysight"));
        assert!(!is_allowed_url("https://github.com.example.com/x"));
        assert!(!is_allowed_url("https://example.com/?https://github.com/"));
        assert!(!is_allowed_url("file:///etc/passwd"));
        assert!(!is_allowed_url("https://github.com/x y"));
    }
}
