//! Keeps the latest search results in memory only. Nothing is written to disk.
//!
//! Results are kept per search (the query string), not per view, so views that need the same search share its result.
//! Changes made in the app, including issues created, are kept next to them and laid over the results, since GitHub's
//! search shows them only later.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

use crate::edit::{self, EditChoice, EditKey, EditLog};
use crate::error::AppError;
use crate::github::{Item, SearchResult};

/// Tab ID: the login name of the account or org.
pub type SectionId = String;

/// Latest result of one search.
#[derive(Debug, Clone, PartialEq)]
pub struct StoredSearch {
    /// What the last successful fetch found. `None` if it has never succeeded.
    pub result: Option<Arc<SearchResult>>,
    /// Error from the last fetch. `result` then still holds what was found before.
    pub error: Option<AppError>,
    /// When the last fetch started (UNIX time in milliseconds).
    pub fetched_at: f64,
    /// When the fetch that found `result` started. Older than `fetched_at` if later fetches failed.
    pub result_at: f64,
}

/// The parts of a row used to detect changes. Labels, assignees and projects are included because changing projects
/// doesn't change `updatedAt`, and because changes made in the app are shown before `updatedAt` changes. Checks are
/// included because they finish without changing `updatedAt`.
#[derive(PartialEq, Eq, PartialOrd, Ord)]
struct Fingerprint<'a> {
    id: &'a str,
    updated_at: &'a str,
    labels: Vec<&'a str>,
    assignees: Vec<&'a str>,
    projects: Vec<&'a str>,
    checks: Option<&'a str>,
}

fn fingerprint(items: &[Item]) -> Vec<Fingerprint<'_>> {
    fn sorted<'a>(values: impl Iterator<Item = &'a str>) -> Vec<&'a str> {
        let mut values: Vec<_> = values.collect();
        values.sort_unstable();
        values
    }
    let mut rows: Vec<_> = items
        .iter()
        .map(|i| Fingerprint {
            id: &i.id,
            updated_at: &i.updated_at,
            labels: sorted(i.labels.iter().map(|l| l.name.as_str())),
            assignees: sorted(i.assignees.iter().map(|p| p.login.as_str())),
            projects: sorted(i.projects.iter().map(|p| p.url.as_str())),
            checks: i.checks.as_deref(),
        })
        .collect();
    rows.sort_unstable();
    rows
}

/// Whether there is a change to notify the frontend of. Besides rows added, removed or updated, a changed total count or error also counts as a change.
fn has_changed(old: Option<&StoredSearch>, new: &StoredSearch) -> bool {
    let Some(old) = old else {
        return true;
    };
    if old.error != new.error {
        return true;
    }
    match (&old.result, &new.result) {
        (Some(old), Some(new)) => {
            !Arc::ptr_eq(old, new)
                && (old.total_count != new.total_count
                    || old.truncated != new.truncated
                    || fingerprint(&old.items) != fingerprint(&new.items))
        }
        (None, None) => false,
        _ => true,
    }
}

/// An issue created in the app.
struct CreatedRow {
    item: Item,
    /// The searches that will find it.
    queries: HashSet<String>,
    /// UNIX time in milliseconds.
    created_at: f64,
    /// Closed since. Not shown, but kept in case it is reopened before the search finds it.
    closed: bool,
}

#[derive(Default)]
struct Contents {
    entries: HashMap<String, Arc<StoredSearch>>,
    created: Vec<CreatedRow>,
    edits: EditLog,
}

impl Contents {
    /// Lays the changes made in the app over a result. Created issues come first, so that changes to them are shown too.
    fn overlay(&self, query: &str, stored: &Arc<StoredSearch>) -> Arc<StoredSearch> {
        self.edits.overlay(&self.with_created(query, stored))
    }

    /// Adds the issues created in the app that the result may not have yet.
    fn with_created(&self, query: &str, stored: &Arc<StoredSearch>) -> Arc<StoredSearch> {
        let Some(result) = &stored.result else {
            return Arc::clone(stored);
        };
        let missing: Vec<&Item> = self
            .created
            .iter()
            .filter(|c| {
                !c.closed
                    && c.queries.contains(query)
                    && edit::may_miss(stored.result_at, c.created_at)
            })
            .map(|c| &c.item)
            .filter(|item| result.items.iter().all(|i| i.id != item.id))
            .collect();
        if missing.is_empty() {
            return Arc::clone(stored);
        }
        let added = u32::try_from(missing.len()).unwrap_or(u32::MAX);
        Arc::new(StoredSearch {
            result: Some(Arc::new(SearchResult {
                total_count: result.total_count.saturating_add(added),
                truncated: result.truncated,
                items: missing.into_iter().chain(&result.items).cloned().collect(),
            })),
            ..StoredSearch::clone(stored)
        })
    }
}

