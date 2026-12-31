//! Reading and writing the config file (`~/.config/skysight/config.yml`).

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::de::IgnoredAny;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::error::AppError;
use crate::github::{Item, ItemKind, with_kind};

const DEFAULT_POLL_INTERVAL_MINUTES: u32 = 5;
/// Auto-refresh intervals (minutes) selectable in the UI (status bar). The config file may also contain other values (1 or more).
pub const POLL_INTERVAL_CHOICES: [u32; 7] = [5, 10, 15, 20, 30, 45, 60];

fn default_poll_interval_minutes() -> u32 {
    DEFAULT_POLL_INTERVAL_MINUTES
}

fn is_false(value: &bool) -> bool {
    !value
}

/// The whole config. The file itself is read and written through `FileConfig`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Config {
    /// Auto-refresh interval (minutes).
    pub poll_interval_minutes: u32,
    /// Path to `gh`. If omitted, the Homebrew locations are searched.
    pub gh_path: Option<String>,
    /// Views per account / org. Only the searches these views need are fetched.
    pub owners: Vec<OwnerConfig>,
    /// Accounts / orgs whose tabs are hidden. They are not fetched even if listed in `owners`.
    pub hidden_owners: Vec<String>,
}

/// Filters for which issues / PRs to fetch. When several are selected, items matching any of them are fetched.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, Type,
)]
#[serde(rename_all = "camelCase")]
pub enum Condition {
    /// Everything open. If selected along with other filters, only this one is used.
    All,
    /// Created by me.
    Author,
    /// Assigned to me.
    Assignee,
    /// Review requested from me (PRs only).
    ReviewRequested,
}

impl Condition {
    /// Qualifier added to the search query. `All` adds nothing.
    fn qualifier(self) -> Option<&'static str> {
        match self {
            Condition::All => None,
            Condition::Author => Some("author:@me"),
            Condition::Assignee => Some("assignee:@me"),
            Condition::ReviewRequested => Some("review-requested:@me"),
        }
    }

    /// Marker shown on list rows when two or more filters are selected. It goes before the title, so it uses a short role name
    /// ("Review requested" would be too long and push the start of the title to the right, so review requests use "Reviewer").
    fn tag(self) -> &'static str {
        match self {
            Condition::All => "All",
            Condition::Author => "Author",
            Condition::Assignee => "Assignee",
            Condition::ReviewRequested => "Reviewer",
        }
    }

    /// Name used for the first view made from the filters. Matches the wording in the view editor.
    fn label(self) -> &'static str {
        match self {
            Condition::All => "All open",
            Condition::Author => "Created by me",
            Condition::Assignee => "Assigned to me",
            Condition::ReviewRequested => "Review requested",
        }
    }

    fn applies_to(self, kind: ItemKind) -> bool {
        self != Condition::ReviewRequested || kind == ItemKind::Prs
    }

    /// Whether an issue you just created meets it. You are its author.
    fn finds_created(self, issue: &Item) -> bool {
        match self {
            Condition::All => true,
            Condition::Author => issue.author.is_some(),
            Condition::Assignee => issue.author.as_ref().is_some_and(|me| {
                issue
                    .assignees
                    .iter()
                    .any(|a| a.login.eq_ignore_ascii_case(&me.login))
            }),
            Condition::ReviewRequested => false,
        }
    }
}

/// A named set of conditions. Each owner has its own views for issues and for PRs.
///
/// `all_repos`, `repos` and `conditions` decide which searches are sent to GitHub. The rest only narrow down
/// the fetched results inside the app, so views that differ only in those share the same searches.
/// Within one of those fields an item matches any of the values; the fields are combined with AND.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct View {
    /// Unique among the owner's views of the same kind (case-insensitive).
    pub name: String,
    /// Whether to fetch all repositories (including ones added later). If `true`, `repos` is not used.
    pub all_repos: bool,
    /// Names of the repositories to fetch (without the owner part).
    pub repos: Vec<String>,
    pub conditions: Vec<Condition>,
    pub labels: Vec<String>,
    pub authors: Vec<String>,
    pub assignees: Vec<String>,
    /// Logins or team names (PRs only).
    pub reviewers: Vec<String>,
    /// Project names (issues only).
    pub projects: Vec<String>,
    /// Also match issues that are not in any project (issues only).
    pub no_project: bool,
}

/// Views of one owner (account or org).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OwnerConfig {
    /// Login name of the account or org.
    pub owner: String,
    pub issues: Vec<View>,
    pub prs: Vec<View>,
    /// Order of repositories in the sidebar (`owner/name`). Repositories not listed here follow in name order.
    pub repo_order: Vec<String>,
}

/// Repositories and filters chosen when setting up a tab. The first views are made from them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    pub all_repos: bool,
    pub repos: Vec<String>,
    pub conditions: Vec<Condition>,
}

/// A search query to run and the marker to put on rows it finds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuerySpec {
    /// The complete query. Views that need the same search get exactly the same string, so it also identifies the search.
    pub query: String,
    pub tag: Option<String>,
}

/// Sorts the filters and removes duplicates. If `All` is present, keeps only that.
fn normalize_conditions(conditions: &mut Vec<Condition>) {
    conditions.sort_unstable();
    conditions.dedup();
    if conditions.contains(&Condition::All) {
        *conditions = vec![Condition::All];
    }
}

/// Removes duplicates (keeping first-occurrence order).
fn dedup_keep_order(values: &mut Vec<String>) {
    let mut seen = std::collections::HashSet::new();
    values.retain(|v| seen.insert(v.to_lowercase()));
}

/// Trims the names, and removes empty and duplicate ones.
fn normalize_names(values: &mut Vec<String>) {
    for value in values.iter_mut() {
        *value = value.trim().to_string();
    }
    values.retain(|v| !v.is_empty());
    dedup_keep_order(values);
}

/// Whether two view names are the same (case-insensitive).
fn same_name(a: &str, b: &str) -> bool {
    a.trim().to_lowercase() == b.trim().to_lowercase()
}

impl View {
    fn normalize(&mut self) {
        self.name = self.name.trim().to_string();
        normalize_conditions(&mut self.conditions);
        if self.all_repos {
            self.repos.clear();
        }
        dedup_keep_order(&mut self.repos);
        for values in [
            &mut self.labels,
            &mut self.authors,
            &mut self.assignees,
            &mut self.reviewers,
            &mut self.projects,
        ] {
            normalize_names(values);
        }
    }

    /// Whether the fetched results are narrowed down further inside the app.
    pub fn has_filters(&self) -> bool {
        self.no_project
            || [
                &self.labels,
                &self.authors,
                &self.assignees,
                &self.reviewers,
                &self.projects,
            ]
            .iter()
            .any(|values| !values.is_empty())
    }

