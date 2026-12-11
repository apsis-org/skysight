//! Fetching tabs (accounts / orgs), periodic fetching, and config file watching.

use std::collections::HashMap;
use std::future::Future;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use futures::StreamExt;
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::AppHandle;
use tauri_specta::Event;
use tokio::sync::Notify;

use crate::auth::TokenStore;
use crate::cache::{Cache, SectionData, SectionId};
use crate::config::{self, Config, Selection};
use crate::error::AppError;
use crate::github::{self, ItemDetail, ItemKind, RateLimit, RepoInfo, SearchPage, Viewer};

/// How often to check whether a refresh is needed. Waking from sleep is also noticed at this interval.
pub const TICK: Duration = Duration::from_secs(30);
/// How often to check the config file for changes.
const CONFIG_CHECK: Duration = Duration::from_secs(2);
/// Retry interval while offline or not logged in.
const RETRY_INTERVAL: Duration = Duration::from_secs(60);
/// When the remaining rate limit drops below this, the auto-refresh interval is extended.
const LOW_RATE_LIMIT: u32 = 500;
/// Factor by which the auto-refresh interval is multiplied when the remaining rate limit is low.
const SLOW_DOWN_FACTOR: u32 = 3;
/// Number of tabs fetched concurrently.
const CONCURRENCY: usize = 4;

/// A tab's results changed. The frontend refetches with `get_section`.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct SectionUpdated {
    pub section_id: SectionId,
    pub kind: ItemKind,
}

/// The set of tabs changed (config file reloaded, repositories to fetch chosen, or the orgs you belong to became known).
/// The frontend refetches with `list_sections`.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct SectionsChanged;

/// Status such as auth errors, offline, or rate limiting changed. The frontend refetches with `get_status`.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct StatusChanged;

/// App-wide status (return value of `get_status`).
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub config_path: String,
    /// The config file cannot be read or is malformed. The app keeps running with the previous config.
    pub config_error: Option<AppError>,
    /// Auth or connection error (`gh` missing, not logged in, offline).
    pub connection_error: Option<AppError>,
    /// When the last successful fetch happened (UNIX time in milliseconds).
    pub last_fetched_at: Option<f64>,
    /// Rate limit status returned by GitHub on the latest search.
    pub rate_limit: Option<RateLimit>,
    /// Total rate limit points consumed since launch (to check the estimated cost).
    pub total_cost: u32,
    /// Auto-refresh interval from the config file (minutes).
    pub poll_interval_minutes: u32,
    /// Whether the auto-refresh interval is extended because the remaining rate limit is low.
    pub slowed_down: bool,
    /// Version of an update that is installed and takes effect when the app is restarted.
    pub update_ready: Option<String>,
}

/// Summary of a tab (account or org) (return value of `list_sections`).
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SectionSummary {
    /// Login name of the account or org.
    pub id: SectionId,
    pub title: String,
    /// Whether this is your own account.
    pub is_viewer: bool,
    /// Repositories and filters to fetch. `None` if not chosen yet (not fetched).
    pub selection: Option<Selection>,
    /// Tab is hidden (the config file's `hiddenOwners`). Hidden tabs are not fetched.
    pub hidden: bool,
    /// Issue count label. `None` if not fetched yet.
    pub issues_count: Option<String>,
    /// PR count label. `None` if not fetched yet.
    pub prs_count: Option<String>,
    /// Whether the issue or PR query has an error (excluding auth and connection errors).
    pub has_error: bool,
}

fn now() -> SystemTime {
    SystemTime::now()
}

fn millis(time: SystemTime) -> f64 {
    time.duration_since(UNIX_EPOCH)
        .map_or(0.0, |d| d.as_secs_f64() * 1000.0)
}