/// Latest result per search, and the changes made in the app.
#[derive(Default)]
pub struct Cache {
    contents: Mutex<Contents>,
}

impl Cache {
    /// Latest result, with the changes made in the app.
    pub fn get(&self, query: &str) -> Option<Arc<StoredSearch>> {
        let contents = self.contents.lock().ok()?;
        let stored = contents.entries.get(query)?;
        Some(contents.overlay(query, stored))
    }

    /// Latest result as GitHub returned it.
    pub fn get_fetched(&self, query: &str) -> Option<Arc<StoredSearch>> {
        self.contents.lock().ok()?.entries.get(query).cloned()
    }

    /// Lays the changes made in the app over a result of the search `query`.
    pub fn overlay(&self, query: &str, stored: &Arc<StoredSearch>) -> Arc<StoredSearch> {
        self.contents.lock().map_or_else(
            |_| Arc::clone(stored),
            |contents| contents.overlay(query, stored),
        )
    }

    /// Shows an issue created at `created_at` (UNIX time in milliseconds) in the results of `queries` until they have it.
    /// It is remembered even if there are none, since views added later may have it.
    /// Returns `true` if there is a change to notify the frontend of.
    pub fn add_created(&self, item: Item, queries: HashSet<String>, created_at: f64) -> bool {
        let Ok(mut contents) = self.contents.lock() else {
            return false;
        };
        let is_shown = !queries.is_empty();
        contents.created.push(CreatedRow {
            item,
            queries,
            created_at,
            closed: false,
        });
        is_shown
    }

    /// Updates which searches will find each issue created in the app (after the views were changed).
    pub fn update_created_queries(&self, queries: impl Fn(&Item) -> HashSet<String>) {
        if let Ok(mut contents) = self.contents.lock() {
            for created in &mut contents.created {
                created.queries = queries(&created.item);
            }
        }
    }

    /// Whether an issue created in the app is open as far as known here. `None` if it isn't one, or no longer remembered.
    pub fn is_created_open(&self, item_id: &str) -> Option<bool> {
        let contents = self.contents.lock().ok()?;
        let created = contents.created.iter().find(|c| c.item.id == item_id)?;
        Some(!created.closed)
    }

    /// Stops showing an issue created in the app where the search hasn't found it when it was closed, and shows it again
    /// when it was reopened. Returns `true` if there is a change to notify the frontend of.
    pub fn set_created_open(&self, item_id: &str, open: bool) -> bool {
        let Ok(mut contents) = self.contents.lock() else {
            return false;
        };
        let mut changed = false;
        for created in &mut contents.created {
            if created.item.id == item_id && created.closed == open {
                created.closed = !open;
                changed = true;
            }
        }
        changed
    }

    /// Lays the changes made in the app over the choices read at `read_at`.
    pub fn overlay_choices(&self, choices: &mut Vec<EditChoice>, key: &EditKey, read_at: f64) {
        if let Ok(contents) = self.contents.lock() {
            contents.edits.overlay_choices(choices, key, read_at);
        }
    }

    /// Reads or updates the changes made in the app.
    pub fn with_edits<T>(&self, f: impl FnOnce(&mut EditLog) -> T) -> Result<T, AppError> {
        self.contents
            .lock()
            .map(|mut contents| f(&mut contents.edits))
            .map_err(|_| AppError::Unexpected("Failed to lock the changes".into()))
    }

    /// Stores a result at `now` (UNIX time in milliseconds). Returns `true` if there is a change to notify the frontend of.
    pub fn put(&self, query: &str, search: Arc<StoredSearch>, now: f64) -> bool {
        let Ok(mut contents) = self.contents.lock() else {
            return false;
        };
        let contents = &mut *contents;
        // Compare what is shown: a change may have stopped being laid over the result.
        let old = contents
            .entries
            .get(query)
            .map(|old| contents.overlay(query, old));
        let changed = has_changed(old.as_deref(), &contents.overlay(query, &search));
        contents.entries.insert(query.to_string(), search);
        let oldest = contents
            .entries
            .values()
            .filter(|s| s.result.is_some())
            .map(|s| s.result_at)
            .fold(f64::INFINITY, f64::min);
        contents.edits.prune(oldest, now);
        contents
            .created
            .retain(|c| edit::is_needed(c.created_at, oldest, now));
        changed
    }

