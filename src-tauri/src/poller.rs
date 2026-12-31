//! Fetching tabs (accounts / orgs), periodic fetching, and config file watching.

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use futures::StreamExt;
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::AppHandle;
use tauri_specta::Event;
use tokio::sync::Notify;

use crate::auth::{self, TokenStore};
use crate::body_edit::{self, BodyEdit};
use crate::cache::{Cache, SectionId, StoredSearch};
use crate::config::{self, Config, OwnerConfig, QuerySpec, Selection, View};
use crate::create::{self, CreatedIssue, Creation, NewIssue};
use crate::edit::{self, Delta, EditChoice, EditField, EditKey, EditTarget, Outgoing};
use crate::error::AppError;
use crate::github::{
    self, IssueCandidate, IssueStatus, Item, ItemBody, ItemDetail, ItemKind, ItemStatus, RateLimit,
    RepoInfo, SearchOutcome, Viewer,
};
use crate::pr_action::{self, Action, Done};
use crate::view::{self, FilterChoices, ViewResult};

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
/// Number of searches fetched concurrently.
const CONCURRENCY: usize = 4;
/// How long removing an item from a project is held, so undoing it keeps the item's Status and other fields there.
/// Slightly longer than the UI offers "Undo" (`UNDO_MS` in `src/components/UndoToast.tsx`).
const HOLD: Duration = Duration::from_secs(11);
/// How long quitting waits for changes to be sent.
const QUIT_TIMEOUT: Duration = Duration::from_secs(5);

/// Waits before each refetch after an issue was created or a PR changed. GitHub's search shows it only after a while.
const REFETCH_AFTER: [Duration; 5] = [
    Duration::from_secs(2),
    Duration::from_secs(4),
    Duration::from_secs(8),
    Duration::from_secs(15),
    Duration::from_secs(15),
];
/// Stops those refetches after this, including the time the searches take.
const REFETCH_TIMEOUT: Duration = Duration::from_secs(60);

/// Results of a tab's searches changed. The frontend refetches the view it shows with `get_section`.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct SectionUpdated {
    /// Owner as written in the config file (the case may differ from the tab's ID).
    pub section_id: SectionId,
    pub kind: ItemKind,
}

/// The set of tabs changed (config file reloaded, views changed, or the orgs you belong to became known).
/// The frontend refetches with `list_sections`.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct SectionsChanged;

/// Status such as auth errors, offline, or rate limiting changed. The frontend refetches with `get_status`.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct StatusChanged;

/// A change could not be saved. The list already shows the value before the change again.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct EditFailed {
    /// ID returned by `edit_item`. `None` if it was an undo that failed, or the change had been undone.
    pub change: Option<u32>,
    /// GraphQL node ID of the issue / PR.
    pub item_id: String,
    pub field: EditField,
    pub error: AppError,
}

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
    /// Tab is hidden (the config file's `hiddenOwners`). Hidden tabs are not fetched.
    pub hidden: bool,
    /// Issue views. If there are no PR views either, the tab is not set up yet (not fetched).
    pub issues: Vec<ViewSummary>,
    /// PR views.
    pub prs: Vec<ViewSummary>,
}

/// Summary of a view.
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ViewSummary {
    pub view: View,
    /// Count label, e.g. `42`, `1000 / 1305`, `3+`. `None` if not fetched yet.
    pub count: Option<String>,
    /// Whether one of its searches has an error (excluding auth and connection errors).
    pub has_error: bool,
}

/// Issue / PR list of a view (return value of `get_section`).
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SectionData {
    pub section_id: SectionId,
    pub kind: ItemKind,
    /// Name of the view.
    pub view: String,
    /// Order of repositories in the sidebar (the config file's `repoOrder`).
    pub repo_order: Vec<String>,
    /// Deduplicated and sorted by most recently updated.
    pub items: Vec<Item>,
    /// Number of items before narrowing down by the view's labels, people and projects.
    pub fetched_count: u32,
    /// Whether GitHub has more results than it returns, so some items may be missing.
    pub truncated: bool,
    /// Error when some or all searches failed. Even on failure, what was fetched plus the previous results stay in `items`.
    pub error: Option<AppError>,
    /// When it was fetched (UNIX time in milliseconds).
    pub fetched_at: f64,
}

/// A search needed by one or more views.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Search {
    owner: String,
    kind: ItemKind,
    query: String,
}

/// Searches needed by an owner's views, without duplicates.
fn owner_searches(owner: &OwnerConfig) -> Vec<Search> {
    let mut seen = HashSet::new();
    ItemKind::ALL
        .into_iter()
        .flat_map(|kind| owner.views(kind).iter().map(move |view| (kind, view)))
        .flat_map(|(kind, view)| {
            view.queries(&owner.owner, kind)
                .into_iter()
                .map(move |spec| (kind, spec.query))
        })
        .filter(|(_, query)| seen.insert(query.clone()))
        .map(|(kind, query)| Search {
            owner: owner.owner.clone(),
            kind,
            query,
        })
        .collect()
}

/// Searches needed by all visible tabs. These are what a refresh runs, so the API usage depends on their number
/// and not on the number of views.
fn active_searches(config: &Config) -> Vec<Search> {
    config
        .owners
        .iter()
        .filter(|o| !config.is_hidden(&o.owner))
        .flat_map(owner_searches)
        .collect()
}

/// Searches of one kind in the owner's tab. Empty if the tab is hidden or has no views of that kind.
fn kind_searches(config: &Config, owner: &str, kind: ItemKind) -> Vec<Search> {
    active_searches(config)
        .into_iter()
        .filter(|s| s.kind == kind && s.owner.eq_ignore_ascii_case(owner))
        .collect()
}

/// The item as each of the searches found it. `None` for those that have not found it.
fn found_by<'a>(
    cache: &Cache,
    searches: &'a [Search],
    item_id: &str,
) -> Vec<(&'a Search, Option<Item>)> {
    searches
        .iter()
        .map(|search| {
            let item = cache
                .get_fetched(&search.query)
                .and_then(|stored| stored.result.clone())
                .and_then(|result| result.items.iter().find(|i| i.id == item_id).cloned());
            (search, item)
        })
        .collect()
}

/// What a search has to show before it is no longer refetched after a change.
#[derive(Debug, Clone, PartialEq)]
enum Awaited {
    /// The item.
    Present,
    /// The item, updated later than this (empty for any time).
    PresentSince(String),
    /// Not the item.
    Gone,
    /// If it shows the item, one updated later than this.
    UpdatedSince(String),
}

impl Awaited {
    /// What to wait for after an action on an issue / PR. `before` is when it was last updated according to the list.
    fn after(action: &impl Action, before: String) -> Self {
        match action.wanted_state() {
            None => Awaited::UpdatedSince(before),
            // The row from before it was closed may still be there, about to disappear.
            Some("OPEN") => Awaited::PresentSince(before),
            Some(_) => Awaited::Gone,
        }
    }