/// Auto-refresh interval. Shortened while offline or not logged in, and extended when close to the rate limit.
fn effective_interval(
    poll_interval_minutes: u32,
    connection_error: bool,
    slowed_down: bool,
) -> Duration {
    let base = Duration::from_secs(u64::from(poll_interval_minutes) * 60);
    if connection_error {
        RETRY_INTERVAL.min(base)
    } else if slowed_down {
        base * SLOW_DOWN_FACTOR
    } else {
        base
    }
}

/// Whether at least `interval` has passed since the last fetch. Compares wall-clock time, so time spent asleep counts too.
/// Also refetches if the clock went backwards.
pub fn is_due(last: Option<SystemTime>, now: SystemTime, interval: Duration) -> bool {
    match last {
        None => true,
        Some(last) => now
            .duration_since(last)
            .map_or(true, |elapsed| elapsed >= interval),
    }
}

/// Tab order. Your own account first, then the orgs you belong to and the owners in the config file, by name.
/// If your own account is not known yet (e.g. offline), only the owners in the config file are listed, by name.
fn tab_order(viewer: Option<&Viewer>, configured: &[String]) -> Vec<(String, bool)> {
    let mut others: Vec<String> = Vec::new();
    let viewer_login = viewer.map(|v| v.login.as_str());
    let candidates = viewer
        .map(|v| v.organizations.as_slice())
        .unwrap_or_default()
        .iter()
        .chain(configured);
    for owner in candidates {
        let duplicate = viewer_login.is_some_and(|login| login.eq_ignore_ascii_case(owner))
            || others.iter().any(|o| o.eq_ignore_ascii_case(owner));
        if !duplicate {
            others.push(owner.clone());
        }
    }
    others.sort_by_key(|o| o.to_lowercase());

    viewer_login
        .map(|login| (login.to_string(), true))
        .into_iter()
        .chain(others.into_iter().map(|o| (o, false)))
        .collect()
}

/// Fetch lock per tab and kind.
type FetchLock = Arc<tokio::sync::Mutex<()>>;

struct ConfigState {
    config: Config,
    /// Modification time of the config file when it was last read.
    modified: Option<SystemTime>,
    /// Incremented each time the config is reloaded, so results fetched with an old config during a reload are discarded.
    generation: u64,
}

pub struct Engine {
    tokens: Arc<TokenStore>,
    client: reqwest::Client,
    config_path: PathBuf,
    config: RwLock<ConfigState>,
    cache: Cache,
    status: Mutex<Status>,
    /// Wakes the periodic fetch loop in the middle of its wait (when the config is reloaded).
    wake: Notify,
    /// When fetching of all tabs last started.
    last_refresh_all: Mutex<Option<SystemTime>>,
    /// Your own account and the orgs you belong to. `None` if not fetched yet.
    viewer: RwLock<Option<Viewer>>,
    /// Locks so the same tab is not fetched concurrently.
    fetch_locks: Mutex<HashMap<(SectionId, ItemKind), FetchLock>>,
}

impl Engine {
    pub fn new() -> Result<Self, AppError> {
        let client = reqwest::Client::builder()
            .user_agent(concat!("skysight/", env!("CARGO_PKG_VERSION")))
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|e| AppError::Unexpected(e.to_string()))?;

        let config_path = config::config_path()?;
        // Start even if the config file can't be read, and show the error in the UI. Once fixed, the watcher reloads it.
        let (config, config_error) =
            match config::gh_dash_path().and_then(|gh| config::load_or_create(&config_path, &gh)) {
                Ok(config) => (config, None),
                Err(e) => (Config::default(), Some(e)),
            };

        let status = Status {
            config_path: config_path.display().to_string(),
            config_error,
            connection_error: None,
            last_fetched_at: None,
            rate_limit: None,
            total_cost: 0,
            poll_interval_minutes: config.poll_interval_minutes,
            slowed_down: false,
            update_ready: None,
        };

