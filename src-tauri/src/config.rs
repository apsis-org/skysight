//! Reading and writing the config file (`~/.config/skysight/config.yml`).

use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::error::AppError;
use crate::github::ItemKind;

const DEFAULT_POLL_INTERVAL_MINUTES: u32 = 5;
/// Auto-refresh intervals (minutes) selectable in the UI (status bar). The config file may also contain other values (1 or more).
pub const POLL_INTERVAL_CHOICES: [u32; 7] = [5, 10, 15, 20, 30, 45, 60];
const DEFAULT_MAX_ITEMS_PER_QUERY: u32 = 100;
/// Maximum value that can be passed to GraphQL search's `first`.
const MAX_ITEMS_LIMIT: u32 = 100;

fn default_poll_interval_minutes() -> u32 {
    DEFAULT_POLL_INTERVAL_MINUTES
}

fn default_max_items_per_query() -> u32 {
    DEFAULT_MAX_ITEMS_PER_QUERY
}

fn is_false(value: &bool) -> bool {
    !value
}

/// The whole config file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Config {
    /// Auto-refresh interval (minutes).
    #[serde(default = "default_poll_interval_minutes")]
    pub poll_interval_minutes: u32,
    /// Maximum number of items fetched per query (1-100).
    #[serde(default = "default_max_items_per_query")]
    pub max_items_per_query: u32,
    /// Path to `gh`. If omitted, the Homebrew locations are searched.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gh_path: Option<String>,
    /// Repositories and filters to fetch per account / org. Only owners listed here are fetched.
    #[serde(default)]
    pub owners: Vec<OwnerConfig>,
    /// Accounts / orgs whose tabs are hidden. They are not fetched even if listed in `owners`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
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

    fn applies_to(self, kind: ItemKind) -> bool {
        self != Condition::ReviewRequested || kind == ItemKind::Prs
    }
}

/// Settings for one owner (account or org).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OwnerConfig {
    /// Login name of the account or org.
    pub owner: String,
    /// Whether to fetch all repositories (including ones added later). If `true`, `repos` is not used.
    #[serde(default, skip_serializing_if = "is_false")]
    pub all_repos: bool,
    /// Names of the repositories to fetch (without the owner part).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub repos: Vec<String>,
    pub conditions: Vec<Condition>,
    /// Order of repositories in the sidebar (`owner/name`). Repositories not listed here follow in name order.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub repo_order: Vec<String>,
}

/// Repositories and filters to fetch, as chosen in the UI (the part of `OwnerConfig` changed from the UI).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    pub all_repos: bool,
    pub repos: Vec<String>,
    pub conditions: Vec<Condition>,
}

/// A search query to run (before adding `is:issue` / `is:pr`) and the marker to put on rows it finds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuerySpec {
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

impl OwnerConfig {
    fn new(owner: &str) -> Self {
        OwnerConfig {
            owner: owner.to_string(),
            all_repos: false,
            repos: Vec::new(),
            conditions: Vec::new(),
            repo_order: Vec::new(),
        }
    }

    pub fn selection(&self) -> Selection {
        Selection {
            all_repos: self.all_repos,
            repos: self.repos.clone(),
            conditions: self.conditions.clone(),
        }
    }

    fn normalize(&mut self) {
        normalize_conditions(&mut self.conditions);
        if self.all_repos {
            self.repos.clear();
        }
        dedup_keep_order(&mut self.repos);
        dedup_keep_order(&mut self.repo_order);
    }