    /// The first view for `kind`, named after its filters. `None` if no filter applies to the kind.
    fn initial(selection: &Selection, kind: ItemKind) -> Option<View> {
        let mut conditions = selection.conditions.clone();
        normalize_conditions(&mut conditions);
        conditions.retain(|c| c.applies_to(kind));
        if conditions.is_empty() {
            return None;
        }
        let mut view = View {
            name: conditions
                .iter()
                .map(|c| c.label())
                .collect::<Vec<_>>()
                .join(", "),
            all_repos: selection.all_repos,
            repos: selection.repos.clone(),
            conditions,
            ..View::default()
        };
        view.normalize();
        Some(view)
    }

    /// Search queries for the view. Empty if there are no repositories or no filters.
    ///
    /// - For all repositories, uses `user:owner` (works for orgs too); for selected repositories, lists `repo:owner/name` entries.
    ///   Space-separated `repo:` qualifiers mean OR. GitHub ignores their order and case, so both are unified here
    ///   to keep equivalent views on the same search.
    /// - One query per filter; results are merged with duplicates removed. With two or more filters, rows get the filter's marker.
    /// - Most recently updated first, so that the newest items are kept when there are more than GitHub returns.
    pub fn queries(&self, owner: &str, kind: ItemKind) -> Vec<QuerySpec> {
        self.condition_queries(owner, kind)
            .into_iter()
            .map(|(_, spec)| spec)
            .collect()
    }

    /// Whether the view fetches the repository (`owner/name`).
    fn covers(&self, owner: &str, repository: &str) -> bool {
        repository.split_once('/').is_some_and(|(login, name)| {
            login.eq_ignore_ascii_case(owner)
                && (self.all_repos || self.repos.iter().any(|r| r.eq_ignore_ascii_case(name)))
        })
    }

    /// `queries`, with the filter each one is for.
    fn condition_queries(&self, owner: &str, kind: ItemKind) -> Vec<(Condition, QuerySpec)> {
        let owner = owner.to_lowercase();
        let scope = if self.all_repos {
            format!("user:{owner}")
        } else {
            let mut repos: Vec<String> = self.repos.iter().map(|r| r.to_lowercase()).collect();
            repos.sort_unstable();
            repos.dedup();
            repos
                .iter()
                .map(|name| format!("repo:{owner}/{name}"))
                .collect::<Vec<_>>()
                .join(" ")
        };
        if scope.is_empty() {
            return Vec::new();
        }

        let mut conditions = self.conditions.clone();
        normalize_conditions(&mut conditions);
        conditions.retain(|c| c.applies_to(kind));
        let tagged = conditions.len() > 1;
        conditions
            .into_iter()
            .map(|condition| {
                let query = match condition.qualifier() {
                    Some(qualifier) => format!("is:open {scope} {qualifier} sort:updated-desc"),
                    None => format!("is:open {scope} sort:updated-desc"),
                };
                let spec = QuerySpec {
                    query: with_kind(&query, kind),
                    tag: tagged.then(|| condition.tag().to_string()),
                };
                (condition, spec)
            })
            .collect()
    }

    fn validate(&self, owner: &str, kind: ItemKind) -> Result<(), AppError> {
        if self.name.trim().is_empty() {
            return Err(AppError::Config(format!("a view of {owner} has no name")));
        }
        let at = format!("view \"{}\" of {owner}", self.name);
        if self.conditions.is_empty() {
            return Err(AppError::Config(format!("conditions for {at} is empty")));
        }
        if !self.all_repos && self.repos.is_empty() {
            return Err(AppError::Config(format!(
                "repos for {at} is empty (use allRepos: true for all repositories)"
            )));
        }
        if self
            .repos
            .iter()
            .any(|r| r.trim().is_empty() || r.contains(['/', ' ']))
        {
            return Err(AppError::Config(format!(
                "repos for {at} must contain only repository names, without the owner"
            )));
        }
        let not_applicable = match kind {
            ItemKind::Issues if self.conditions.contains(&Condition::ReviewRequested) => {
                Some("reviewRequested applies to PRs only")
            }
            ItemKind::Issues if !self.reviewers.is_empty() => Some("reviewers applies to PRs only"),
            ItemKind::Prs if !self.projects.is_empty() || self.no_project => {
                Some("projects and noProject apply to issues only")
            }
            _ => None,
        };
        match not_applicable {
            Some(message) => Err(AppError::Config(format!("{at}: {message}"))),
            None => Ok(()),
        }
    }
}

impl OwnerConfig {
    fn new(owner: &str) -> Self {
        OwnerConfig {
            owner: owner.to_string(),
            issues: Vec::new(),
            prs: Vec::new(),
            repo_order: Vec::new(),
        }
    }

    /// Makes the first views (one for issues and one for PRs) from the chosen repositories and filters.
    fn with_initial_views(owner: &str, selection: &Selection) -> Self {
        OwnerConfig {
            issues: View::initial(selection, ItemKind::Issues)
                .into_iter()
                .collect(),
            prs: View::initial(selection, ItemKind::Prs)
                .into_iter()
                .collect(),
            ..OwnerConfig::new(owner)
        }
    }

    pub fn views(&self, kind: ItemKind) -> &[View] {
        match kind {
            ItemKind::Issues => &self.issues,
            ItemKind::Prs => &self.prs,
        }
    }

    fn views_mut(&mut self, kind: ItemKind) -> &mut Vec<View> {
        match kind {
            ItemKind::Issues => &mut self.issues,
            ItemKind::Prs => &mut self.prs,
        }
    }

    pub fn view(&self, kind: ItemKind, name: &str) -> Option<&View> {
        self.views(kind).iter().find(|v| same_name(&v.name, name))
    }

    fn has_views(&self) -> bool {
        ItemKind::ALL
            .into_iter()
            .any(|kind| !self.views(kind).is_empty())
    }

    fn normalize(&mut self) {
        for view in self.issues.iter_mut().chain(&mut self.prs) {
            view.normalize();
        }
        dedup_keep_order(&mut self.repo_order);
    }
}

impl Config {
    /// Parses the YAML and validates the values. The old formats are converted to the new format.
    #[cfg(test)]
    pub fn parse(yaml: &str) -> Result<Self, AppError> {
        parse_file(yaml).map(|(config, _)| config)
    }

    fn validate(&self) -> Result<(), AppError> {
        if self.poll_interval_minutes == 0 {
            return Err(AppError::Config(
                "pollIntervalMinutes must be 1 or more".into(),
            ));
        }
        let mut seen = std::collections::HashSet::new();
        for (i, owner) in self.owners.iter().enumerate() {
            let name = owner.owner.trim();
            if name.is_empty() || name.contains(['/', ' ']) {
                return Err(AppError::Config(format!(
                    "owner of owners entry #{} is invalid",
                    i + 1
                )));
            }
            if !seen.insert(name.to_lowercase()) {
                return Err(AppError::Config(format!("{name} appears twice in owners")));
            }
            for kind in ItemKind::ALL {
                let mut names = std::collections::HashSet::new();
                for view in owner.views(kind) {
                    view.validate(name, kind)?;
                    if !names.insert(view.name.trim().to_lowercase()) {
                        return Err(AppError::Config(format!(
                            "{name} has two {} views named \"{}\"",
                            match kind {
                                ItemKind::Issues => "issue",
                                ItemKind::Prs => "PR",
                            },
                            view.name
                        )));
                    }
                }
            }
        }
        if self
            .hidden_owners
            .iter()
            .any(|o| o.trim().is_empty() || o.contains(['/', ' ']))
        {
            return Err(AppError::Config(
                "hiddenOwners must contain only account / org login names".into(),
            ));
        }
        Ok(())
    }