    /// Discards every result and the issues created (when the account used to connect may have changed).
    pub fn clear(&self) {
        if let Ok(mut contents) = self.contents.lock() {
            contents.entries.clear();
            contents.created.clear();
        }
    }

    /// Discards the results of searches that no view needs anymore.
    pub fn retain(&self, in_use: &HashSet<&str>) {
        if let Ok(mut contents) = self.contents.lock() {
            contents
                .entries
                .retain(|query, _| in_use.contains(query.as_str()));
        }
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::edit::{Delta, EditField, EditTarget, EditValue, edit_key};
    use crate::github::{ItemKind, Label, Person, Project};

    pub fn item(id: &str, updated_at: &str) -> Item {
        Item {
            id: id.into(),
            number: 1,
            title: id.into(),
            url: String::new(),
            state: "OPEN".into(),
            is_pull_request: false,
            is_draft: false,
            repository: "o/r".into(),
            author: None,
            labels: Vec::new(),
            comment_count: 0,
            review_decision: None,
            created_at: String::new(),
            updated_at: updated_at.into(),
            tags: Vec::new(),
            assignees: Vec::new(),
            milestone: None,
            reviewers: Vec::new(),
            additions: None,
            deletions: None,
            base_ref: None,
            head_ref: None,
            linked: Vec::new(),
            projects: Vec::new(),
            checks: None,
            can_label: false,
            can_assign: false,
        }
    }

    pub fn stored(total_count: u32, items: Vec<Item>) -> StoredSearch {
        StoredSearch {
            result: Some(Arc::new(SearchResult {
                total_count,
                truncated: total_count as usize > items.len(),
                items,
            })),
            error: None,
            fetched_at: 0.0,
            result_at: 0.0,
        }
    }

    fn data(items: Vec<Item>) -> StoredSearch {
        stored(items.len() as u32, items)
    }

    #[test]
    fn first_result_is_a_change() {
        assert!(has_changed(None, &data(vec![])));
    }

    #[test]
    fn same_ids_and_updated_at_is_not_a_change() {
        let old = data(vec![item("a", "1"), item("b", "2")]);
        let mut commented = item("b", "2");
        commented.comment_count = 3;
        let mut new = data(vec![commented, item("a", "1")]);
        // Different order, fetch time, or values other than `updatedAt` still mean "no change".
        new.fetched_at = 100.0;
        assert!(!has_changed(Some(&old), &new));
    }

    #[test]
    fn detects_added_removed_and_updated_items() {
        let old = data(vec![item("a", "1"), item("b", "2")]);
        for items in [
            vec![item("a", "1"), item("b", "2"), item("c", "3")],
            vec![item("a", "1")],
            vec![item("a", "1"), item("b", "9")],
        ] {
            assert!(has_changed(Some(&old), &data(items)));
        }
        // The total count is shown when not everything could be fetched.
        assert!(has_changed(
            Some(&stored(1200, vec![item("a", "1")])),
            &stored(1201, vec![item("a", "1")])
        ));
    }

    #[test]
    fn detects_changed_labels_assignees_and_projects_regardless_of_order() {
        let label = |name: &str| Label {
            name: name.into(),
            color: String::new(),
        };
        let with_labels = |names: &[&str]| {
            let mut a = item("a", "1");
            a.labels = names.iter().map(|n| label(n)).collect();
            data(vec![a])
        };
        let old = with_labels(&["x", "y"]);
        assert!(!has_changed(Some(&old), &with_labels(&["y", "x"])));
        assert!(has_changed(Some(&old), &with_labels(&["x"])));

        let plain = data(vec![item("a", "1")]);
        let mut assigned = item("a", "1");
        assigned.assignees.push(Person {
            login: "me".into(),
            avatar_url: None,
        });
        assert!(has_changed(Some(&plain), &data(vec![assigned])));
        let mut planned = item("a", "1");
        planned.projects.push(Project {
            title: "p".into(),
            url: "u".into(),
        });
        assert!(has_changed(Some(&plain), &data(vec![planned])));
    }

    #[test]
    fn detects_changed_checks() {
        let with_checks = |checks: Option<&str>| {
            let mut a = item("a", "1");
            a.checks = checks.map(Into::into);
            data(vec![a])
        };
        let old = with_checks(Some("PENDING"));
        assert!(!has_changed(Some(&old), &with_checks(Some("PENDING"))));
        assert!(has_changed(Some(&old), &with_checks(Some("SUCCESS"))));
        assert!(has_changed(Some(&old), &with_checks(None)));
    }

    #[test]
    fn put_compares_what_is_shown_with_changes_made_in_the_app() {
        let cache = Cache::default();
        let found = |labels: &[&str], at: f64| {
            let mut a = item("a", "1");
            a.labels = labels
                .iter()
                .map(|name| Label {
                    name: name.to_string(),
                    color: String::new(),
                })
                .collect();
            Arc::new(StoredSearch {
                result_at: at,
                ..data(vec![a])
            })
        };
        cache.put("q", found(&[], 0.0), 0.0);
        cache
            .with_edits(|edits| {
                let value = EditValue {
                    id: "L".into(),
                    name: "new".into(),
                    color: None,
                    avatar_url: None,
                    url: None,
                };
                let target = EditTarget {
                    section_id: "o".into(),
                    kind: ItemKind::Issues,
                    item_id: "a".into(),
                    reference: "o/r#1".into(),
                };
                let delta = Delta {
                    add: vec![value],
                    remove: Vec::new(),
                };
                edits.register(target, EditField::Labels, delta);
                let sent = edits.take_next(&edit_key("a", EditField::Labels)).unwrap();
                edits.finish(sent.id, 1_000.0);
            })
            .unwrap();
        let shown = |cache: &Cache| {
            let stored = cache.get("q").unwrap();
            stored.result.as_ref().unwrap().items[0].labels.len()
        };
        assert_eq!(shown(&cache), 1);
        assert!(
            cache
                .get_fetched("q")
                .unwrap()
                .result
                .as_ref()
                .unwrap()
                .items[0]
                .labels
                .is_empty()
        );
        // Search hasn't caught up, then it has: nothing changes on screen.
        assert!(!cache.put("q", found(&[], 2_000.0), 2_000.0));
        assert!(!cache.put("q", found(&["new"], 90_000.0), 90_000.0));
        // Removed on GitHub later.
        assert!(cache.put("q", found(&[], 200_000.0), 200_000.0));
        assert_eq!(shown(&cache), 0);
    }

    /// A result of a search that started at `at`.
    fn found(ids: &[&str], at: f64) -> Arc<StoredSearch> {
        Arc::new(StoredSearch {
            fetched_at: at,
            result_at: at,
            ..data(ids.iter().map(|id| item(id, "1")).collect())
        })
    }

    /// IDs and total count of a result.
    fn shown(stored: &StoredSearch) -> (Vec<&str>, u32) {
        let result = stored.result.as_ref().unwrap();
        let ids = result.items.iter().map(|i| i.id.as_str()).collect();
        (ids, result.total_count)
    }

    #[test]
    fn a_created_issue_is_shown_only_in_the_searches_that_will_find_it() {
        let cache = Cache::default();
        cache.put("q", found(&["a"], 0.0), 0.0);
        cache.put("other", found(&["a"], 0.0), 0.0);
        assert!(!cache.add_created(item("new", "2"), HashSet::new(), 1_000.0));
        assert!(cache.add_created(item("new", "2"), HashSet::from(["q".into()]), 1_000.0));

        assert_eq!(shown(&cache.get("q").unwrap()), (vec!["new", "a"], 2));
        assert_eq!(shown(&cache.get("other").unwrap()), (vec!["a"], 1));
        let result = found(&["b"], 0.0);
        assert_eq!(shown(&cache.overlay("q", &result)), (vec!["new", "b"], 2));
        assert_eq!(shown(&cache.overlay("other", &result)), (vec!["b"], 1));
        assert_eq!(
            shown(&cache.get_fetched("q").unwrap()),
            (vec!["a"], 1),
            "still looked for"
        );

        // Nothing to add to while the search has never succeeded.
        let failed = Arc::new(StoredSearch {
            result: None,
            ..StoredSearch::clone(&result)
        });
        assert_eq!(cache.overlay("q", &failed), failed);
    }

    #[test]
    fn a_created_issue_gives_way_to_the_one_found() {
        let cache = Cache::default();
        cache.put("q", found(&["a"], 0.0), 0.0);
        cache.add_created(item("new", "1"), HashSet::from(["q".into()]), 1_000.0);
        // The search hasn't caught up, then it has: nothing changes on screen.
        assert!(!cache.put("q", found(&["a"], 2_000.0), 2_000.0));
        assert_eq!(shown(&cache.get("q").unwrap()), (vec!["new", "a"], 2));
        assert!(!cache.put("q", found(&["a", "new"], 5_000.0), 5_000.0));
        assert_eq!(shown(&cache.get("q").unwrap()), (vec!["a", "new"], 2));
    }

    #[test]
    fn a_created_issue_is_not_added_to_later_results() {
        let cache = Cache::default();
        cache.put("q", found(&["a"], 0.0), 0.0);
        cache.add_created(item("new", "1"), HashSet::from(["q".into()]), 1_000.0);
        assert!(!cache.put("q", found(&["a"], 60_999.0), 62_000.0));
        // By now the search would have it, so it was closed or moved elsewhere.
        assert!(cache.put("q", found(&["a"], 61_000.0), 62_000.0));
        assert_eq!(shown(&cache.get("q").unwrap()), (vec!["a"], 1));

        // Remembered while a result needs it, however long ago it was created.
        let created = |cache: &Cache| cache.contents.lock().unwrap().created.len();
        const LATER: f64 = 3_600_000.0;
        cache.put("old", found(&[], 0.0), LATER);
        assert_eq!(created(&cache), 1);
        cache.put("old", found(&[], LATER), LATER);
        assert_eq!(created(&cache), 0);
    }

    #[test]
    fn a_created_issue_can_be_changed_closed_and_reopened() {
        let cache = Cache::default();
        cache.put("q", found(&["a"], 0.0), 0.0);
        cache.add_created(item("new", "1"), HashSet::from(["q".into()]), 1_000.0);
        cache
            .with_edits(|edits| {
                let label = EditValue {
                    id: "L".into(),
                    name: "bug".into(),
                    color: None,
                    avatar_url: None,
                    url: None,
                };
                let target = EditTarget {
                    section_id: "o".into(),
                    kind: ItemKind::Issues,
                    item_id: "new".into(),
                    reference: "o/r#1".into(),
                };
                let delta = Delta {
                    add: vec![label],
                    remove: Vec::new(),
                };
                edits.register(target, EditField::Labels, delta);
            })
            .unwrap();
        let stored = cache.get("q").unwrap();
        assert_eq!(
            stored.result.as_ref().unwrap().items[0].labels[0].name,
            "bug"
        );

        assert!(!cache.set_created_open("a", false));
        assert!(!cache.set_created_open("new", true), "already open");
        assert!(cache.set_created_open("new", false));
        assert!(!cache.set_created_open("new", false), "already closed");
        assert_eq!(shown(&cache.get("q").unwrap()), (vec!["a"], 1));
        assert!(cache.set_created_open("new", true));
        assert_eq!(shown(&cache.get("q").unwrap()), (vec!["new", "a"], 2));

        // Discarded along with the results when the account changes.
        cache.add_created(item("new", "1"), HashSet::from(["q".into()]), 1_000.0);
        cache.clear();
        cache.put("q", found(&["a"], 2_000.0), 2_000.0);
        assert_eq!(shown(&cache.get("q").unwrap()), (vec!["a"], 1));
    }

    #[test]
    fn detects_error_changes() {
        let old = data(vec![item("a", "1")]);
        let mut new = old.clone();
        new.error = Some(AppError::Network("offline".into()));
        assert!(has_changed(Some(&old), &new));
        assert!(has_changed(Some(&new), &old));
    }

    #[test]
    fn put_reports_changes_and_retain_drops_unused() {
        let cache = Cache::default();
        let put = |query: &str, updated_at: &str| {
            cache.put(query, Arc::new(data(vec![item("a", updated_at)])), 0.0)
        };
        assert!(put("x", "1"));
        assert!(!put("x", "1"));
        assert!(put("x", "2"));
        assert!(put("y", "1"));
        cache.retain(&HashSet::from(["x", "z"]));
        assert!(cache.get("x").is_some());
        assert!(cache.get("y").is_none());
        cache.clear();
        assert!(cache.get("x").is_none());
    }
}
