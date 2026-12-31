//! Commands called from the frontend.

use std::sync::Arc;

use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use crate::body_edit::BodyEdit;
use crate::cache::SectionId;
use crate::config::{Selection, View};
use crate::create::{CreatedIssue, NewIssue};
use crate::edit::{Delta, EditChoice, EditField, EditTarget};
use crate::error::AppError;
use crate::github::{
    IssueCandidate, IssueStatus, ItemBody, ItemDetail, ItemKind, PrStatus, RepoInfo,
};
use crate::issue_action::{IssueAction, IssueActionResult};
use crate::poller::{Engine, SectionData, SectionSummary, Status};
use crate::pr_action::{PrAction, PrActionResult};
use crate::restart;
use crate::view::FilterChoices;

/// Only external URLs starting with this prefix are opened.
const ALLOWED_URL_PREFIX: &str = "https://github.com/";

type EngineState<'a> = State<'a, Arc<Engine>>;

/// List of tabs (your account and the orgs you belong to): ID, and its views with their counts.
#[tauri::command]
#[specta::specta]
pub fn list_sections(engine: EngineState<'_>) -> Result<Vec<SectionSummary>, AppError> {
    engine.list_sections()
}

/// Issue / PR list of a view. Built from the cache if its searches were already fetched, otherwise fetches them.
#[tauri::command]
#[specta::specta]
pub async fn get_section(
    app: AppHandle,
    engine: EngineState<'_>,
    id: SectionId,
    kind: ItemKind,
    view: String,
) -> Result<SectionData, AppError> {
    engine.get_section(&app, &id, kind, &view).await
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

/// List of the owner's repositories (shown where repositories to fetch, or the one to create an issue in, are chosen).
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

/// Renders Markdown to HTML as GitHub shows it (preview of a body or comment being written). `repository` (`owner/name`)
/// is where references like `#123` point to; without it they aren't linked.
#[tauri::command]
#[specta::specta]
pub async fn render_markdown(
    engine: EngineState<'_>,
    text: String,
    repository: Option<String>,
) -> Result<String, AppError> {
    engine.render_markdown(&text, repository.as_deref()).await
}

/// Current state of a PR and what you can do with it. `id` is the row's `id` in the list (GraphQL node ID).
#[tauri::command]
#[specta::specta]
pub async fn get_pr_status(engine: EngineState<'_>, id: String) -> Result<PrStatus, AppError> {
    engine.status_of(&id).await
}

/// Comments on, merges, closes or reopens a PR. `owner` is the tab whose PR lists are then refetched until they show the
/// change (notified via `section-updated`). Returns the PR's status after the change, and the comment if one was posted.
#[tauri::command]
#[specta::specta]
pub async fn run_pr_action(
    app: AppHandle,
    engine: EngineState<'_>,
    owner: SectionId,
    id: String,
    action: PrAction,
) -> Result<PrActionResult, AppError> {
    let done = engine.run_action(&app, owner, id, &action).await?;
    Ok(done.into())
}

/// Current state of an issue and what you can do with it. `id` is the row's `id` in the list (GraphQL node ID).
#[tauri::command]
#[specta::specta]
pub async fn get_issue_status(
    engine: EngineState<'_>,
    id: String,
) -> Result<IssueStatus, AppError> {
    engine.status_of(&id).await
}

/// Comments on, closes or reopens an issue. `owner` is the tab whose issue lists are then refetched until they show the
/// change (notified via `section-updated`). Returns the issue's status after the change, and the comment if one was posted.
#[tauri::command]
#[specta::specta]
pub async fn run_issue_action(
    app: AppHandle,
    engine: EngineState<'_>,
    owner: SectionId,
    id: String,
    action: IssueAction,
) -> Result<IssueActionResult, AppError> {
    let done = engine.run_action(&app, owner, id, &action).await?;
    Ok(done.into())
}

/// Saves the body of an issue / PR, unless it was changed on GitHub since the user started editing it (`bodyChanged`).
/// `owner` is the tab whose lists of this `kind` are then refetched until they show the change (notified via
/// `section-updated`). Returns the body as saved, or `null` if it was saved but could not be read afterwards.
#[tauri::command]
#[specta::specta]
pub async fn update_body(
    app: AppHandle,
    engine: EngineState<'_>,
    owner: SectionId,
    kind: ItemKind,
    id: String,
    edit: BodyEdit,
) -> Result<Option<ItemBody>, AppError> {
    engine.update_body(&app, owner, kind, id, &edit).await
}

/// Issues of the repository (`owner/name`) that the issue `id` can be closed as a duplicate of, open or closed: those whose
/// titles have the words in `text` or that have it as their number, or the latest updated ones if it is blank.
#[tauri::command]
#[specta::specta]
pub async fn find_duplicate_candidates(
    engine: EngineState<'_>,
    id: String,
    repository: String,
    text: String,
) -> Result<Vec<IssueCandidate>, AppError> {
    engine.duplicate_candidates(&id, &repository, &text).await
}

/// Fetches the searches that have no result yet, without waiting for them to finish.
fn fetch_missing(app: AppHandle, engine: &Arc<Engine>) {
    let engine = Arc::clone(engine);
    tauri::async_runtime::spawn(async move { engine.fetch_missing(&app).await });
}

/// Sets up a tab that has no views yet: makes its first issue view and PR view from the chosen repositories and filters,
/// saves them to the config file, and starts fetching. Results are notified via `section-updated`.
#[tauri::command]
#[specta::specta]
pub fn set_up_owner(
    app: AppHandle,
    engine: EngineState<'_>,
    owner: String,
    selection: Selection,
) -> Result<(), AppError> {
    engine.set_up_owner(&app, &owner, &selection)?;
    fetch_missing(app, &engine);
    Ok(())
}

/// Saves a view to the config file. `original` is the current name of the view to change; `None` adds a new one.
/// Only searches that no other view has fetched yet are sent to GitHub. Results are notified via `section-updated`.
#[tauri::command]
#[specta::specta]
pub fn save_view(
    app: AppHandle,
    engine: EngineState<'_>,
    owner: String,
    kind: ItemKind,
    original: Option<String>,
    view: View,
) -> Result<(), AppError> {
    engine.save_view(&app, &owner, kind, original.as_deref(), view)?;
    fetch_missing(app, &engine);
    Ok(())
}

/// Deletes a view from the config file.
#[tauri::command]
#[specta::specta]
pub fn delete_view(
    app: AppHandle,
    engine: EngineState<'_>,
    owner: String,
    kind: ItemKind,
    name: String,
) -> Result<(), AppError> {
    engine.delete_view(&app, &owner, kind, &name)
}

/// Labels, people and projects offered in the view editor, collected from what has been fetched for the tab so far.
#[tauri::command]
#[specta::specta]
pub fn get_filter_choices(
    engine: EngineState<'_>,
    owner: String,
    kind: ItemKind,
) -> Result<FilterChoices, AppError> {
    engine.filter_choices(&owner, kind)
}

/// Toggles whether a tab is shown and saves it to the config file. Hidden tabs are not fetched.
/// If a tab shown again has views, starts fetching it right away (results are notified via `section-updated`).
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
        fetch_missing(app, &engine);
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

/// Labels, people or projects that can be chosen for an issue / PR, and which of them it has now.
/// `id` is the row's `id` in the list (GraphQL node ID).
#[tauri::command]
#[specta::specta]
pub async fn get_edit_choices(
    engine: EngineState<'_>,
    id: String,
    field: EditField,
) -> Result<Vec<EditChoice>, AppError> {
    engine.edit_choices(&id, field).await
}

/// Changes the labels, assignees or projects of an issue / PR. Returns right away with the ID to pass to `undo_edit`
/// (`null` if there is nothing to undo). Progress is notified via `section-updated`, and failure via `edit-failed`.
#[tauri::command]
#[specta::specta]
pub fn edit_item(
    app: AppHandle,
    engine: EngineState<'_>,
    target: EditTarget,
    field: EditField,
    delta: Delta,
) -> Result<Option<u32>, AppError> {
    engine.edit_item(&app, target, field, delta)
}

/// Undoes a change made with `edit_item`. Returns `true` if the item had already been removed from a project,
/// so it is added back without its Status and other fields there.
#[tauri::command]
#[specta::specta]
pub fn undo_edit(app: AppHandle, engine: EngineState<'_>, change: u32) -> Result<bool, AppError> {
    engine.undo_edit(&app, change)
}

/// Labels, people or projects that can be chosen for a new issue in a repository (`repository_id` is `RepoInfo::id`).
#[tauri::command]
#[specta::specta]
pub async fn get_new_issue_choices(
    engine: EngineState<'_>,
    repository_id: String,
    field: EditField,
) -> Result<Vec<EditChoice>, AppError> {
    engine.new_issue_choices(&repository_id, field).await
}

/// Creates an issue and shows it right away in the lists it belongs to (notified via `section-updated`). `owner` is the tab
/// whose issue lists are then refetched until GitHub's search finds it. If only adding it to projects failed, succeeds with
/// `projectError` set.
#[tauri::command]
#[specta::specta]
pub async fn create_issue(
    app: AppHandle,
    engine: EngineState<'_>,
    owner: SectionId,
    issue: NewIssue,
) -> Result<CreatedIssue, AppError> {
    engine.create_issue(&app, owner, &issue).await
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
    restart::restart(&app);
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