    /// Whether the owner's tab is hidden (case-insensitive).
    pub fn is_hidden(&self, owner: &str) -> bool {
        self.hidden_owners
            .iter()
            .any(|o| o.eq_ignore_ascii_case(owner))
    }

    /// Toggles whether a tab is shown. The views (`owners`) are kept, so showing it again resumes fetching as before.
    pub fn set_hidden(&mut self, owner: &str, hidden: bool) -> Result<(), AppError> {
        self.hidden_owners
            .retain(|o| !o.eq_ignore_ascii_case(owner));
        if hidden {
            self.hidden_owners.push(owner.to_string());
            self.hidden_owners.sort_by_key(|o| o.to_lowercase());
        }
        self.validate()
    }

    /// Settings for an owner (case-insensitive).
    pub fn owner(&self, owner: &str) -> Option<&OwnerConfig> {
        self.owners
            .iter()
            .find(|o| o.owner.eq_ignore_ascii_case(owner))
    }

    /// Queries of the views that find an issue you just created, once GitHub's search knows it.
    pub fn queries_finding_created(&self, issue: &Item) -> HashSet<String> {
        self.owners
            .iter()
            .flat_map(|owner| owner.issues.iter().map(move |view| (&owner.owner, view)))
            .filter(|(owner, view)| view.covers(owner, &issue.repository))
            .flat_map(|(owner, view)| view.condition_queries(owner, ItemKind::Issues))
            .filter(|(condition, _)| condition.finds_created(issue))
            .map(|(_, spec)| spec.query)
            .collect()
    }

    /// Changes to the auto-refresh interval chosen in the UI. Values not among the UI choices (`POLL_INTERVAL_CHOICES`) are rejected.
    pub fn set_poll_interval(&mut self, minutes: u32) -> Result<(), AppError> {
        if !POLL_INTERVAL_CHOICES.contains(&minutes) {
            return Err(AppError::Config(format!(
                "Auto-refresh interval must be one of {POLL_INTERVAL_CHOICES:?} minutes"
            )));
        }
        self.poll_interval_minutes = minutes;
        self.validate()
    }

    /// Position of the owner's settings.
    fn owner_index(&self, owner: &str) -> Option<usize> {
        self.owners
            .iter()
            .position(|o| o.owner.eq_ignore_ascii_case(owner))
    }

    /// Sets up a tab that has no views yet, making its first views from what was chosen in the UI.
    pub fn set_up_owner(&mut self, owner: &str, selection: &Selection) -> Result<(), AppError> {
        // The issue views may end up empty (review requests only), so check the selection itself.
        if selection.conditions.is_empty() {
            return Err(AppError::Config(format!("conditions for {owner} is empty")));
        }
        match self.owner_index(owner) {
            Some(index) if self.owners[index].has_views() => {
                return Err(AppError::Config(format!("{owner} already has views")));
            }
            Some(index) => {
                let current = &self.owners[index];
                self.owners[index] = OwnerConfig {
                    repo_order: current.repo_order.clone(),
                    ..OwnerConfig::with_initial_views(&current.owner, selection)
                };
            }
            None => self
                .owners
                .push(OwnerConfig::with_initial_views(owner, selection)),
        }
        self.validate()
    }

    /// Adds a view, or replaces the one named `original` (keeping its position).
    pub fn set_view(
        &mut self,
        owner: &str,
        kind: ItemKind,
        original: Option<&str>,
        mut view: View,
    ) -> Result<(), AppError> {
        view.normalize();
        let index = self.owner_index(owner).unwrap_or_else(|| {
            self.owners.push(OwnerConfig::new(owner));
            self.owners.len() - 1
        });
        let views = self.owners[index].views_mut(kind);
        match original {
            Some(original) => {
                let target = views
                    .iter_mut()
                    .find(|v| same_name(&v.name, original))
                    .ok_or_else(|| {
                        AppError::Config(format!("view \"{original}\" no longer exists"))
                    })?;
                *target = view;
            }
            None => views.push(view),
        }
        self.validate()
    }

    /// Deletes a view. Deleting the owner's last view returns its tab to "not set up".
    pub fn delete_view(&mut self, owner: &str, kind: ItemKind, name: &str) -> Result<(), AppError> {
        if let Some(index) = self.owner_index(owner) {
            self.owners[index]
                .views_mut(kind)
                .retain(|v| !same_name(&v.name, name));
            if !self.owners[index].has_views() {
                self.owners.remove(index);
            }
        }
        self.validate()
    }

    /// The form written to the file (with an explanatory comment at the top).
    fn to_yaml(&self, header: &str) -> Result<String, AppError> {
        let body = serde_saphyr::to_string(&FileConfig::from(self))
            .map_err(|e| AppError::Unexpected(format!("Cannot serialize the config: {e}")))?;
        Ok(format!("{header}{body}"))
    }
}

/// Config with no owners (used when the config file cannot be read, or on first launch).
impl Default for Config {
    fn default() -> Self {
        Config {
            poll_interval_minutes: DEFAULT_POLL_INTERVAL_MINUTES,
            gh_path: None,
            owners: Vec::new(),
            hidden_owners: Vec::new(),
        }
    }
}

const FILE_HEADER: &str = "\
# Skysight config file. Changes are reloaded automatically when saved.
# Views can be created and edited in the app. Saving them there writes to this file.
# - Each owner (account or org) in owners has its own views under issues and prs. A view has a name,
#   repos (repository names) or allRepos: true (all), and conditions (all / author / assignee / reviewRequested).
# - A view can also be narrowed down by labels, authors, assignees, reviewers (prs only), and
#   projects / noProject: true (issues only). These don't use any extra API points.
# - repoOrder sets the order of repositories in the sidebar (e.g. [owner/web, owner/api]).
# - Accounts / orgs listed in hiddenOwners get no tab and are not fetched (this can also be toggled from the menu at the right end of the tab row).
";

// ---- The file's format ----

/// The config file as written in YAML. Also accepts the older formats when reading.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FileConfig {
    #[serde(default = "default_poll_interval_minutes")]
    poll_interval_minutes: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    gh_path: Option<String>,
    #[serde(default)]
    owners: Vec<FileOwner>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    hidden_owners: Vec<String>,
    /// No longer used (every search now fetches all it can). Accepted so that older files can still be read.
    #[serde(default, rename = "maxItemsPerQuery", skip_serializing)]
    _max_items_per_query: Option<IgnoredAny>,
    /// Old format (search queries per section).
    #[serde(default, skip_serializing)]
    sections: Vec<LegacySection>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FileOwner {
    owner: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    issues: Vec<FileView>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    prs: Vec<FileView>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    repo_order: Vec<String>,
    /// Old format (one set of repositories and filters per owner, before views).
    #[serde(default, skip_serializing)]
    all_repos: Option<bool>,
    #[serde(default, skip_serializing)]
    repos: Option<Vec<String>>,
    #[serde(default, skip_serializing)]
    conditions: Option<Vec<Condition>>,
}