    /// What to wait for after saving the body of an issue / PR. `None` if there is nothing to wait for: it wasn't changed, or
    /// the list already shows it. `before` is as in `after`.
    fn after_body(result: &Result<Option<ItemBody>, AppError>, before: String) -> Option<Self> {
        let may_show_later = match result {
            Ok(Some(saved)) => saved.updated_at > before,
            Ok(None) => true,
            Err(error) => error.may_have_changed_item(),
        };
        may_show_later.then_some(Awaited::UpdatedSince(before))
    }

    /// What to wait for when this replaces a wait for an earlier change to the same item. A comment or an edit of the body
    /// doesn't change whether a list has the item, so the lists still have to catch up with it being created, merged, closed
    /// or reopened just before.
    fn replacing(self, earlier: &Awaited) -> Self {
        match (self, earlier) {
            (Awaited::UpdatedSince(_), Awaited::Gone) => Awaited::Gone,
            (Awaited::UpdatedSince(time), Awaited::Present | Awaited::PresentSince(_)) => {
                Awaited::PresentSince(time)
            }
            (awaited, _) => awaited,
        }
    }

    /// Whether the item is open once this is shown. `None` if that isn't known.
    fn wants_open(&self) -> Option<bool> {
        match self {
            Awaited::Present | Awaited::PresentSince(_) => Some(true),
            Awaited::Gone => Some(false),
            Awaited::UpdatedSince(_) => None,
        }
    }

    fn is_shown(&self, item: Option<&Item>) -> bool {
        match self {
            Awaited::Present => item.is_some(),
            Awaited::PresentSince(time) => item.is_some_and(|i| i.updated_at > *time),
            Awaited::Gone => item.is_none(),
            Awaited::UpdatedSince(time) => item.is_none_or(|i| i.updated_at > *time),
        }
    }
}

/// Those of the searches that don't show the change yet.
fn searches_awaiting(
    cache: &Cache,
    searches: &[Search],
    item_id: &str,
    awaited: &Awaited,
) -> Vec<Search> {
    found_by(cache, searches, item_id)
        .into_iter()
        .filter(|(_, item)| !awaited.is_shown(item.as_ref()))
        .map(|(search, _)| search.clone())
        .collect()
}

/// Which change of each item is being waited for, so that a later change to the same item replaces it.
#[derive(Default)]
struct Refetches {
    latest: HashMap<String, (u64, Awaited)>,
    last: u64,
}

impl Refetches {
    /// Returns the refetch's number and what it has to wait for, considering the one it replaces.
    fn start(&mut self, item_id: &str, awaited: Awaited) -> (u64, Awaited) {
        let awaited = match self.latest.get(item_id) {
            Some((_, earlier)) => awaited.replacing(earlier),
            None => awaited,
        };
        self.last += 1;
        self.latest
            .insert(item_id.to_string(), (self.last, awaited.clone()));
        (self.last, awaited)
    }

    fn is_latest(&self, item_id: &str, refetch: u64) -> bool {
        self.latest
            .get(item_id)
            .is_some_and(|(latest, _)| *latest == refetch)
    }

    fn finish(&mut self, item_id: &str, refetch: u64) {
        if self.is_latest(item_id, refetch) {
            self.latest.remove(item_id);
        }
    }
}

/// Shows an issue created in the app in the lists that will have it, until GitHub's search finds it. Not if the account used
/// to connect may have changed since `token_generation`. Returns `true` if there is a change to notify the frontend of.
fn show_created(
    state: &ConfigState,
    cache: &Cache,
    row: Item,
    token_generation: u64,
    created_at: SystemTime,
) -> bool {
    if state.token_generation != token_generation {
        return false;
    }
    let queries = state.config.queries_finding_created(&row);
    cache.add_created(row, queries, millis(created_at))
}

/// After an action was done, stops showing an issue created in the app if it was closed, or shows it again if it was reopened.
/// Returns `true` if there is a change to notify the frontend of.
fn follow_action(cache: &Cache, action: &impl Action, item_id: &str) -> bool {
    action
        .wanted_state()
        .is_some_and(|state| cache.set_created_open(item_id, state == "OPEN"))
}

/// Whether an issue created in the app is still shown as open after closing it, or the reverse, because GitHub's reply
/// didn't tell whether that was done.
fn is_unconfirmed(cache: &Cache, item_id: &str, awaited: &Awaited) -> bool {
    awaited.wants_open().is_some_and(|wanted| {
        cache
            .is_created_open(item_id)
            .is_some_and(|open| open != wanted)
    })
}

/// Searches that have no result yet (what to fetch after the views were changed).
fn missing_searches(config: &Config, cache: &Cache) -> Vec<Search> {
    active_searches(config)
        .into_iter()
        .filter(|s| cache.get(&s.query).is_none())
        .collect()
}

/// Discards the results that no view needs anymore.
fn prune(config: &Config, cache: &Cache) {
    let searches = active_searches(config);
    cache.retain(&searches.iter().map(|s| s.query.as_str()).collect());
}

/// Shows the issues created in the app in the lists that will have them now that the views were changed.
fn relist_created(config: &Config, cache: &Cache) {
    cache.update_created_queries(|issue| config.queries_finding_created(issue));
}