    /// Search queries for each kind (issue / PR). Empty if there are no repositories or no filters.
    ///
    /// - For all repositories, uses `user:owner` (works for orgs too); for selected repositories, lists `repo:owner/name` entries.
    ///   Space-separated `repo:` qualifiers mean OR.
    /// - One query per filter; results are merged with duplicates removed. With two or more filters, rows get the filter's marker.
    pub fn queries(&self, kind: ItemKind) -> Vec<QuerySpec> {
        let scope = if self.all_repos {
            format!("user:{}", self.owner)
        } else {
            self.repos
                .iter()
                .map(|name| format!("repo:{}/{name}", self.owner))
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
            .map(|condition| QuerySpec {
                query: match condition.qualifier() {
                    Some(qualifier) => format!("is:open {scope} {qualifier}"),
                    None => format!("is:open {scope}"),
                },
                tag: tagged.then(|| condition.tag().to_string()),
            })
            .collect()
    }
}

impl Config {
    /// Parses the YAML and validates the values. The old format (`sections`) is converted to the new format.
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
        if !(1..=MAX_ITEMS_LIMIT).contains(&self.max_items_per_query) {
            return Err(AppError::Config(format!(
                "maxItemsPerQuery must be between 1 and {MAX_ITEMS_LIMIT}"
            )));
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
            if owner.conditions.is_empty() {
                return Err(AppError::Config(format!("conditions for {name} is empty")));
            }
            if !owner.all_repos && owner.repos.is_empty() {
                return Err(AppError::Config(format!(
                    "repos for {name} is empty (use allRepos: true for all repositories)"
                )));
            }
            if owner
                .repos
                .iter()
                .any(|r| r.trim().is_empty() || r.contains(['/', ' ']))
            {
                return Err(AppError::Config(format!(
                    "repos for {name} must contain only repository names, without the owner"
                )));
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

    /// Toggles whether a tab is shown. The repositories and filters to fetch (`owners`) are kept, so showing it again resumes fetching as before.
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

    /// Applies what was chosen in the UI. `None` stops fetching that owner.
    /// The sidebar order (`repoOrder`) is not changed from the UI, so it is kept as is.
    pub fn set_selection(
        &mut self,
        owner: &str,
        selection: Option<Selection>,
    ) -> Result<(), AppError> {
        let index = self
            .owners
            .iter()
            .position(|o| o.owner.eq_ignore_ascii_case(owner));
        match (selection, index) {
            (None, Some(index)) => {
                self.owners.remove(index);
            }
            (None, None) => {}
            (Some(selection), index) => {
                let mut entry = match index {
                    Some(index) => self.owners[index].clone(),
                    None => OwnerConfig::new(owner),
                };
                entry.all_repos = selection.all_repos;
                entry.repos = selection.repos;
                entry.conditions = selection.conditions;
                entry.normalize();
                match index {
                    Some(index) => self.owners[index] = entry,
                    None => self.owners.push(entry),
                }
            }
        }
        self.validate()
    }

    /// The form written to the file (with an explanatory comment at the top).
    fn to_yaml(&self, header: &str) -> Result<String, AppError> {
        let body = serde_saphyr::to_string(self)
            .map_err(|e| AppError::Unexpected(format!("Cannot serialize the config: {e}")))?;
        Ok(format!("{header}{body}"))
    }
}

/// Config with no owners (used when the config file cannot be read, or on first launch).
impl Default for Config {
    fn default() -> Self {
        Config {
            poll_interval_minutes: DEFAULT_POLL_INTERVAL_MINUTES,
            max_items_per_query: DEFAULT_MAX_ITEMS_PER_QUERY,
            gh_path: None,
            owners: Vec::new(),
            hidden_owners: Vec::new(),
        }
    }
}

const FILE_HEADER: &str = "\
# Skysight config file. Changes are reloaded automatically when saved.
# Repositories and filters to fetch can be chosen in the app (\"Repositories\" on each tab). Choosing them writes to this file.
# - For each owner (account or org) in owners, write repos (repository names) or allRepos: true (all), and
#   conditions (all / author / assignee / reviewRequested).
# - repoOrder sets the order of repositories in the sidebar (e.g. [owner/web, owner/api]).
# - Accounts / orgs listed in hiddenOwners get no tab and are not fetched (this can also be toggled from the menu at the right end of the tab row).
";

// ---- Conversion from the old format (search queries per section) ----

/// For reading the config file. Also accepts the old-format `sections`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FileConfig {
    #[serde(default = "default_poll_interval_minutes")]
    poll_interval_minutes: u32,
    #[serde(default = "default_max_items_per_query")]
    max_items_per_query: u32,
    #[serde(default)]
    gh_path: Option<String>,
    #[serde(default)]
    owners: Vec<OwnerConfig>,
    #[serde(default)]
    hidden_owners: Vec<String>,
    #[serde(default)]
    sections: Vec<LegacySection>,
}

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
    /// Position of the owner's settings. Adds one if missing.
    fn entry(owners: &mut Vec<OwnerConfig>, owner: &str) -> usize {
        match owners
            .iter()
            .position(|o| o.owner.eq_ignore_ascii_case(owner))
        {
            Some(index) => index,
            None => {
                owners.push(OwnerConfig::new(owner));
                owners.len() - 1
            }
        }
    }