/// A view in the file. The same as `View`, except that unused fields are left out.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FileView {
    name: String,
    #[serde(default, skip_serializing_if = "is_false")]
    all_repos: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    repos: Vec<String>,
    conditions: Vec<Condition>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    labels: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    authors: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    assignees: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    reviewers: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    projects: Vec<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    no_project: bool,
}

impl From<FileView> for View {
    fn from(v: FileView) -> Self {
        View {
            name: v.name,
            all_repos: v.all_repos,
            repos: v.repos,
            conditions: v.conditions,
            labels: v.labels,
            authors: v.authors,
            assignees: v.assignees,
            reviewers: v.reviewers,
            projects: v.projects,
            no_project: v.no_project,
        }
    }
}

impl From<&View> for FileView {
    fn from(v: &View) -> Self {
        let v = v.clone();
        FileView {
            name: v.name,
            all_repos: v.all_repos,
            repos: v.repos,
            conditions: v.conditions,
            labels: v.labels,
            authors: v.authors,
            assignees: v.assignees,
            reviewers: v.reviewers,
            projects: v.projects,
            no_project: v.no_project,
        }
    }
}

impl From<&Config> for FileConfig {
    fn from(config: &Config) -> Self {
        FileConfig {
            poll_interval_minutes: config.poll_interval_minutes,
            gh_path: config.gh_path.clone(),
            owners: config
                .owners
                .iter()
                .map(|o| FileOwner {
                    owner: o.owner.clone(),
                    issues: o.issues.iter().map(FileView::from).collect(),
                    prs: o.prs.iter().map(FileView::from).collect(),
                    repo_order: o.repo_order.clone(),
                    all_repos: None,
                    repos: None,
                    conditions: None,
                })
                .collect(),
            hidden_owners: config.hidden_owners.clone(),
            _max_items_per_query: None,
            sections: Vec::new(),
        }
    }
}

impl FileOwner {
    /// Also returns `true` if it was in the old format (before views). Its repositories and filters become the first views.
    fn into_owner(self) -> Result<(OwnerConfig, bool), AppError> {
        let legacy = self.all_repos.is_some() || self.repos.is_some() || self.conditions.is_some();
        if !legacy {
            let mut owner = OwnerConfig {
                owner: self.owner,
                issues: self.issues.into_iter().map(View::from).collect(),
                prs: self.prs.into_iter().map(View::from).collect(),
                repo_order: self.repo_order,
            };
            owner.normalize();
            return Ok((owner, false));
        }

        let name = self.owner;
        if !self.issues.is_empty() || !self.prs.is_empty() {
            return Err(AppError::Config(format!(
                "write allRepos, repos and conditions for {name} inside each view (issues / prs)"
            )));
        }
        let selection = Selection {
            all_repos: self.all_repos.unwrap_or_default(),
            repos: self.repos.unwrap_or_default(),
            conditions: self.conditions.unwrap_or_default(),
        };
        if selection.conditions.is_empty() {
            return Err(AppError::Config(format!("conditions for {name} is empty")));
        }
        let mut owner = OwnerConfig {
            repo_order: self.repo_order,
            ..OwnerConfig::with_initial_views(&name, &selection)
        };
        owner.normalize();
        Ok((owner, true))
    }
}

// ---- Conversion from the old format (search queries per section) ----

/// An old-format section (a tab defined by search queries, before tabs became per owner).
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacySection {
    #[serde(default)]
    repo_order: Vec<String>,
    #[serde(default)]
    issues: Vec<LegacyQuery>,
    #[serde(default)]
    prs: Vec<LegacyQuery>,
}

/// An old-format query. It could be written as a plain string or as a `query` and `tag` pair.
#[derive(Deserialize)]
#[serde(untagged)]
enum LegacyQuery {
    Plain(String),
    Tagged { query: String },
}

impl LegacyQuery {
    fn query(&self) -> &str {
        match self {
            LegacyQuery::Plain(query) | LegacyQuery::Tagged { query } => query,
        }
    }
}

/// Converts old-format queries to per-owner settings.
///
/// - `repo:owner/name` becomes that repository; `org:owner` / `user:owner` becomes all repositories.
/// - `author:@me` / `assignee:@me` / `review-requested:@me` become filters; if none is present, "all" is used.
/// - Other qualifiers (such as `label:`) are not carried over. Queries whose owner cannot be determined are dropped.
fn migrate_sections(sections: &[LegacySection]) -> Vec<OwnerConfig> {
    /// What the queries found so far say about one owner.
    struct Found {
        owner: String,
        selection: Selection,
        repo_order: Vec<String>,
    }

    /// Position of the owner's entry. Adds one if missing.
    fn entry(owners: &mut Vec<Found>, owner: &str) -> usize {
        match owners
            .iter()
            .position(|o| o.owner.eq_ignore_ascii_case(owner))
        {
            Some(index) => index,
            None => {
                owners.push(Found {
                    owner: owner.to_string(),
                    selection: Selection {
                        all_repos: false,
                        repos: Vec::new(),
                        conditions: Vec::new(),
                    },
                    repo_order: Vec::new(),
                });
                owners.len() - 1
            }
        }
    }

    let mut owners: Vec<Found> = Vec::new();

    for section in sections {
        for query in section.issues.iter().chain(&section.prs) {
            let mut conditions = Vec::new();
            let mut repos: Vec<(&str, &str)> = Vec::new();
            let mut whole: Vec<&str> = Vec::new();
            for token in query.query().split_whitespace() {
                if let Some(repo) = token.strip_prefix("repo:") {
                    if let Some((owner, name)) = repo.split_once('/')
                        && !owner.is_empty()
                        && !name.is_empty()
                    {
                        repos.push((owner, name));
                    }
                } else if let Some(owner) = token
                    .strip_prefix("org:")
                    .or_else(|| token.strip_prefix("user:"))
                {
                    // Forms like `user:@me` don't identify an owner, so drop them.
                    if !owner.is_empty() && !owner.starts_with('@') {
                        whole.push(owner);
                    }
                } else {
                    match token {
                        "author:@me" => conditions.push(Condition::Author),
                        "assignee:@me" => conditions.push(Condition::Assignee),
                        "review-requested:@me" => conditions.push(Condition::ReviewRequested),
                        _ => {}
                    }
                }
            }
            if conditions.is_empty() {
                conditions.push(Condition::All);
            }

            for owner in whole {
                let index = entry(&mut owners, owner);
                owners[index].selection.all_repos = true;
                owners[index].selection.conditions.extend(&conditions);
            }
            for (owner, name) in repos {
                let index = entry(&mut owners, owner);
                owners[index].selection.repos.push(name.to_string());
                owners[index].selection.conditions.extend(&conditions);
            }
        }

        for repo in &section.repo_order {
            if let Some((owner, _)) = repo.split_once('/')
                && let Some(target) = owners
                    .iter_mut()
                    .find(|o| o.owner.eq_ignore_ascii_case(owner))
            {
                target.repo_order.push(repo.clone());
            }
        }
    }

    owners
        .into_iter()
        .map(|found| {
            let mut owner = OwnerConfig {
                repo_order: found.repo_order,
                ..OwnerConfig::with_initial_views(&found.owner, &found.selection)
            };
            owner.normalize();
            owner
        })
        .collect()
}