        Ok(Self {
            tokens: Arc::new(TokenStore::default()),
            client,
            config: RwLock::new(ConfigState {
                modified: config::modified_at(&config_path),
                config,
                generation: 0,
            }),
            config_path,
            cache: Cache::default(),
            status: Mutex::new(status),
            wake: Notify::new(),
            last_refresh_all: Mutex::new(None),
            viewer: RwLock::new(None),
            fetch_locks: Mutex::new(HashMap::new()),
        })
    }

    // ---- Status ----

    fn read_config<T>(&self, f: impl FnOnce(&ConfigState) -> T) -> Result<T, AppError> {
        let state = self
            .config
            .read()
            .map_err(|_| AppError::Unexpected("Failed to lock the config".into()))?;
        Ok(f(&state))
    }

    pub fn status(&self) -> Result<Status, AppError> {
        self.status
            .lock()
            .map(|s| s.clone())
            .map_err(|_| AppError::Unexpected("Failed to lock the status".into()))
    }

    /// Updates the status and notifies the frontend if it changed.
    fn update_status(&self, app: &AppHandle, f: impl FnOnce(&mut Status)) {
        let changed = {
            let Ok(mut status) = self.status.lock() else {
                return;
            };
            let before = status.clone();
            f(&mut status);
            status.slowed_down = status
                .rate_limit
                .as_ref()
                .is_some_and(|r| r.remaining < LOW_RATE_LIMIT);
            *status != before
        };
        if changed {
            let _ = StatusChanged.emit(app);
        }
    }

    /// Notifies the UI that an update is installed and takes effect when the app is restarted.
    pub fn set_update_ready(&self, app: &AppHandle, version: String) {
        self.update_status(app, |s| s.update_ready = Some(version));
    }

    pub fn list_sections(&self) -> Result<Vec<SectionSummary>, AppError> {
        let viewer = self.viewer.read().ok().and_then(|v| v.clone());
        self.read_config(|state| {
            let configured: Vec<String> = state
                .config
                .owners
                .iter()
                .map(|o| o.owner.clone())
                .collect();
            tab_order(viewer.as_ref(), &configured)
                .into_iter()
                .map(|(owner, is_viewer)| {
                    let selection = state.config.owner(&owner).map(|o| o.selection());
                    let hidden = state.config.is_hidden(&owner);
                    let (issues, prs) = if selection.is_some() && !hidden {
                        (
                            self.cache.summary(&owner, ItemKind::Issues),
                            self.cache.summary(&owner, ItemKind::Prs),
                        )
                    } else {
                        (None, None)
                    };
                    let has_error = [&issues, &prs]
                        .into_iter()
                        .flatten()
                        .any(|(_, error)| error.as_ref().is_some_and(|e| !e.is_connection()));
                    SectionSummary {
                        title: owner.clone(),
                        id: owner,
                        is_viewer,
                        selection,
                        hidden,
                        issues_count: issues.map(|(count, _)| count),
                        prs_count: prs.map(|(count, _)| count),
                        has_error,
                    }
                })
                .collect()
        })
    }

    // ---- Fetching ----

    /// Gets the token. Done on a separate thread so running `gh` doesn't block async work.
    async fn token(&self, gh_path: Option<String>) -> Result<String, AppError> {
        let tokens = Arc::clone(&self.tokens);
        tauri::async_runtime::spawn_blocking(move || tokens.get(gh_path.as_deref()))
            .await
            .map_err(|e| AppError::Unexpected(e.to_string()))?
    }

    /// Calls GitHub. If the API returns 401, refetches the token and retries once.
    async fn with_token<T, F, Fut>(&self, gh_path: Option<String>, call: F) -> Result<T, AppError>
    where
        F: Fn(String) -> Fut,
        Fut: Future<Output = Result<T, AppError>>,
    {
        let token = self.token(gh_path.clone()).await?;
        match call(token).await {
            Err(AppError::NotLoggedIn(_)) => {
                self.tokens.invalidate()?;
                let token = self.token(gh_path).await?;
                call(token).await
            }
            result => result,
        }
    }

    async fn search(
        &self,
        gh_path: Option<String>,
        query: &str,
        first: u32,
        kind: ItemKind,
    ) -> Result<SearchPage, AppError> {
        let client = &self.client;
        self.with_token(gh_path, |token| async move {
            github::search(client, &token, query, first, kind).await
        })
        .await
    }

    fn gh_path(&self) -> Result<Option<String>, AppError> {
        self.read_config(|state| state.config.gh_path.clone())
    }

    /// Fetches your own account and the orgs you belong to if not known yet, and notifies the tab-set change once known.
    /// On failure, tries again on the next periodic fetch (fetch errors surface in the UI through the searches).
    async fn ensure_viewer(&self, app: &AppHandle) {
        if self.viewer.read().is_ok_and(|v| v.is_some()) {
            return;
        }
        let Ok(gh_path) = self.gh_path() else {
            return;
        };
        let client = &self.client;
        let result = self
            .with_token(gh_path, |token| async move {
                github::viewer(client, &token).await
            })
            .await;
        if let Ok(viewer) = result
            && let Ok(mut slot) = self.viewer.write()
        {
            *slot = Some(viewer);
            drop(slot);
            let _ = SectionsChanged.emit(app);
        }
    }

    /// List of the owner's repositories (shown in the screen for choosing repositories to fetch).
    pub async fn list_repos(&self, owner: &str) -> Result<Vec<RepoInfo>, AppError> {
        let gh_path = self.gh_path()?;
        let client = &self.client;
        self.with_token(gh_path, |token| async move {
            github::repositories(client, &token, owner).await
        })
        .await
    }

    /// Body and comments of one issue / PR (shown in the detail panel). Not cached; fetched each time it is opened.
    pub async fn item_detail(&self, id: &str) -> Result<ItemDetail, AppError> {
        let gh_path = self.gh_path()?;
        let client = &self.client;
        self.with_token(gh_path, |token| async move {
            github::item_detail(client, &token, id).await
        })
        .await
    }

    /// Saves the repositories and filters to fetch. `None` stops fetching that tab.
    /// Discards the saved tab's results (the frontend refetches with `get_section`).
    pub fn save_selection(
        &self,
        app: &AppHandle,
        owner: &str,
        selection: Option<Selection>,
    ) -> Result<(), AppError> {
        self.edit_config(app, Some(owner), |config| {
            config.set_selection(owner, selection)
        })
    }

    /// Toggles whether a tab is shown and saves it. Hidden tabs are not fetched either.
    pub fn set_hidden(&self, app: &AppHandle, owner: &str, hidden: bool) -> Result<(), AppError> {
        self.edit_config(app, Some(owner), |config| config.set_hidden(owner, hidden))
    }

    /// Changes the auto-refresh interval and saves it. Restarts the wait with the new interval without waiting for the next fetch.
    pub fn set_poll_interval(&self, app: &AppHandle, minutes: u32) -> Result<(), AppError> {
        self.edit_config(app, None, |config| config.set_poll_interval(minutes))?;
        self.update_status(app, |s| s.poll_interval_minutes = minutes);
        self.wake.notify_one();
        Ok(())
    }

    /// Changes the config from the UI and writes it to the config file. Discards the results of the changed tab (`owner`).
    /// If `owner` is `None` (a setting unrelated to tabs), results are not discarded.
    fn edit_config(
        &self,
        app: &AppHandle,
        owner: Option<&str>,
        edit: impl FnOnce(&mut Config) -> Result<(), AppError>,
    ) -> Result<(), AppError> {
        // While the config file is malformed, don't save: writing it would wipe out what was written by hand.
        if self.status()?.config_error.is_some() {
            return Err(AppError::Config(
                "Fix the config file error, then try again".into(),
            ));
        }
        let mut state = self
            .config
            .write()
            .map_err(|_| AppError::Unexpected("Failed to lock the config".into()))?;
        // Apply the change to a fresh read of the file, so manual edits made before the watcher reloads it are not lost.
        let base = if self.config_path.exists() {
            config::load(&self.config_path)?
        } else {
            state.config.clone()
        };
        let edited_elsewhere = base != state.config;
        let mut next = base;
        edit(&mut next)?;
        config::save(&self.config_path, &next)?;
        state.config = next;
        state.modified = config::modified_at(&self.config_path);
        state.generation += 1;
        drop(state);

        if edited_elsewhere {
            self.cache.clear();
            let _ = self.tokens.invalidate();
        } else if let Some(owner) = owner {
            self.cache.remove(owner);
        } else {
            // Neither the tab list nor the results changed, so don't notify the frontend.
            return Ok(());
        }
        let _ = SectionsChanged.emit(app);
        Ok(())
    }

    fn fetch_lock(&self, key: (SectionId, ItemKind)) -> Result<FetchLock, AppError> {
        let mut locks = self
            .fetch_locks
            .lock()
            .map_err(|_| AppError::Unexpected("Failed to lock the fetch".into()))?;
        Ok(Arc::clone(locks.entry(key).or_default()))
    }

    /// Returns the cached result if any, otherwise fetches it.
    pub async fn get_section(
        &self,
        app: &AppHandle,
        id: &str,
        kind: ItemKind,
    ) -> Result<SectionData, AppError> {
        match self.cache.get(id, kind) {
            Some(data) => Ok(data),
            None => self.fetch_section(app, id, kind, UNIX_EPOCH).await,
        }
    }

    /// Fetches a tab, stores it in the cache, and notifies the frontend if anything changed.
    /// If there is already a result whose fetch started at or after `since`, returns it without refetching (avoids double fetches for concurrent requests).
    async fn fetch_section(
        &self,
        app: &AppHandle,
        id: &str,
        kind: ItemKind,
        since: SystemTime,
    ) -> Result<SectionData, AppError> {
        let lock = self.fetch_lock((id.to_string(), kind))?;
        let _guard = lock.lock().await;
        if let Some(data) = self.cache.get(id, kind)
            && data.fetched_at >= millis(since)
        {
            return Ok(data);
        }

        let (owner, max_items, gh_path, generation) = self
            .read_config(|state| {
                state.config.owner(id).cloned().map(|owner| {
                    (
                        owner,
                        state.config.max_items_per_query,
                        state.config.gh_path.clone(),
                        state.generation,
                    )
                })
            })?
            .ok_or_else(|| AppError::SectionNotFound(id.to_string()))?;

        let started = now();
        let specs = owner.queries(kind);
        let queries: Vec<String> = specs
            .iter()
            .map(|q| github::with_kind(&q.query, kind))
            .collect();
        let results = futures::future::join_all(
            queries
                .iter()
                .map(|q| self.search(gh_path.clone(), q, max_items, kind)),
        )
        .await;

        let mut pages = Vec::new();
        let mut error = None;
        for (spec, result) in specs.iter().zip(results) {
            match result {
                Ok(page) => pages.push((spec.tag.clone(), page)),
                Err(e) => {
                    error.get_or_insert(e);
                }
            }
        }
        if !queries.is_empty() {
            self.record_fetch(app, &pages, error.as_ref(), started);
        }

        let merged = match (pages.is_empty(), &error, self.cache.get(id, kind)) {
            // If every query failed, keep showing the previous results.
            (true, Some(_), Some(previous)) => github::Merged {
                items: previous.items,
                count_label: previous.count_label,
            },
            _ => github::merge(pages),
        };

        let data = SectionData {
            section_id: id.to_string(),
            title: owner.owner,
            kind,
            queries,
            repo_order: owner.repo_order,
            items: merged.items,
            count_label: merged.count_label,
            error,
            fetched_at: millis(started),
        };

        // If the config file was reloaded during the fetch, don't cache results from the old config.
        let current = self.read_config(|state| state.generation)?;
        if current == generation && self.cache.put(data.clone()) {
            let _ = SectionUpdated {
                section_id: id.to_string(),
                kind,
            }
            .emit(app);
        }
        Ok(data)
    }

    /// Applies a fetch result to the app-wide status (connection errors, rate limit).
    fn record_fetch(
        &self,
        app: &AppHandle,
        pages: &[(Option<String>, SearchPage)],
        error: Option<&AppError>,
        started: SystemTime,
    ) {
        self.update_status(app, |status| {
            for (_, page) in pages {
                if let Some(rate_limit) = &page.rate_limit {
                    status.total_cost = status.total_cost.saturating_add(rate_limit.cost);
                    status.rate_limit = Some(rate_limit.clone());
                }
            }
            match error {
                Some(e) if e.is_connection() => status.connection_error = Some(e.clone()),
                // GitHub responded (including query errors), so we are connected.
                _ => status.connection_error = None,
            }
            if !pages.is_empty() {
                status.last_fetched_at = Some(millis(started));
            }
        });
    }

    /// Refetches the issues and PRs of the given tab.
    pub async fn refresh_section(&self, app: &AppHandle, id: &str) -> Result<(), AppError> {
        let started = now();
        let results = futures::future::join_all(
            ItemKind::ALL.map(|kind| self.fetch_section(app, id, kind, started)),
        )
        .await;
        // Fetch errors are stored in each tab's results, so only return the case where the tab has no settings.
        match results.into_iter().find_map(Result::err) {
            Some(e @ AppError::SectionNotFound(_)) => Err(e),
            _ => Ok(()),
        }
    }

    /// Refetches every tab with repositories selected. Also fetches your own account and orgs if not known yet.
    pub async fn refresh_all(&self, app: &AppHandle) {
        let started = now();
        if let Ok(mut last) = self.last_refresh_all.lock() {
            *last = Some(started);
        }
        self.ensure_viewer(app).await;
        // Fetch with the same ID as the UI tab (GitHub's casing), so results map to the tab even if the config file's casing differs.
        let viewer = self.viewer.read().ok().and_then(|v| v.clone());
        let owners: Vec<String> = self
            .read_config(|s| {
                let configured: Vec<String> =
                    s.config.owners.iter().map(|o| o.owner.clone()).collect();
                tab_order(viewer.as_ref(), &configured)
                    .into_iter()
                    .map(|(owner, _)| owner)
                    .filter(|owner| s.config.owner(owner).is_some() && !s.config.is_hidden(owner))
                    .collect()
            })
            .unwrap_or_default();
        let keys: Vec<(String, ItemKind)> = owners
            .into_iter()
            .flat_map(|id| ItemKind::ALL.map(|kind| (id.clone(), kind)))
            .collect();
        futures::stream::iter(keys)
            .map(|(id, kind)| async move { self.fetch_section(app, &id, kind, started).await })
            .buffer_unordered(CONCURRENCY)
            .for_each(|_| async {})
            .await;
    }

    // ---- Loops ----

    fn interval(&self) -> Duration {
        let minutes = self
            .read_config(|s| s.config.poll_interval_minutes)
            .unwrap_or(5);
        let (connection_error, slowed_down) = self
            .status()
            .map(|s| (s.connection_error.is_some(), s.slowed_down))
            .unwrap_or_default();
        effective_interval(minutes, connection_error, slowed_down)
    }

    /// Refetches all tabs at a fixed interval. Closing the window quits the whole app.
    pub async fn run(self: Arc<Self>, app: AppHandle) {
        loop {
            let interval = self.interval();
            let last = self.last_refresh_all.lock().map_or(None, |l| *l);
            let now = now();
            if is_due(last, now, interval) {
                self.refresh_all(&app).await;
                continue;
            }
            let until_due = last
                .and_then(|last| (last + interval).duration_since(now).ok())
                .unwrap_or_default();
            // Wait timing may pause during sleep, so recheck against the wall clock on every TICK.
            let _ = tokio::time::timeout(until_due.min(TICK), self.wake.notified()).await;
        }
    }

    /// Watches the config file and reloads it when saved.
    pub async fn watch_config(self: Arc<Self>, app: AppHandle) {
        loop {
            tokio::time::sleep(CONFIG_CHECK).await;
            let modified = config::modified_at(&self.config_path);
            let known = self.read_config(|s| s.modified).unwrap_or_default();
            if modified != known {
                self.reload_config(&app);
            }
        }
    }

    fn reload_config(&self, app: &AppHandle) {
        let Ok(mut state) = self.config.write() else {
            return;
        };
        let result = config::load(&self.config_path);
        // Converting and rewriting the old format changes the modification time, so remember the time after reading.
        state.modified = config::modified_at(&self.config_path);

        let config = match result {
            Ok(config) => config,
            Err(e) => {
                // Keep running with the previous config and only report the error.
                drop(state);
                self.update_status(app, |s| s.config_error = Some(e));
                return;
            }
        };

        let changed = state.config != config;
        let poll_interval_minutes = config.poll_interval_minutes;
        if changed {
            state.config = config;
            state.generation += 1;
        }
        drop(state);

        self.update_status(app, |s| {
            s.config_error = None;
            s.poll_interval_minutes = poll_interval_minutes;
        });
        if changed {
            self.cache.clear();
            // `ghPath` may have changed, so refetch the token too.
            let _ = self.tokens.invalidate();
            let _ = SectionsChanged.emit(app);
            if let Ok(mut last) = self.last_refresh_all.lock() {
                *last = None;
            }
            self.wake.notify_one();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MINUTE: Duration = Duration::from_secs(60);

    #[test]
    fn orders_tabs_with_viewer_first() {
        let viewer = Viewer {
            login: "Coralworks-Dev".into(),
            organizations: vec!["novaworks-team".into(), "Apsis-org".into()],
        };
        let configured = vec![
            "coralworks-dev".into(),
            "zeta".into(),
            "NOVAWORKS-team".into(),
        ];
        assert_eq!(
            tab_order(Some(&viewer), &configured),
            vec![
                ("Coralworks-Dev".to_string(), true),
                ("Apsis-org".to_string(), false),
                ("novaworks-team".to_string(), false),
                ("zeta".to_string(), false),
            ]
        );
        assert_eq!(
            tab_order(None, &configured),
            vec![
                ("coralworks-dev".to_string(), false),
                ("NOVAWORKS-team".to_string(), false),
                ("zeta".to_string(), false),
            ]
        );
    }

    #[test]
    fn interval_follows_config_and_state() {
        assert_eq!(effective_interval(5, false, false), 5 * MINUTE);
        assert_eq!(
            effective_interval(5, false, true),
            15 * MINUTE,
            "extended near the rate limit"
        );
        assert_eq!(
            effective_interval(5, true, false),
            RETRY_INTERVAL,
            "shortened while offline"
        );
        assert_eq!(effective_interval(5, true, true), RETRY_INTERVAL);
    }

    #[test]
    fn due_when_interval_elapsed() {
        let t0 = UNIX_EPOCH + Duration::from_secs(1_000_000);
        assert!(
            is_due(None, t0, 5 * MINUTE),
            "fetch immediately if not fetched yet"
        );
        assert!(!is_due(Some(t0), t0 + 4 * MINUTE, 5 * MINUTE));
        assert!(is_due(Some(t0), t0 + 5 * MINUTE, 5 * MINUTE));
        // After waking from sleep well past the interval, fetch immediately.
        assert!(is_due(Some(t0), t0 + 8 * 60 * MINUTE, 5 * MINUTE));
        // If the clock went backwards, refetch.
        assert!(is_due(Some(t0), t0 - MINUTE, 5 * MINUTE));
    }
}