    let mut owners: Vec<OwnerConfig> = Vec::new();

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
                owners[index].all_repos = true;
                owners[index].conditions.extend(&conditions);
            }
            for (owner, name) in repos {
                let index = entry(&mut owners, owner);
                owners[index].repos.push(name.to_string());
                owners[index].conditions.extend(&conditions);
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

    for owner in &mut owners {
        owner.normalize();
    }
    owners
}

/// Parses the YAML and validates the values. Also returns `true` if the old format was converted (so the file gets rewritten).
fn parse_file(yaml: &str) -> Result<(Config, bool), AppError> {
    let file: FileConfig =
        serde_saphyr::from_str(yaml).map_err(|e| AppError::Config(e.to_string()))?;
    let migrated = !file.sections.is_empty();
    let mut owners = file.owners;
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
        max_items_per_query: file.max_items_per_query,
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
            &format!("{FILE_HEADER}# Converted from the previous format (sections).\n\n"),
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

    fn owner(name: &str, all_repos: bool, repos: &[&str], conditions: &[Condition]) -> OwnerConfig {
        OwnerConfig {
            owner: name.into(),
            all_repos,
            repos: repos.iter().map(|r| r.to_string()).collect(),
            conditions: conditions.to_vec(),
            repo_order: Vec::new(),
        }
    }

    #[test]
    fn parses_owners() {
        let config = Config::parse(
            r"
pollIntervalMinutes: 10
maxItemsPerQuery: 50
ghPath: /usr/bin/gh
owners:
  - owner: novaworks-team
    repos: [studio]
    conditions: [author, reviewRequested]
    repoOrder: [novaworks-team/studio]
  - owner: apsis-org
    allRepos: true
    conditions: [author]
",
        )
        .unwrap();

        assert_eq!(config.poll_interval_minutes, 10);
        assert_eq!(config.max_items_per_query, 50);
        assert_eq!(config.gh_path.as_deref(), Some("/usr/bin/gh"));
        let mut novaworks = owner(
            "novaworks-team",
            false,
            &["studio"],
            &[Condition::Author, Condition::ReviewRequested],
        );
        novaworks.repo_order = vec!["novaworks-team/studio".into()];
        assert_eq!(
            config.owners,
            vec![
                novaworks,
                owner("apsis-org", true, &[], &[Condition::Author])
            ]
        );
        assert!(config.owner("APSIS-ORG").is_some(), "case-insensitive");
    }

    #[test]
    fn fills_defaults() {
        let config = Config::parse("owners: []\n").unwrap();
        assert_eq!(config.poll_interval_minutes, DEFAULT_POLL_INTERVAL_MINUTES);
        assert_eq!(config.max_items_per_query, DEFAULT_MAX_ITEMS_PER_QUERY);
        assert_eq!(config.gh_path, None);
        assert_eq!(Config::parse("").unwrap(), Config::default());
    }

    #[test]
    fn rejects_invalid_values() {
        let invalid = [
            "pollIntervalMinutes: 0\n",
            "maxItemsPerQuery: 101\n",
            "maxItemsPerQuery: 0\n",
            "owners:\n  - owner: ''\n    allRepos: true\n    conditions: [all]\n",
            "owners:\n  - owner: a/b\n    allRepos: true\n    conditions: [all]\n",
            "owners:\n  - owner: a\n    allRepos: true\n    conditions: []\n",
            "owners:\n  - owner: a\n    conditions: [all]\n",
            "owners:\n  - owner: a\n    repos: [a/b]\n    conditions: [all]\n",
            "owners:\n  - owner: a\n    repos: [b]\n    conditions: [mentions]\n",
            "owners:\n  - owner: a\n    allRepos: true\n    conditions: [all]\n  - owner: A\n    allRepos: true\n    conditions: [all]\n",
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
        let selected = owner(
            "novaworks-team",
            false,
            &["studio", "ledger"],
            &[Condition::ReviewRequested, Condition::Author],
        );
        let spec = |query: &str, tag: Option<&str>| QuerySpec {
            query: query.into(),
            tag: tag.map(String::from),
        };
        assert_eq!(
            selected.queries(ItemKind::Prs),
            vec![
                spec(
                    "is:open repo:novaworks-team/studio repo:novaworks-team/ledger author:@me",
                    Some("Author")
                ),
                spec(
                    "is:open repo:novaworks-team/studio repo:novaworks-team/ledger review-requested:@me",
                    Some("Reviewer")
                ),
            ]
        );
        // Review requests apply to PRs only. If only one filter remains, no marker is added.
        assert_eq!(
            selected.queries(ItemKind::Issues),
            vec![spec(
                "is:open repo:novaworks-team/studio repo:novaworks-team/ledger author:@me",
                None
            )]
        );
    }

    #[test]
    fn builds_queries_for_all_repos_and_all_items() {
        let all = owner(
            "apsis-org",
            true,
            &["ignored"],
            &[Condition::All, Condition::Author],
        );
        assert_eq!(
            all.queries(ItemKind::Issues),
            vec![QuerySpec {
                query: "is:open user:apsis-org".into(),
                tag: None
            }]
        );
        let only_reviews = owner("o", true, &[], &[Condition::ReviewRequested]);
        assert!(only_reviews.queries(ItemKind::Issues).is_empty());
        assert!(
            owner("o", false, &[], &[Condition::All])
                .queries(ItemKind::Prs)
                .is_empty()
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
    fn sets_and_clears_selection() {
        let mut config = Config::default();
        config
            .set_selection(
                "Coralworks-Dev",
                Some(Selection {
                    all_repos: false,
                    repos: vec!["b".into(), "a".into(), "b".into()],
                    conditions: vec![Condition::Assignee, Condition::Author],
                }),
            )
            .unwrap();
        assert_eq!(
            config.owners,
            vec![owner(
                "Coralworks-Dev",
                false,
                &["b", "a"],
                &[Condition::Author, Condition::Assignee]
            )]
        );

        // The order (repoOrder) is kept, and repos is cleared when switched to all repositories.
        config.owners[0].repo_order = vec!["Coralworks-Dev/a".into()];
        config
            .set_selection(
                "coralworks-dev",
                Some(Selection {
                    all_repos: true,
                    repos: vec!["a".into()],
                    conditions: vec![Condition::All],
                }),
            )
            .unwrap();
        let mut expected = owner("Coralworks-Dev", true, &[], &[Condition::All]);
        expected.repo_order = vec!["Coralworks-Dev/a".into()];
        assert_eq!(config.owners, vec![expected]);

        // A selection with no filters is not saved.
        let empty = Selection {
            all_repos: true,
            repos: Vec::new(),
            conditions: Vec::new(),
        };
        assert!(config.clone().set_selection("x", Some(empty)).is_err());

        config.set_selection("Coralworks-Dev", None).unwrap();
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
            parse_file("owners:\n  - owner: a\n    allRepos: true\n    conditions: [all]\n")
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