/// Parses the YAML and validates the values. Also returns `true` if the old format was converted (so the file gets rewritten).
fn parse_file(yaml: &str) -> Result<(Config, bool), AppError> {
    let file: FileConfig =
        serde_saphyr::from_str(yaml).map_err(|e| AppError::Config(e.to_string()))?;
    let mut migrated = !file.sections.is_empty();
    let mut owners = Vec::new();
    for owner in file.owners {
        let (owner, converted) = owner.into_owner()?;
        migrated |= converted;
        owners.push(owner);
    }
    for owner in migrate_sections(&file.sections) {
        if !owners
            .iter()
            .any(|o| o.owner.eq_ignore_ascii_case(&owner.owner))
        {
            owners.push(owner);
        }
    }
    let config = Config {
        poll_interval_minutes: file.poll_interval_minutes,
        gh_path: file.gh_path,
        owners,
        hidden_owners: file.hidden_owners,
    };
    config.validate()?;
    Ok((config, migrated))
}

// ---- Importing the gh-dash config (F9) ----

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GhDashConfig {
    #[serde(default)]
    pr_sections: Vec<GhDashSection>,
    #[serde(default)]
    issues_sections: Vec<GhDashSection>,
}

#[derive(Deserialize)]
struct GhDashSection {
    #[serde(default)]
    filters: String,
}

/// Builds per-owner settings from the search queries in gh-dash's `prSections` / `issuesSections` (converted the same way as `migrate_sections`).
fn import_gh_dash(yaml: &str) -> Result<Config, AppError> {
    let gh: GhDashConfig = serde_saphyr::from_str(yaml)
        .map_err(|e| AppError::Config(format!("Cannot read the gh-dash config: {e}")))?;
    let sections: Vec<LegacySection> = gh
        .issues_sections
        .into_iter()
        .chain(gh.pr_sections)
        .map(|s| LegacySection {
            repo_order: Vec::new(),
            issues: vec![LegacyQuery::Plain(s.filters)],
            prs: Vec::new(),
        })
        .collect();
    let config = Config {
        owners: migrate_sections(&sections),
        ..Config::default()
    };
    config.validate()?;
    Ok(config)
}

// ---- File locations and reading / writing ----

fn home_dir() -> Result<PathBuf, AppError> {
    std::env::home_dir()
        .ok_or_else(|| AppError::Unexpected("Cannot determine the home directory".into()))
}

/// Location of the config file.
pub fn config_path() -> Result<PathBuf, AppError> {
    Ok(home_dir()?.join(".config/skysight/config.yml"))
}

/// Location of the gh-dash config file to import from.
pub fn gh_dash_path() -> Result<PathBuf, AppError> {
    Ok(home_dir()?.join(".config/gh-dash/config.yml"))
}

/// Modification time of the config file (used to watch for changes). `None` if the file does not exist.
pub fn modified_at(path: &Path) -> Option<SystemTime> {
    std::fs::metadata(path).and_then(|m| m.modified()).ok()
}

fn write(path: &Path, config: &Config, header: &str) -> Result<(), AppError> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)
            .map_err(|e| AppError::Config(format!("Cannot create {}: {e}", dir.display())))?;
    }
    std::fs::write(path, config.to_yaml(header)?)
        .map_err(|e| AppError::Config(format!("Cannot write to {}: {e}", path.display())))
}

/// Writes to the config file (when saving what was chosen in the UI). Hand-written comments other than the header are not kept.
pub fn save(path: &Path, config: &Config) -> Result<(), AppError> {
    write(path, config, &format!("{FILE_HEADER}\n"))
}

/// Reads the config file. If it is in the old format, converts it to the new format and rewrites it.
pub fn load(path: &Path) -> Result<Config, AppError> {
    let yaml = std::fs::read_to_string(path)
        .map_err(|e| AppError::Config(format!("Cannot read {}: {e}", path.display())))?;
    let (config, migrated) = parse_file(&yaml)?;
    if migrated {
        write(
            path,
            &config,
            &format!("{FILE_HEADER}# Converted from the previous format.\n\n"),
        )?;
    }
    Ok(config)
}