/// Result to store after a fetch. On failure, keeps showing what was found before.
fn to_stored(
    result: Result<github::SearchResult, AppError>,
    previous: Option<Arc<StoredSearch>>,
    started: SystemTime,
) -> StoredSearch {
    let fetched_at = millis(started);
    let (result, result_at, error) = match result {
        Ok(result) => (Some(Arc::new(result)), fetched_at, None),
        Err(e) => match previous {
            Some(p) => (p.result.clone(), p.result_at, Some(e)),
            None => (None, fetched_at, Some(e)),
        },
    };
    StoredSearch {
        result,
        error,
        fetched_at,
        result_at,
    }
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

/// Lock per search, or per field being changed.
type FetchLock = Arc<tokio::sync::Mutex<()>>;

struct ConfigState {
    config: Config,
    /// Modification time of the config file when it was last read.
    modified: Option<SystemTime>,
    /// Incremented when `ghPath` changes, so results fetched with the previous token are discarded.
    token_generation: u64,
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
    /// Locks so the same search is not fetched concurrently.
    fetch_locks: Mutex<HashMap<String, FetchLock>>,
    /// Locks so changes to the same field of the same item are sent one at a time.
    edit_locks: Mutex<HashMap<EditKey, FetchLock>>,
    /// Held for reading while an issue is being created, or an action on an issue / PR or its body is being sent, so quitting
    /// can wait for it.
    sending: tokio::sync::RwLock<()>,
    /// Refetches waiting for a change to show up in the lists.
    refetches: Mutex<Refetches>,
    /// Set while quitting: the UI is going away, so it is no longer notified of changes.
    quitting: AtomicBool,
}

/// Returns the lock for `key`, dropping those nobody is holding so they don't pile up.
fn lock_for<K: std::hash::Hash + Eq>(
    locks: &Mutex<HashMap<K, FetchLock>>,
    key: K,
) -> Result<FetchLock, AppError> {
    let mut locks = locks
        .lock()
        .map_err(|_| AppError::Unexpected("Failed to lock the fetch".into()))?;
    locks.retain(|_, lock| Arc::strong_count(lock) > 1);
    Ok(Arc::clone(locks.entry(key).or_default()))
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
                token_generation: 0,
            }),
            config_path,
            cache: Cache::default(),
            status: Mutex::new(status),
            wake: Notify::new(),
            last_refresh_all: Mutex::new(None),
            viewer: RwLock::new(None),
            fetch_locks: Mutex::new(HashMap::new()),
            edit_locks: Mutex::new(HashMap::new()),
            sending: tokio::sync::RwLock::new(()),
            refetches: Mutex::new(Refetches::default()),
            quitting: AtomicBool::new(false),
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
                    let views = |kind| {
                        state.config.owner(&owner).map_or(Vec::new(), |config| {
                            config
                                .views(kind)
                                .iter()
                                .map(|view| self.summarize(config, kind, view))
                                .collect()
                        })
                    };
                    SectionSummary {
                        title: owner.clone(),
                        is_viewer,
                        hidden: state.config.is_hidden(&owner),
                        issues: views(ItemKind::Issues),
                        prs: views(ItemKind::Prs),
                        id: owner,
                    }
                })
                .collect()
        })
    }

    fn summarize(&self, owner: &OwnerConfig, kind: ItemKind, view: &View) -> ViewSummary {
        let searches: Vec<(QuerySpec, Option<Arc<StoredSearch>>)> = view
            .queries(&owner.owner, kind)
            .into_iter()
            .map(|spec| {
                let stored = self.cache.get(&spec.query);
                (spec, stored)
            })
            .collect();
        let ViewResult {
            count_label, error, ..
        } = view::build(view, &searches);
        ViewSummary {
            count: count_label,
            has_error: error.is_some_and(|e| !e.is_connection()),
            view: view.clone(),
        }
    }

    /// Values offered in the view editor, collected from what has been fetched for the tab so far.
    pub fn filter_choices(&self, owner: &str, kind: ItemKind) -> Result<FilterChoices, AppError> {
        let searches = self.read_config(|state| {
            state
                .config
                .owner(owner)
                .map(owner_searches)
                .unwrap_or_default()
        })?;
        let stored: Vec<Arc<StoredSearch>> = searches
            .iter()
            .filter(|s| s.kind == kind)
            .filter_map(|s| self.cache.get(&s.query))
            .collect();
        Ok(view::filter_choices(
            stored
                .iter()
                .filter_map(|s| s.result.as_ref())
                .flat_map(|r| &r.items),
        ))
    }

    // ---- Fetching ----

    /// Gets the token. Done on a separate thread so running `gh` doesn't block async work.
    async fn token(&self, gh_path: Option<String>) -> Result<String, AppError> {
        let tokens = Arc::clone(&self.tokens);
        tauri::async_runtime::spawn_blocking(move || tokens.get(gh_path.as_deref()))
            .await
            .map_err(|e| AppError::Unexpected(e.to_string()))?
    }

    /// Calls GitHub, getting a new token and retrying once if needed (see `auth::with_token`).
    async fn with_token<T, F, Fut>(&self, gh_path: Option<String>, call: F) -> Result<T, AppError>
    where
        F: Fn(String) -> Fut,
        Fut: Future<Output = Result<T, AppError>>,
    {
        auth::with_token(
            || self.token(gh_path.clone()),
            || self.tokens.invalidate(),
            call,
        )
        .await
    }

    /// Runs a search, fetching all of its pages.
    async fn search(&self, gh_path: Option<String>, search: &Search) -> SearchOutcome {
        let client = &self.client;
        github::fetch_all(|after| {
            let gh_path = gh_path.clone();
            async move {
                let after = after.as_deref();
                self.with_token(gh_path, |token| async move {
                    github::search_page(client, &token, &search.query, search.kind, after).await
                })
                .await
            }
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

    /// Renders Markdown to HTML as GitHub shows it (preview of a body or comment being written).
    pub async fn render_markdown(
        &self,
        text: &str,
        repository: Option<&str>,
    ) -> Result<String, AppError> {
        let gh_path = self.gh_path()?;
        let client = &self.client;
        self.with_token(gh_path, |token| async move {
            github::render_markdown(client, &token, text, repository).await
        })
        .await
    }

    /// Sets up a tab, making its first views from the chosen repositories and filters.
    pub fn set_up_owner(
        &self,
        app: &AppHandle,
        owner: &str,
        selection: &Selection,
    ) -> Result<(), AppError> {
        self.edit_config(app, true, |config| config.set_up_owner(owner, selection))
    }

    /// Adds a view, or replaces the one named `original`.
    pub fn save_view(
        &self,
        app: &AppHandle,
        owner: &str,
        kind: ItemKind,
        original: Option<&str>,
        view: View,
    ) -> Result<(), AppError> {
        self.edit_config(app, true, |config| {
            config.set_view(owner, kind, original, view)
        })
    }

    pub fn delete_view(
        &self,
        app: &AppHandle,
        owner: &str,
        kind: ItemKind,
        name: &str,
    ) -> Result<(), AppError> {
        self.edit_config(app, true, |config| config.delete_view(owner, kind, name))
    }

    /// Toggles whether a tab is shown and saves it. Hidden tabs are not fetched either.
    pub fn set_hidden(&self, app: &AppHandle, owner: &str, hidden: bool) -> Result<(), AppError> {
        self.edit_config(app, true, |config| config.set_hidden(owner, hidden))
    }

    /// Changes the auto-refresh interval and saves it. Restarts the wait with the new interval without waiting for the next fetch.
    pub fn set_poll_interval(&self, app: &AppHandle, minutes: u32) -> Result<(), AppError> {
        self.edit_config(app, false, |config| config.set_poll_interval(minutes))?;
        self.update_status(app, |s| s.poll_interval_minutes = minutes);
        self.wake.notify_one();
        Ok(())
    }

    /// Changes the config from the UI and writes it to the config file. Results still needed by a view are kept.
    /// `affects_tabs` is `false` for settings unrelated to tabs and views.
    fn edit_config(
        &self,
        app: &AppHandle,
        affects_tabs: bool,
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
        let gh_path_changed = state.config.gh_path != next.gh_path;
        state.config = next;
        state.modified = config::modified_at(&self.config_path);
        if gh_path_changed {
            state.token_generation += 1;
        }
        drop(state);

        if !affects_tabs && !edited_elsewhere {
            // Neither the tab list nor the results changed, so don't notify the frontend.
            return Ok(());
        }
        self.drop_stale_results(gh_path_changed);
        let _ = SectionsChanged.emit(app);
        Ok(())
    }

    /// After the config changed, discards the results that can't be used anymore, and updates where created issues are shown.
    fn drop_stale_results(&self, gh_path_changed: bool) {
        if gh_path_changed {
            // It may be signed in to another account, which changes what `@me` finds.
            self.cache.clear();
            let _ = self.tokens.invalidate();
        } else {
            let _ = self.read_config(|state| {
                prune(&state.config, &self.cache);
                relist_created(&state.config, &self.cache);
            });
        }
    }

    /// Builds the list of a view. Searches that have no result yet are fetched; the others come from the cache.
    pub async fn get_section(
        &self,
        app: &AppHandle,
        id: &str,
        kind: ItemKind,
        view_name: &str,
    ) -> Result<SectionData, AppError> {
        let (view, specs, repo_order) = self
            .read_config(|state| {
                let owner = state.config.owner(id)?;
                let view = owner.view(kind, view_name)?;
                Some((
                    view.clone(),
                    view.queries(&owner.owner, kind),
                    owner.repo_order.clone(),
                ))
            })?
            .ok_or_else(|| AppError::SectionNotFound(format!("{id} ({view_name})")))?;

        let searches = futures::future::try_join_all(specs.into_iter().map(|spec| async move {
            let search = Search {
                owner: id.to_string(),
                kind,
                query: spec.query.clone(),
            };
            // Fetching would wait for the same search if it is already running, delaying changes made in the app.
            // The frontend is notified anyway if that search changes anything.
            let stored = match self.cache.get(&spec.query) {
                Some(stored) => stored,
                None => {
                    let fetched = self.fetch_search(app, &search, UNIX_EPOCH).await?;
                    self.cache.overlay(&spec.query, &fetched)
                }
            };
            Ok::<_, AppError>((spec, Some(stored)))
        }))
        .await?;

        let result = view::build(&view, &searches);
        Ok(SectionData {
            section_id: id.to_string(),
            kind,
            view: view.name.clone(),
            repo_order,
            items: result.items(),
            fetched_count: u32::try_from(result.fetched_count).unwrap_or(u32::MAX),
            truncated: result.truncated,
            error: result.error.cloned(),
            // The oldest one, since that is how old the list may be.
            fetched_at: searches
                .iter()
                .filter_map(|(_, s)| s.as_ref())
                .map(|s| s.fetched_at)
                .reduce(f64::min)
                .unwrap_or_default(),
        })
    }

    /// Runs a search, stores the result in the cache, and notifies the frontend if anything changed.
    /// If there is already a result whose fetch started at or after `since`, returns it without refetching (avoids double fetches for concurrent requests).
    async fn fetch_search(
        &self,
        app: &AppHandle,
        search: &Search,
        since: SystemTime,
    ) -> Result<Arc<StoredSearch>, AppError> {
        let lock = lock_for(&self.fetch_locks, search.query.clone())?;
        let _guard = lock.lock().await;
        if let Some(stored) = self.cache.get_fetched(&search.query)
            && stored.fetched_at >= millis(since)
        {
            return Ok(stored);
        }

        let (gh_path, token_generation) =
            self.read_config(|state| (state.config.gh_path.clone(), state.token_generation))?;
        let started = now();
        let outcome = self.search(gh_path, search).await;
        self.record_fetch(app, &outcome, started);

        let previous = self.cache.get_fetched(&search.query);
        let stored = Arc::new(to_stored(outcome.result, previous, started));
        // Views may have changed during the fetch. Keep the result as long as some view still needs this search.
        // Checked and stored under the config lock, so it can't slip in after unused results were discarded.
        let changed = self.read_config(|state| {
            state.token_generation == token_generation
                && active_searches(&state.config)
                    .iter()
                    .any(|s| s.query == search.query)
                && self
                    .cache
                    .put(&search.query, Arc::clone(&stored), millis(now()))
        })?;
        if changed {
            let _ = SectionUpdated {
                section_id: search.owner.clone(),
                kind: search.kind,
            }
            .emit(app);
        }
        Ok(stored)
    }

    /// Applies a fetch result to the app-wide status (connection errors, rate limit).
    fn record_fetch(&self, app: &AppHandle, outcome: &SearchOutcome, started: SystemTime) {
        self.update_status(app, |status| {
            status.total_cost = status.total_cost.saturating_add(outcome.cost);
            if let Some(rate_limit) = &outcome.rate_limit {
                status.rate_limit = Some(rate_limit.clone());
            }
            match &outcome.result {
                Err(e) if e.is_connection() => status.connection_error = Some(e.clone()),
                // GitHub responded (including query errors), so we are connected.
                _ => status.connection_error = None,
            }
            if outcome.result.is_ok() {
                status.last_fetched_at = Some(millis(started));
            }
        });
    }

    /// Runs the searches, a few at a time. Fetch errors are stored with each result.
    async fn fetch_searches(&self, app: &AppHandle, searches: Vec<Search>, since: SystemTime) {
        futures::stream::iter(searches)
            .map(|search| async move { self.fetch_search(app, &search, since).await })
            .buffer_unordered(CONCURRENCY)
            .for_each(|_| async {})
            .await;
    }

    /// Refetches the searches of the given tab.
    pub async fn refresh_section(&self, app: &AppHandle, id: &str) -> Result<(), AppError> {
        let searches = self
            .read_config(|state| state.config.owner(id).map(owner_searches))?
            .ok_or_else(|| AppError::SectionNotFound(id.to_string()))?;
        self.fetch_searches(app, searches, now()).await;
        Ok(())
    }

    /// Fetches only the searches that have no result yet (after the views were changed).
    pub async fn fetch_missing(&self, app: &AppHandle) {
        let searches = self
            .read_config(|state| missing_searches(&state.config, &self.cache))
            .unwrap_or_default();
        self.fetch_searches(app, searches, UNIX_EPOCH).await;
    }

    /// Refetches the searches of every visible tab. Also fetches your own account and orgs if not known yet.
    pub async fn refresh_all(&self, app: &AppHandle) {
        let started = now();
        if let Ok(mut last) = self.last_refresh_all.lock() {
            *last = Some(started);
        }
        self.ensure_viewer(app).await;
        let searches = self
            .read_config(|state| active_searches(&state.config))
            .unwrap_or_default();
        self.fetch_searches(app, searches, started).await;
    }

    // ---- Creating issues ----

    /// What can be chosen for a field of a new issue in a repository.
    pub async fn new_issue_choices(
        &self,
        repository_id: &str,
        field: EditField,
    ) -> Result<Vec<EditChoice>, AppError> {
        let gh_path = self.gh_path()?;
        let client = &self.client;
        let mut choices = self
            .with_token(gh_path, |token| async move {
                edit::fetch_new_issue_choices(client, &token, repository_id, field).await
            })
            .await?;
        edit::sort_choices(&mut choices);
        Ok(choices)
    }

    /// Creates an issue and shows it in the lists it belongs to right away. Then refetches the issue lists of `owner`'s tab
    /// in the background until GitHub's search finds it, which some of the searches may never do, so the number of attempts
    /// is limited.
    pub async fn create_issue(
        self: &Arc<Self>,
        app: &AppHandle,
        owner: String,
        issue: &NewIssue,
    ) -> Result<CreatedIssue, AppError> {
        let (gh_path, token_generation) =
            self.read_config(|state| (state.config.gh_path.clone(), state.token_generation))?;
        let client = &self.client;
        let sending = self.sending.read().await;
        let Creation {
            id,
            issue: created,
            row,
        } = create::create(
            issue,
            || self.token(gh_path.clone()),
            || self.tokens.invalidate(),
            |token, body| async move { github::try_send(client, &token, &body).await },
        )
        .await?;
        drop(sending);
        // Added under the config lock, so it can't slip in after everything was discarded for another account.
        let shown = row.is_some_and(|row| {
            self.read_config(|state| show_created(state, &self.cache, row, token_generation, now()))
                .unwrap_or_default()
        });
        if shown {
            self.notify_updated(app, &owner, ItemKind::Issues);
        }
        self.refetch_until(app, owner, ItemKind::Issues, id, Awaited::Present);
        Ok(created)
    }

    /// Refetches the lists of one kind in `owner`'s tab in the background until they show a change to the item.
    fn refetch_until(
        self: &Arc<Self>,
        app: &AppHandle,
        owner: SectionId,
        kind: ItemKind,
        item_id: String,
        awaited: Awaited,
    ) {
        let started = self
            .refetches
            .lock()
            .map(|mut r| r.start(&item_id, awaited));
        let Ok((refetch, awaited)) = started else {
            return;
        };
        let engine = Arc::clone(self);
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let refetching = engine.refetch(&app, &owner, kind, &item_id, &awaited, refetch);
            // Some lists may never show it, so giving up is fine.
            let _ = tokio::time::timeout(REFETCH_TIMEOUT, refetching).await;
            if let Ok(mut refetches) = engine.refetches.lock() {
                refetches.finish(&item_id, refetch);
            }
        });
    }

    async fn refetch(
        &self,
        app: &AppHandle,
        owner: &str,
        kind: ItemKind,
        item_id: &str,
        awaited: &Awaited,
        refetch: u64,
    ) {
        for wait in REFETCH_AFTER {
            tokio::time::sleep(wait).await;
            let is_latest = self
                .refetches
                .lock()
                .is_ok_and(|r| r.is_latest(item_id, refetch));
            // Leave it to the next refresh when close to the rate limit.
            if !is_latest || self.status().is_ok_and(|s| s.slowed_down) {
                return;
            }
            // The searches can't tell whether an issue they haven't found yet was closed or reopened.
            let unconfirmed = is_unconfirmed(&self.cache, item_id, awaited);
            if unconfirmed {
                self.confirm_created(app, owner, item_id, refetch).await;
            }
            let searches = self
                .read_config(|state| kind_searches(&state.config, owner, kind))
                .unwrap_or_default();
            let remaining = searches_awaiting(&self.cache, &searches, item_id, awaited);
            if remaining.is_empty() && !unconfirmed {
                return;
            }
            self.fetch_searches(app, remaining, now()).await;
        }
    }

    /// Reads whether an issue created in the app is open, and shows or hides it accordingly.
    async fn confirm_created(&self, app: &AppHandle, owner: &str, item_id: &str, refetch: u64) {
        let Ok(status) = self.status_of::<IssueStatus>(item_id).await else {
            return;
        };
        // Changed under the lock, so that what was read before a later action can't replace what that action led to.
        let changed = self.refetches.lock().is_ok_and(|r| {
            r.is_latest(item_id, refetch)
                && self
                    .cache
                    .set_created_open(item_id, status.state() == "OPEN")
        });
        if changed {
            self.notify_updated(app, owner, ItemKind::Issues);
        }
    }

    // ---- Acting on issues and PRs ----

    /// Current state of an issue / PR and what you can do with it. Not cached.
    pub async fn status_of<S: ItemStatus>(&self, id: &str) -> Result<S, AppError> {
        let gh_path = self.gh_path()?;
        let client = &self.client;
        self.with_token(gh_path, |token| async move {
            github::status(client, &token, id).await
        })
        .await
    }

    /// Issues of a repository that the issue `id` can be closed as a duplicate of.
    pub async fn duplicate_candidates(
        &self,
        id: &str,
        repository: &str,
        text: &str,
    ) -> Result<Vec<IssueCandidate>, AppError> {
        let gh_path = self.gh_path()?;
        let client = &self.client;
        self.with_token(gh_path, |token| async move {
            github::duplicate_candidates(client, &token, repository, text, id).await
        })
        .await
    }

    /// When an issue / PR was last updated, according to the lists of its kind in `owner`'s tab. Empty if none has it.
    fn listed_update(&self, owner: &str, kind: ItemKind, id: &str) -> Result<String, AppError> {
        let searches = self.read_config(|state| kind_searches(&state.config, owner, kind))?;
        Ok(found_by(&self.cache, &searches, id)
            .into_iter()
            .filter_map(|(_, item)| item.map(|i| i.updated_at))
            .max()
            .unwrap_or_default())
    }

    /// Carries out an action on an issue / PR, then refetches the lists of its kind in `owner`'s tab in the background until
    /// they show it. Also if it failed but may have been done anyway.
    pub async fn run_action<A: Action>(
        self: &Arc<Self>,
        app: &AppHandle,
        owner: SectionId,
        id: String,
        action: &A,
    ) -> Result<Done<A::Status>, AppError> {
        let kind = A::Status::KIND;
        let gh_path = self.gh_path()?;
        let before = self.listed_update(&owner, kind, &id)?;
        let client = &self.client;
        let sending = self.sending.read().await;
        let result = pr_action::run(
            &id,
            action,
            || self.token(gh_path.clone()),
            || self.tokens.invalidate(),
            |token, body| async move { github::try_send(client, &token, &body).await },
            tokio::time::sleep,
        )
        .await;
        drop(sending);
        if result
            .as_ref()
            .err()
            .is_none_or(AppError::may_have_changed_item)
        {
            let awaited = Awaited::after(action, before);
            self.refetch_until(app, owner.clone(), kind, id.clone(), awaited);
        }
        // After the refetch for an earlier action was replaced, so that it can't change this back (see `confirm_created`).
        if result.is_ok() && follow_action(&self.cache, action, &id) {
            self.notify_updated(app, &owner, kind);
        }
        result
    }

    /// Saves the body of an issue / PR, then refetches the lists of its kind in `owner`'s tab in the background until they
    /// show it. Also if it failed but may have been saved anyway.
    pub async fn update_body(
        self: &Arc<Self>,
        app: &AppHandle,
        owner: SectionId,
        kind: ItemKind,
        id: String,
        edit: &BodyEdit,
    ) -> Result<Option<ItemBody>, AppError> {
        let gh_path = self.gh_path()?;
        let before = self.listed_update(&owner, kind, &id)?;
        let client = &self.client;
        let sending = self.sending.read().await;
        let result = body_edit::save(
            &id,
            kind,
            edit,
            || self.token(gh_path.clone()),
            || self.tokens.invalidate(),
            |token, body| async move { github::try_send(client, &token, &body).await },
            tokio::time::sleep,
        )
        .await;
        drop(sending);
        if let Some(awaited) = Awaited::after_body(&result, before) {
            self.refetch_until(app, owner, kind, id, awaited);
        }
        result
    }

    // ---- Changing items ----

    /// What can be chosen for a field of an item, with the changes made in the app that GitHub may not show yet.
    pub async fn edit_choices(
        &self,
        item_id: &str,
        field: EditField,
    ) -> Result<Vec<EditChoice>, AppError> {
        let gh_path = self.gh_path()?;
        let client = &self.client;
        let started = millis(now());
        let mut choices = self
            .with_token(gh_path, |token| async move {
                edit::fetch_choices(client, &token, item_id, field).await
            })
            .await?;
        self.cache
            .overlay_choices(&mut choices, &edit::edit_key(item_id, field), started);
        edit::sort_choices(&mut choices);
        Ok(choices)
    }

    /// Shows a change right away and sends it in the background. Returns what to pass to `undo_edit`
    /// (`None` if there is nothing to undo). Failures are notified via `edit-failed`.
    pub fn edit_item(
        self: &Arc<Self>,
        app: &AppHandle,
        target: EditTarget,
        field: EditField,
        delta: Delta,
    ) -> Result<Option<u32>, AppError> {
        let registered = self
            .cache
            .with_edits(|edits| edits.register(target.clone(), field, delta))?;
        self.notify_edited(app, &target);
        self.send_ready(app, registered.ready);
        if registered.held {
            let engine = Arc::clone(self);
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(HOLD).await;
                if let Ok(ready) = engine
                    .cache
                    .with_edits(|edits| edits.release(registered.change))
                {
                    engine.send_ready(&app, ready);
                }
            });
        }
        Ok(registered.change)
    }

    /// Undoes a change. Returns whether the item's Status and other fields in a project could not be kept.
    pub fn undo_edit(self: &Arc<Self>, app: &AppHandle, change: u32) -> Result<bool, AppError> {
        let undone = self.cache.with_edits(|edits| edits.undo(change))?;
        for target in &undone.targets {
            self.notify_edited(app, target);
        }
        self.send_ready(app, undone.ready);
        Ok(undone.project_fields_lost)
    }

    fn notify_edited(&self, app: &AppHandle, target: &EditTarget) {
        self.notify_updated(app, &target.section_id, target.kind);
    }

    /// Notifies the UI that a change made in the app changed what is shown.
    fn notify_updated(&self, app: &AppHandle, owner: &str, kind: ItemKind) {
        if self.quitting.load(Ordering::Relaxed) {
            return;
        }
        let _ = SectionUpdated {
            section_id: owner.to_string(),
            kind,
        }
        .emit(app);
    }

    fn send_ready(self: &Arc<Self>, app: &AppHandle, ready: Vec<EditKey>) {
        for key in ready {
            let engine = Arc::clone(self);
            let app = app.clone();
            tauri::async_runtime::spawn(async move { engine.send_edits(&app, &key).await });
        }
    }

    /// Sends the changes to one field of one item, in the order they were made. Returns once none are left.
    async fn send_edits(&self, app: &AppHandle, key: &EditKey) {
        let Ok(lock) = lock_for(&self.edit_locks, key.clone()) else {
            return;
        };
        let _guard = lock.lock().await;
        while let Ok(Some(outgoing)) = self.cache.with_edits(|edits| edits.take_next(key)) {
            match self.save_edit(&outgoing).await {
                Ok(()) => {
                    let _ = self
                        .cache
                        .with_edits(|edits| edits.finish(outgoing.id, millis(now())));
                }
                Err(e) => self.fail_edit(app, &outgoing, e).await,
            }
            self.notify_edited(app, &outgoing.target);
        }
    }

    async fn save_edit(&self, outgoing: &Outgoing) -> Result<(), AppError> {
        let gh_path = self.gh_path()?;
        let client = &self.client;
        self.with_token(gh_path, |token| async move {
            let Outgoing {
                target,
                field,
                delta,
                ..
            } = outgoing;
            edit::save(client, &token, &target.item_id, *field, delta).await
        })
        .await
    }

    /// Takes back a change that failed. A part of it may have been saved, so shows the values GitHub really has.
    async fn fail_edit(&self, app: &AppHandle, outgoing: &Outgoing, error: AppError) {
        let quitting = || self.quitting.load(Ordering::Relaxed);
        let actual = match self.gh_path() {
            Ok(gh_path) if !quitting() => {
                let client = &self.client;
                let item_id = &outgoing.target.item_id;
                self.with_token(gh_path, |token| async move {
                    edit::fetch_actual(client, &token, item_id, outgoing.field).await
                })
                .await
                .ok()
            }
            _ => None,
        };
        let change = self
            .cache
            .with_edits(|edits| edits.fail(outgoing.id, actual.map(|v| (v, millis(now())))))
            .unwrap_or_default();
        if !quitting() {
            let _ = EditFailed {
                change,
                item_id: outgoing.target.item_id.clone(),
                field: outgoing.field,
                error: edit::describe_failure(error, outgoing),
            }
            .emit(app);
        }
    }

    /// Sends what hasn't been sent yet and finishes creating an issue or changing an issue / PR before the app
    /// quits, waiting up to `QUIT_TIMEOUT`.
    pub fn finish_edits(&self, app: &AppHandle) {
        self.quitting.store(true, Ordering::Relaxed);
        let unfinished = self
            .cache
            .with_edits(|edits| {
                edits.release(None);
                edits.unfinished()
            })
            .unwrap_or_default();
        // Waiting for a field's lock also waits for what is already being sent.
        let sending =
            futures::future::join_all(unfinished.iter().map(|key| self.send_edits(app, key)));
        tauri::async_runtime::block_on(async {
            let finishing = futures::future::join(sending, self.sending.write());
            if tokio::time::timeout(QUIT_TIMEOUT, finishing).await.is_err() {
                eprintln!("Quit before every change was sent");
            }
        });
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
        let gh_path_changed = state.config.gh_path != config.gh_path;
        if changed {
            state.config = config;
        }
        if gh_path_changed {
            state.token_generation += 1;
        }
        drop(state);

        self.update_status(app, |s| {
            s.config_error = None;
            s.poll_interval_minutes = poll_interval_minutes;
        });
        if changed {
            self.drop_stale_results(gh_path_changed);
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
    use crate::issue_action::{CloseReason, IssueAction};
    use crate::pr_action::PrAction;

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

    const ME: &str = "is:pr is:open user:o author:@me sort:updated-desc";
    const REVIEW: &str = "is:pr is:open user:o review-requested:@me sort:updated-desc";

    fn parse(views: &str) -> Config {
        Config::parse(&format!("owners:\n  - owner: o\n    prs:\n{views}")).unwrap()
    }

    fn queries(searches: &[Search]) -> Vec<&str> {
        searches.iter().map(|s| s.query.as_str()).collect()
    }

    fn put(cache: &Cache, query: &str) {
        cache.put(
            query,
            Arc::new(crate::cache::tests::stored(0, Vec::new())),
            0.0,
        );
    }

    const TWO_VIEWS: &str = "      - {name: Mine, allRepos: true, conditions: [author]}
      - {name: Both, allRepos: true, conditions: [author, reviewRequested]}
";

    #[test]
    fn views_with_the_same_search_share_it() {
        let before = parse(TWO_VIEWS);
        assert_eq!(queries(&active_searches(&before)), [ME, REVIEW]);

        // Adding views that differ only in labels, people or name doesn't add searches.
        let after = parse(&format!(
            "{TWO_VIEWS}      - {{name: Bugs, allRepos: true, conditions: [author], labels: [bug]}}
      - {{name: Alice, allRepos: true, conditions: [reviewRequested], authors: [alice]}}
"
        ));
        assert_eq!(active_searches(&after), active_searches(&before));
    }

    #[test]
    fn looks_for_a_created_issue_in_the_issue_searches_of_its_tab() {
        const ALL: &str = "is:issue is:open user:o sort:updated-desc";
        const MINE: &str = "is:issue is:open user:o author:@me sort:updated-desc";
        /// Time left for the searches of each attempt.
        const SEARCHING: Duration = Duration::from_secs(3);
        let mut config = Config::parse(
            "owners:
  - owner: o
    issues:
      - {name: All, allRepos: true, conditions: [all]}
      - {name: Mine, allRepos: true, conditions: [author]}
    prs:
      - {name: Mine, allRepos: true, conditions: [author]}
  - owner: other
    issues:
      - {name: All, allRepos: true, conditions: [all]}
",
        )
        .unwrap();
        let searches = kind_searches(&config, "O", ItemKind::Issues);
        assert_eq!(queries(&searches), [ALL, MINE]);

        let cache = Cache::default();
        let remaining = || searches_awaiting(&cache, &searches, "new", &Awaited::Present);
        assert_eq!(queries(&remaining()), [ALL, MINE]);
        put(&cache, ALL);
        assert_eq!(queries(&remaining()), [ALL, MINE]);
        let found = crate::cache::tests::stored(1, vec![crate::cache::tests::item("new", "1")]);
        let found = Arc::new(found);
        cache.put(ALL, Arc::clone(&found), 0.0);
        assert_eq!(
            queries(&remaining()),
            [MINE],
            "the others are still looked in"
        );
        cache.put(MINE, found, 0.0);
        assert!(remaining().is_empty());

        config.set_hidden("o", true).unwrap();
        assert!(kind_searches(&config, "o", ItemKind::Issues).is_empty());
        assert!(
            REFETCH_AFTER
                .iter()
                .map(|wait| *wait + SEARCHING)
                .sum::<Duration>()
                <= REFETCH_TIMEOUT
        );
    }

    #[test]
    fn shows_a_created_issue_while_it_is_open() {
        const ALL: &str = "is:issue is:open user:o sort:updated-desc";
        let state = ConfigState {
            config: Config::parse(
                "owners:
  - owner: o
    issues:
      - {name: All, allRepos: true, conditions: [all]}
",
            )
            .unwrap(),
            modified: None,
            token_generation: 1,
        };
        let cache = Cache::default();
        put(&cache, ALL);
        let is_listed = || {
            let stored = cache.get(ALL).unwrap();
            !stored.result.as_ref().unwrap().items.is_empty()
        };
        let show = |repository: &str, token_generation: u64| {
            let mut row = crate::cache::tests::item("new", "1");
            row.repository = repository.into();
            show_created(&state, &cache, row, token_generation, UNIX_EPOCH)
        };
        assert!(!show("o/r", 0), "created with another account");
        assert!(!is_listed());
        assert!(show("o/r", 1));
        assert!(is_listed());
        // The search itself is still waited for.
        let searches = kind_searches(&state.config, "o", ItemKind::Issues);
        assert_eq!(
            queries(&searches_awaiting(
                &cache,
                &searches,
                "new",
                &Awaited::Present
            )),
            [ALL]
        );

        let comment = IssueAction::Comment { body: "Hi".into() };
        let close = IssueAction::Close {
            reason: CloseReason::Completed,
        };
        assert!(!follow_action(&cache, &comment, "new"));
        assert!(!follow_action(&cache, &IssueAction::Reopen, "new"));
        assert!(!follow_action(&cache, &close, "another"));
        assert!(is_listed());

        // Whether it was closed has to be read while that isn't known, also after commenting on it.
        let unconfirmed = |awaited: &Awaited| is_unconfirmed(&cache, "new", awaited);
        let closing = Awaited::after(&close, String::new());
        let commenting = Awaited::after(&comment, String::new());
        assert!(!unconfirmed(&Awaited::Present));
        assert!(!unconfirmed(&commenting));
        assert!(unconfirmed(&closing));
        assert!(unconfirmed(&commenting.replacing(&closing)));
        assert!(!is_unconfirmed(&cache, "another", &closing));

        assert!(follow_action(&cache, &close, "new"));
        assert!(!is_listed());
        assert!(!unconfirmed(&closing));
        let reopening = Awaited::after(&IssueAction::Reopen, String::new());
        assert!(unconfirmed(&reopening));
        assert!(follow_action(&cache, &IssueAction::Reopen, "new"));
        assert!(is_listed());
        assert!(!unconfirmed(&reopening));
    }

    #[test]
    fn shows_a_created_issue_in_views_added_or_changed_later() {
        const ALL: &str = "is:issue is:open user:o sort:updated-desc";
        const REPO: &str = "is:issue is:open repo:o/r sort:updated-desc";
        let config = |views: &str| {
            Config::parse(&format!("owners:\n  - owner: o\n    issues:\n{views}")).unwrap()
        };
        let mut state = ConfigState {
            config: config("      - {name: A, repos: [other], conditions: [all]}\n"),
            modified: None,
            token_generation: 0,
        };
        let cache = Cache::default();
        let row = crate::cache::tests::item("new", "1");
        assert!(
            !show_created(&state, &cache, row, 0, UNIX_EPOCH),
            "in no list"
        );

        let is_listed = |query: &str| {
            put(&cache, query);
            let stored = cache.get(query).unwrap();
            !stored.result.as_ref().unwrap().items.is_empty()
        };
        state.config = config("      - {name: A, allRepos: true, conditions: [all]}\n");
        assert!(!is_listed(ALL));
        relist_created(&state.config, &cache);
        assert!(is_listed(ALL));
        state.config = config("      - {name: A, repos: [r], conditions: [all]}\n");
        relist_created(&state.config, &cache);
        assert!(is_listed(REPO));
        assert!(!is_listed(ALL));
    }

    #[test]
    fn refetches_until_the_lists_show_a_change_to_a_pr() {
        let config = parse(TWO_VIEWS);
        let searches = kind_searches(&config, "o", ItemKind::Prs);
        assert_eq!(queries(&searches), [ME, REVIEW]);
        let cache = Cache::default();
        let show = |query: &str, updated_at: Option<&str>| {
            let items = updated_at.map(|at| crate::cache::tests::item("pr", at));
            let stored = crate::cache::tests::stored(1, items.into_iter().collect());
            cache.put(query, Arc::new(stored), 0.0);
        };
        let remaining = |action: &PrAction| -> Vec<String> {
            let awaited = Awaited::after(action, "2".into());
            searches_awaiting(&cache, &searches, "pr", &awaited)
                .into_iter()
                .map(|s| s.query)
                .collect()
        };
        let comment = PrAction::Comment { body: "Hi".into() };

        show(ME, Some("2"));
        show(REVIEW, None);
        assert_eq!(remaining(&PrAction::Close), [ME]);
        assert_eq!(remaining(&comment), [ME], "only where it is listed");
        assert_eq!(
            remaining(&PrAction::Reopen),
            [ME, REVIEW],
            "the row may be from before it was closed"
        );

        show(ME, Some("3"));
        assert!(remaining(&comment).is_empty());
        assert_eq!(remaining(&PrAction::Reopen), [REVIEW]);
        assert_eq!(remaining(&PrAction::Close), [ME]);

        show(ME, None);
        assert!(remaining(&PrAction::Close).is_empty());
    }

    #[test]
    fn a_later_change_replaces_the_refetch_of_the_same_item() {
        let mut refetches = Refetches::default();
        let (first, _) = refetches.start("a", Awaited::Present);
        let (other, _) = refetches.start("b", Awaited::Present);
        let (second, _) = refetches.start("a", Awaited::Present);
        assert!(!refetches.is_latest("a", first));
        assert!(refetches.is_latest("a", second) && refetches.is_latest("b", other));
        refetches.finish("a", first);
        assert!(refetches.is_latest("a", second), "still going");
        refetches.finish("a", second);
        assert!(!refetches.is_latest("a", second));
    }

    #[test]
    fn a_comment_keeps_waiting_for_the_change_before_it() {
        let comment = PrAction::Comment { body: "Hi".into() };
        let merge = PrAction::Merge {
            method: github::MergeMethod::Squash,
            head_oid: "abc".into(),
        };
        let mut refetches = Refetches::default();
        let mut start = |action: &PrAction, before: &str| {
            let awaited = Awaited::after(action, before.into());
            refetches.start("pr", awaited).1
        };
        // The search may already show the comment, but still have the closed PR.
        assert_eq!(start(&PrAction::Close, "1"), Awaited::Gone);
        assert_eq!(start(&comment, "1"), Awaited::Gone);
        assert_eq!(start(&comment, "2"), Awaited::Gone, "however many");
        // Not being listed doesn't mean that the comment is shown.
        let since = |time: &str| Awaited::PresentSince(time.into());
        assert_eq!(start(&PrAction::Reopen, "2"), since("2"));
        assert_eq!(start(&comment, "3"), since("3"));
        assert_eq!(start(&merge, "3"), Awaited::Gone);

        // Nothing to keep waiting for once the lists have caught up.
        let mut refetches = Refetches::default();
        let (closed, _) = refetches.start("pr", Awaited::Gone);
        refetches.finish("pr", closed);
        let updated = Awaited::after(&comment, "3".into());
        assert_eq!(refetches.start("pr", updated.clone()).1, updated);
    }

    #[test]
    fn waits_for_a_saved_body_only_if_the_lists_may_show_it_later() {
        let saved = |updated_at: &str| {
            Ok(Some(ItemBody {
                body: "New".into(),
                body_html: "<p>New</p>".into(),
                updated_at: updated_at.into(),
            }))
        };
        let awaited = |result| Awaited::after_body(&result, "2".into());
        let updated = Some(Awaited::UpdatedSince("2".into()));
        assert_eq!(awaited(saved("3")), updated);
        assert_eq!(awaited(saved("2")), None, "it had been saved already");
        assert_eq!(awaited(Ok(None)), updated, "saved, but not read");
        assert_eq!(
            awaited(Err(AppError::OutcomeUnknown("timed out".into()))),
            updated
        );
        assert_eq!(awaited(Err(AppError::BodyChanged)), None);
        assert_eq!(awaited(Err(AppError::ActionRefused("No".into()))), None);
    }

    #[test]
    fn a_comment_on_a_new_issue_keeps_waiting_for_it_to_be_listed() {
        let comment = IssueAction::Comment { body: "Hi".into() };
        let mut refetches = Refetches::default();
        refetches.start("issue", Awaited::Present);
        let updated = Awaited::after(&comment, "2".into());
        assert_eq!(
            refetches.start("issue", updated).1,
            Awaited::PresentSince("2".into())
        );
        let close = IssueAction::Close {
            reason: CloseReason::Completed,
        };
        let closed = Awaited::after(&close, "3".into());
        assert_eq!(refetches.start("issue", closed).1, Awaited::Gone);
    }

    #[test]
    fn hidden_tabs_are_not_searched() {
        let mut config = parse(TWO_VIEWS);
        config.set_hidden("O", true).unwrap();
        assert!(active_searches(&config).is_empty());
    }

    #[test]
    fn saving_a_view_fetches_only_new_searches() {
        let mut config = parse(TWO_VIEWS);
        let cache = Cache::default();
        assert_eq!(queries(&missing_searches(&config, &cache)), [ME, REVIEW]);
        put(&cache, ME);
        put(&cache, REVIEW);

        // Changing only the name and the labels sends nothing.
        let mut view = config.owner("o").unwrap().prs[0].clone();
        view.name = "My bugs".into();
        view.labels = vec!["bug".into()];
        config
            .set_view("o", ItemKind::Prs, Some("Mine"), view.clone())
            .unwrap();
        prune(&config, &cache);
        assert!(missing_searches(&config, &cache).is_empty());

        // Changing the repositories needs a new search, for that view only.
        view.all_repos = false;
        view.repos = vec!["web".into()];
        config
            .set_view("o", ItemKind::Prs, Some("My bugs"), view)
            .unwrap();
        prune(&config, &cache);
        assert_eq!(
            queries(&missing_searches(&config, &cache)),
            ["is:pr is:open repo:o/web author:@me sort:updated-desc"]
        );
        assert!(cache.get(ME).is_some(), "still used by the other view");
    }

    #[test]
    fn discards_results_no_view_uses() {
        let mut config = parse(TWO_VIEWS);
        let cache = Cache::default();
        put(&cache, ME);
        put(&cache, REVIEW);
        config.delete_view("o", ItemKind::Prs, "Both").unwrap();
        prune(&config, &cache);
        assert!(cache.get(ME).is_some());
        assert!(cache.get(REVIEW).is_none());
    }

    #[test]
    fn failed_fetch_keeps_the_previous_result() {
        let previous = Arc::new(crate::cache::tests::stored(
            1,
            vec![crate::cache::tests::item("a", "1")],
        ));
        let error = AppError::Network("offline".into());
        let stored = to_stored(
            Err(error.clone()),
            Some(Arc::clone(&previous)),
            UNIX_EPOCH + MINUTE,
        );
        assert_eq!(stored.result, previous.result);
        assert_eq!(stored.error, Some(error.clone()));
        assert_eq!(stored.fetched_at, 60_000.0);
        assert_eq!(stored.result_at, 0.0, "the result is as old as before");

        assert_eq!(to_stored(Err(error), None, UNIX_EPOCH).result, None);
        // A later success clears the error.
        let recovered = to_stored(
            Ok(github::SearchResult::default()),
            Some(Arc::new(stored)),
            UNIX_EPOCH,
        );
        assert_eq!(recovered.error, None);
        assert!(recovered.result.unwrap().items.is_empty());
    }
}