/// Reads the config file. If it doesn't exist, imports the gh-dash config (`gh_dash`) or writes a config with no owners, then reads it.
pub fn load_or_create(path: &Path, gh_dash: &Path) -> Result<Config, AppError> {
    if path.exists() {
        return load(path);
    }

    let (config, header) = match std::fs::read_to_string(gh_dash) {
        Ok(yaml) => (
            import_gh_dash(&yaml)?,
            format!("{FILE_HEADER}# Imported from {}.\n\n", gh_dash.display()),
        ),
        Err(_) => (Config::default(), format!("{FILE_HEADER}\n")),
    };
    write(path, &config, &header)?;
    Ok(config)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn selection(all_repos: bool, repos: &[&str], conditions: &[Condition]) -> Selection {
        Selection {
            all_repos,
            repos: repos.iter().map(|r| r.to_string()).collect(),
            conditions: conditions.to_vec(),
        }
    }

    /// An owner with the first views made from the given repositories and filters.
    fn owner(name: &str, all_repos: bool, repos: &[&str], conditions: &[Condition]) -> OwnerConfig {
        OwnerConfig::with_initial_views(name, &selection(all_repos, repos, conditions))
    }

    fn view(name: &str, all_repos: bool, repos: &[&str], conditions: &[Condition]) -> View {
        View {
            name: name.into(),
            all_repos,
            repos: repos.iter().map(|r| r.to_string()).collect(),
            conditions: conditions.to_vec(),
            ..View::default()
        }
    }

    fn strings(values: &[&str]) -> Vec<String> {
        values.iter().map(|v| v.to_string()).collect()
    }

    const VIEWS: &str = r#"
pollIntervalMinutes: 10
ghPath: /usr/bin/gh
owners:
  - owner: novaworks-team
    issues:
      - name: " My bugs "
        repos: [studio]
        conditions: [assignee]
        labels: [bug, Bug, " "]
        projects: [Roadmap]
        noProject: true
    prs:
      - name: Mine
        allRepos: true
        conditions: [author]
      - name: To review
        repos: [studio]
        conditions: [reviewRequested]
        authors: [alice]
        assignees: [bob]
        reviewers: [web-team]
    repoOrder: [novaworks-team/studio]
"#;

    #[test]
    fn parses_views() {
        let (config, migrated) = parse_file(VIEWS).unwrap();
        assert!(!migrated);
        assert_eq!(config.poll_interval_minutes, 10);
        assert_eq!(config.gh_path.as_deref(), Some("/usr/bin/gh"));
        let owner = config.owner("NOVAWORKS-team").expect("case-insensitive");
        assert_eq!(
            owner.issues,
            vec![View {
                labels: strings(&["bug"]),
                projects: strings(&["Roadmap"]),
                no_project: true,
                ..view("My bugs", false, &["studio"], &[Condition::Assignee])
            }]
        );
        assert_eq!(
            owner.prs,
            vec![
                view("Mine", true, &[], &[Condition::Author]),
                View {
                    authors: strings(&["alice"]),
                    assignees: strings(&["bob"]),
                    reviewers: strings(&["web-team"]),
                    ..view(
                        "To review",
                        false,
                        &["studio"],
                        &[Condition::ReviewRequested]
                    )
                }
            ]
        );
        assert_eq!(owner.repo_order, vec!["novaworks-team/studio"]);
        assert!(owner.view(ItemKind::Prs, "to REVIEW").is_some());
        assert!(owner.view(ItemKind::Issues, "To review").is_none());

        // It is written back in the same form, and "No project" stays readable.
        let yaml = config.to_yaml(FILE_HEADER).unwrap();
        assert!(yaml.contains("noProject: true"), "{yaml}");
        assert_eq!(Config::parse(&yaml).unwrap(), config);
    }

    /// The format before views: one set of repositories and filters per owner.
    const BEFORE_VIEWS: &str = r"
pollIntervalMinutes: 10
maxItemsPerQuery: 50
owners:
  - owner: novaworks-team
    repos: [studio]
    conditions: [reviewRequested, author]
    repoOrder: [novaworks-team/studio]
  - owner: apsis-org
    allRepos: true
    conditions: [all]
  - owner: reviews-only
    allRepos: true
    conditions: [reviewRequested]
hiddenOwners: [apsis-org]
";

    #[test]
    fn converts_selections_to_first_views() {
        let (config, migrated) = parse_file(BEFORE_VIEWS).unwrap();
        assert!(migrated);
        assert_eq!(config.poll_interval_minutes, 10);
        assert_eq!(config.hidden_owners, vec!["apsis-org"]);
        assert_eq!(
            config.owners,
            vec![
                OwnerConfig {
                    owner: "novaworks-team".into(),
                    // Review requests apply to PRs only.
                    issues: vec![view(
                        "Created by me",
                        false,
                        &["studio"],
                        &[Condition::Author]
                    )],
                    prs: vec![view(
                        "Created by me, Review requested",
                        false,
                        &["studio"],
                        &[Condition::Author, Condition::ReviewRequested]
                    )],
                    repo_order: strings(&["novaworks-team/studio"]),
                },
                OwnerConfig {
                    issues: vec![view("All open", true, &[], &[Condition::All])],
                    prs: vec![view("All open", true, &[], &[Condition::All])],
                    ..OwnerConfig::new("apsis-org")
                },
                OwnerConfig {
                    prs: vec![view(
                        "Review requested",
                        true,
                        &[],
                        &[Condition::ReviewRequested]
                    )],
                    ..OwnerConfig::new("reviews-only")
                },
            ]
        );
    }

    #[test]
    fn rewrites_the_file_from_before_views() {
        let dir = temp_dir("before-views");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.yml");
        std::fs::write(&path, BEFORE_VIEWS).unwrap();

        let config = load(&path).unwrap();
        let written = std::fs::read_to_string(&path).unwrap();
        assert!(!written.contains("maxItemsPerQuery"), "{written}");
        let (reread, migrated) = parse_file(&written).unwrap();
        assert!(!migrated, "converted only once");
        assert_eq!(reread, config);

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn fills_defaults() {
        let config = Config::parse("owners: []\n").unwrap();
        assert_eq!(config.poll_interval_minutes, DEFAULT_POLL_INTERVAL_MINUTES);
        assert_eq!(config.gh_path, None);
        assert_eq!(Config::parse("").unwrap(), Config::default());
        // `maxItemsPerQuery` from older files is ignored, whatever its value.
        assert_eq!(
            Config::parse("maxItemsPerQuery: 500\n").unwrap(),
            Config::default()
        );
    }

    #[test]
    fn rejects_invalid_values() {
        let invalid = [
            "pollIntervalMinutes: 0\n",
            "owners:\n  - owner: ''\n    allRepos: true\n    conditions: [all]\n",
            "owners:\n  - owner: a/b\n    allRepos: true\n    conditions: [all]\n",
            "owners:\n  - owner: a\n    allRepos: true\n    conditions: []\n",
            "owners:\n  - owner: a\n    conditions: [all]\n",
            "owners:\n  - owner: a\n    repos: [a/b]\n    conditions: [all]\n",
            "owners:\n  - owner: a\n    repos: [b]\n    conditions: [mentions]\n",
            "owners:\n  - owner: a\n    allRepos: true\n    conditions: [all]\n  - owner: A\n    allRepos: true\n    conditions: [all]\n",
            // Views: no name, no conditions, no repositories, same name twice, filters that don't apply to the kind.
            "owners:\n  - owner: a\n    prs:\n      - {name: ' ', allRepos: true, conditions: [all]}\n",
            "owners:\n  - owner: a\n    prs:\n      - {name: x, allRepos: true, conditions: []}\n",
            "owners:\n  - owner: a\n    prs:\n      - {name: x, conditions: [all]}\n",
            "owners:\n  - owner: a\n    prs:\n      - {name: x, repos: [a/b], conditions: [all]}\n",
            "owners:\n  - owner: a\n    prs:\n      - {name: x, allRepos: true, conditions: [all]}\n      - {name: X, allRepos: true, conditions: [author]}\n",
            "owners:\n  - owner: a\n    prs:\n      - {name: x, allRepos: true, conditions: [all], projects: [p]}\n",
            "owners:\n  - owner: a\n    prs:\n      - {name: x, allRepos: true, conditions: [all], noProject: true}\n",
            "owners:\n  - owner: a\n    issues:\n      - {name: x, allRepos: true, conditions: [all], reviewers: [r]}\n",
            "owners:\n  - owner: a\n    issues:\n      - {name: x, allRepos: true, conditions: [reviewRequested]}\n",
            // Old and new formats mixed for one owner.
            "owners:\n  - owner: a\n    allRepos: true\n    conditions: [all]\n    prs:\n      - {name: x, allRepos: true, conditions: [all]}\n",
            // Unknown fields are errors, so typos get noticed.
            "pollIntervalMinute: 5\n",
            "owners:\n  - owner: a\n    repo: [b]\n    conditions: [all]\n",
        ];
        for yaml in invalid {
            assert!(
                matches!(Config::parse(yaml), Err(AppError::Config(_))),
                "{yaml:?} should be an error"
            );
        }
    }

    #[test]
    fn builds_queries_for_each_condition() {
        let selected = view(
            "x",
            false,
            &["studio", "ledger"],
            &[Condition::ReviewRequested, Condition::Author],
        );
        let spec = |query: &str, tag: Option<&str>| QuerySpec {
            query: query.into(),
            tag: tag.map(String::from),
        };
        assert_eq!(
            selected.queries("novaworks-team", ItemKind::Prs),
            vec![
                spec(
                    "is:pr is:open repo:novaworks-team/ledger repo:novaworks-team/studio author:@me sort:updated-desc",
                    Some("Author")
                ),
                spec(
                    "is:pr is:open repo:novaworks-team/ledger repo:novaworks-team/studio review-requested:@me sort:updated-desc",
                    Some("Reviewer")
                ),
            ]
        );
        // If only one filter applies, no marker is added.
        assert_eq!(
            view("x", false, &["studio"], &[Condition::Author]).queries("o", ItemKind::Issues),
            vec![spec(
                "is:issue is:open repo:o/studio author:@me sort:updated-desc",
                None
            )]
        );
    }

    #[test]
    fn builds_queries_for_all_repos_and_all_items() {
        let all = view(
            "x",
            true,
            &["ignored"],
            &[Condition::All, Condition::Author],
        );
        assert_eq!(
            all.queries("apsis-org", ItemKind::Issues),
            vec![QuerySpec {
                query: "is:issue is:open user:apsis-org sort:updated-desc".into(),
                tag: None
            }]
        );
        assert!(
            view("x", false, &[], &[Condition::All])
                .queries("o", ItemKind::Prs)
                .is_empty()
        );
    }

    #[test]
    fn finds_the_queries_that_will_have_a_created_issue() {
        use crate::github::Person;

        let config = Config::parse(
            "owners:
  - owner: Apsis-Org
    issues:
      - {name: All, allRepos: true, conditions: [all]}
      - {name: Mine, repos: [Web], conditions: [author, assignee]}
      - {name: Bugs, allRepos: true, conditions: [all], labels: [bug]}
      - {name: Other, repos: [api], conditions: [all]}
    prs:
      - {name: Mine, allRepos: true, conditions: [author]}
  - owner: other
    issues:
      - {name: All, allRepos: true, conditions: [all]}
      - {name: Web, repos: [web], conditions: [all]}
",
        )
        .unwrap();
        let person = |login: &str| Person {
            login: login.into(),
            avatar_url: None,
        };
        let found = |assignee: &str| {
            let mut issue = crate::cache::tests::item("new", "1");
            issue.repository = "apsis-org/web".into();
            issue.author = Some(person("Me"));
            issue.assignees = vec![person(assignee)];
            let mut queries: Vec<_> = config.queries_finding_created(&issue).into_iter().collect();
            queries.sort_unstable();
            queries
        };
        const ASSIGNED: &str = "is:issue is:open repo:apsis-org/web assignee:@me sort:updated-desc";
        const CREATED: &str = "is:issue is:open repo:apsis-org/web author:@me sort:updated-desc";
        const ALL: &str = "is:issue is:open user:apsis-org sort:updated-desc";
        assert_eq!(found("me"), [ASSIGNED, CREATED, ALL]);
        assert_eq!(found("someone"), [CREATED, ALL]);
    }

    #[test]
    fn equivalent_views_use_the_same_queries() {
        let base = view("a", false, &["Web", "api"], &[Condition::Author]);
        let other = View {
            labels: strings(&["bug"]),
            ..view("b", false, &["API", "web"], &[Condition::Author])
        };
        assert_eq!(
            base.queries("Apsis-Org", ItemKind::Prs),
            other.queries("apsis-org", ItemKind::Prs)
        );
    }

    #[test]
    fn hides_and_shows_owners() {
        let mut config = Config::parse(
            "owners:\n  - owner: a\n    allRepos: true\n    conditions: [all]\nhiddenOwners: [Meridian-Tech]\n",
        )
        .unwrap();
        assert!(config.is_hidden("meridian-tech"), "case-insensitive");
        assert!(!config.is_hidden("a"));

        config.set_hidden("a", true).unwrap();
        // Hiding the same owner twice keeps only one entry (with the casing passed last).
        config.set_hidden("A", true).unwrap();
        assert_eq!(config.hidden_owners, vec!["A", "Meridian-Tech"]);
        // Showing it again keeps the repositories and filters to fetch.
        config.set_hidden("MERIDIAN-TECH", false).unwrap();
        config.set_hidden("a", false).unwrap();
        assert!(config.hidden_owners.is_empty());
        assert!(config.owner("a").is_some());

        let yaml = config.to_yaml(FILE_HEADER).unwrap();
        assert!(!yaml.contains("\nhiddenOwners:"), "not written when empty");
        assert!(Config::parse("hiddenOwners: [a/b]\n").is_err());
    }

    #[test]
    fn sets_poll_interval_from_choices_only() {
        let mut config = Config::default();
        for minutes in POLL_INTERVAL_CHOICES {
            config.set_poll_interval(minutes).unwrap();
            assert_eq!(config.poll_interval_minutes, minutes);
        }
        // Values not among the choices are rejected and the previous value is kept.
        assert!(matches!(
            config.set_poll_interval(7),
            Err(AppError::Config(_))
        ));
        assert!(matches!(
            config.set_poll_interval(0),
            Err(AppError::Config(_))
        ));
        assert_eq!(config.poll_interval_minutes, 60);

        let yaml = config.to_yaml(FILE_HEADER).unwrap();
        assert_eq!(Config::parse(&yaml).unwrap().poll_interval_minutes, 60);
    }

    #[test]
    fn sets_up_an_owner() {
        let mut config = Config::default();
        let chosen = selection(
            false,
            &["b", "a", "b"],
            &[Condition::ReviewRequested, Condition::Author],
        );
        config.set_up_owner("Coralworks-Dev", &chosen).unwrap();
        assert_eq!(
            config.owners,
            vec![OwnerConfig {
                issues: vec![view(
                    "Created by me",
                    false,
                    &["b", "a"],
                    &[Condition::Author]
                )],
                prs: vec![view(
                    "Created by me, Review requested",
                    false,
                    &["b", "a"],
                    &[Condition::Author, Condition::ReviewRequested]
                )],
                ..OwnerConfig::new("Coralworks-Dev")
            }]
        );
        // Existing views are never overwritten.
        assert!(config.set_up_owner("coralworks-dev", &chosen).is_err());
        // A selection with no filters or no repositories is rejected.
        assert!(
            config
                .clone()
                .set_up_owner("x", &selection(true, &[], &[]))
                .is_err()
        );
        assert!(
            config
                .clone()
                .set_up_owner("x", &selection(false, &[], &[Condition::All]))
                .is_err()
        );
    }

    #[test]
    fn adds_changes_and_deletes_views() {
        let mut config = Config::default();
        let names = |config: &Config, kind| -> Vec<String> {
            config.owner("o").map_or(Vec::new(), |o| {
                o.views(kind).iter().map(|v| v.name.clone()).collect()
            })
        };
        let all = |name: &str| view(name, true, &["cleared"], &[Condition::All]);
        config
            .set_view("o", ItemKind::Prs, None, all(" a "))
            .unwrap();
        config.set_view("O", ItemKind::Prs, None, all("b")).unwrap();
        // The same name can be used for issues and for PRs.
        config
            .set_view("o", ItemKind::Issues, None, all("a"))
            .unwrap();
        assert_eq!(config.owners.len(), 1);
        assert_eq!(names(&config, ItemKind::Prs), ["a", "b"]);
        assert!(config.owners[0].prs[0].repos.is_empty());

        // Renaming keeps the position. Changing only the case is allowed.
        config
            .set_view("o", ItemKind::Prs, Some("a"), all("c"))
            .unwrap();
        config
            .set_view("o", ItemKind::Prs, Some("c"), all("C"))
            .unwrap();
        assert_eq!(names(&config, ItemKind::Prs), ["C", "b"]);
        // Names used by another view, and views that no longer exist, are rejected.
        assert!(
            config
                .clone()
                .set_view("o", ItemKind::Prs, None, all("B"))
                .is_err()
        );
        assert!(
            config
                .clone()
                .set_view("o", ItemKind::Prs, Some("gone"), all("x"))
                .is_err()
        );

        config.delete_view("o", ItemKind::Prs, "c").unwrap();
        config.delete_view("o", ItemKind::Prs, "b").unwrap();
        assert!(names(&config, ItemKind::Prs).is_empty());
        assert_eq!(names(&config, ItemKind::Issues), ["a"]);
        // Deleting the last view returns the tab to "not set up".
        config.delete_view("o", ItemKind::Issues, "a").unwrap();
        assert!(config.owners.is_empty());
    }

    /// The current config (old format imported from gh-dash) can be converted.
    #[test]
    fn migrates_legacy_sections() {
        let (config, migrated) = parse_file(
            r"
pollIntervalMinutes: 5
maxItemsPerQuery: 100
sections:
- title: Myself
  repoOrder: [Coralworks-Dev/rebuild]
  issues:
  - >-
    is:open repo:Coralworks-Dev/rebuild repo:Coralworks-Dev/atlas.app
  prs:
  - is:open repo:Coralworks-Dev/rebuild repo:Coralworks-Dev/atlas.app
- title: Apsis
  issues:
  - is:open author:@me org:apsis-org
  prs:
  - is:open author:@me org:apsis-org
- title: Studio
  issues:
  - is:open author:@me repo:novaworks-team/studio
  prs: []
- title: Studio PR
  prs:
  - query: is:open author:@me repo:novaworks-team/studio
    tag: me
- title: Studio Review Request
  issues: []
  prs:
  - is:open review-requested:@me repo:novaworks-team/studio label:bug
- title: Unknown
  issues:
  - is:open author:@me
  - is:open user:@me
",
        )
        .unwrap();

        assert!(migrated);
        let mut myself = owner(
            "Coralworks-Dev",
            false,
            &["rebuild", "atlas.app"],
            &[Condition::All],
        );
        myself.repo_order = vec!["Coralworks-Dev/rebuild".into()];
        assert_eq!(
            config.owners,
            vec![
                myself,
                owner("apsis-org", true, &[], &[Condition::Author]),
                owner(
                    "novaworks-team",
                    false,
                    &["studio"],
                    &[Condition::Author, Condition::ReviewRequested]
                ),
            ]
        );
    }

    #[test]
    fn new_format_is_not_migrated() {
        let (_, migrated) =
            parse_file("owners:\n  - owner: a\n    issues:\n      - {name: x, allRepos: true, conditions: [all]}\n")
                .unwrap();
        assert!(!migrated);
    }

    #[test]
    fn imports_gh_dash_queries_by_owner() {
        let config = import_gh_dash(
            r"
prSections:
  - title: Myself
    filters: is:open repo:Coralworks-Dev/rebuild
  - title: Review
    filters: is:open review-requested:@me repo:novaworks-team/studio
issuesSections:
  - title: Myself
    filters: is:open repo:Coralworks-Dev/rebuild
  - title: Apsis
    filters: is:open author:@me org:apsis-org
  - title: Empty
    filters: ''
notificationsSections:
  - title: All
    filters: ''
defaults:
  prsLimit: 20
",
        )
        .unwrap();

        assert_eq!(
            config.owners,
            vec![
                owner("Coralworks-Dev", false, &["rebuild"], &[Condition::All]),
                owner("apsis-org", true, &[], &[Condition::Author]),
                owner(
                    "novaworks-team",
                    false,
                    &["studio"],
                    &[Condition::ReviewRequested]
                ),
            ]
        );
    }

    #[test]
    fn written_file_can_be_read_back() {
        let mut novaworks = owner(
            "novaworks-team",
            false,
            &["studio"],
            &[Condition::Author, Condition::ReviewRequested],
        );
        novaworks.repo_order = vec!["novaworks-team/studio".into()];
        let config = Config {
            gh_path: Some("/opt/homebrew/bin/gh".into()),
            owners: vec![novaworks, owner("apsis-org", true, &[], &[Condition::All])],
            hidden_owners: vec!["Meridian-Tech".into()],
            ..Config::default()
        };
        let yaml = config.to_yaml(FILE_HEADER).unwrap();
        assert_eq!(Config::parse(&yaml).unwrap(), config);
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("skysight-test-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn creates_empty_config_when_gh_dash_is_missing() {
        let dir = temp_dir("starter");
        let path = dir.join("nested/config.yml");

        let created = load_or_create(&path, &dir.join("missing.yml")).unwrap();
        assert_eq!(created, Config::default());
        assert_eq!(load(&path).unwrap(), created);

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn creates_from_gh_dash_and_keeps_existing_file() {
        let dir = temp_dir("gh-dash");
        std::fs::create_dir_all(&dir).unwrap();
        let gh_dash = dir.join("gh-dash.yml");
        std::fs::write(
            &gh_dash,
            "issuesSections:\n  - title: Apsis\n    filters: org:apsis-org\n",
        )
        .unwrap();
        let path = dir.join("config.yml");

        let created = load_or_create(&path, &gh_dash).unwrap();
        assert_eq!(created.owners[0].owner, "apsis-org");

        // From the second time on, it is not re-imported even if the gh-dash config changes.
        std::fs::write(
            &gh_dash,
            "issuesSections:\n  - title: Other\n    filters: org:other\n",
        )
        .unwrap();
        assert_eq!(load_or_create(&path, &gh_dash).unwrap(), created);

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn rewrites_legacy_file_in_new_format() {
        let dir = temp_dir("legacy");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.yml");
        std::fs::write(
            &path,
            "sections:\n  - title: A\n    issues: [is:open org:apsis-org]\n",
        )
        .unwrap();

        let config = load(&path).unwrap();
        let written = std::fs::read_to_string(&path).unwrap();
        assert!(!written.contains("\nsections:"), "{written}");
        assert_eq!(Config::parse(&written).unwrap(), config);

        std::fs::remove_dir_all(&dir).unwrap();
    }
}
