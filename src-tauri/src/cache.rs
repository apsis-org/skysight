//! Keeps the latest search results in memory only. Nothing is written to disk.
//!
//! Results are kept per search (the query string), not per view, so views that need the same search share its result.
//! Changes made in the app are kept next to them and laid over the results, since GitHub's search shows them only later.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

use crate::edit::{EditChoice, EditKey, EditLog};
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
/// doesn't change `updatedAt`, and because changes made in the app are shown before `updatedAt` changes.
#[derive(PartialEq, Eq, PartialOrd, Ord)]
struct Fingerprint<'a> {
    id: &'a str,
    updated_at: &'a str,
    labels: Vec<&'a str>,
    assignees: Vec<&'a str>,
    projects: Vec<&'a str>,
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

#[derive(Default)]
struct Contents {
    entries: HashMap<String, Arc<StoredSearch>>,
    edits: EditLog,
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
        Some(contents.edits.overlay(stored))
    }

    /// Latest result as GitHub returned it.
    pub fn get_fetched(&self, query: &str) -> Option<Arc<StoredSearch>> {
        self.contents.lock().ok()?.entries.get(query).cloned()
    }

    /// Lays the changes made in the app over a result.
    pub fn overlay(&self, stored: &Arc<StoredSearch>) -> Arc<StoredSearch> {
        self.contents.lock().map_or_else(
            |_| Arc::clone(stored),
            |contents| contents.edits.overlay(stored),
        )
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
            .map(|old| contents.edits.overlay(old));
        let changed = has_changed(old.as_deref(), &contents.edits.overlay(&search));
        contents.entries.insert(query.to_string(), search);
        let oldest = contents
            .entries
            .values()
            .filter(|s| s.result.is_some())
            .map(|s| s.result_at)
            .fold(f64::INFINITY, f64::min);
        contents.edits.prune(oldest, now);
        changed
    }

    /// Discards every result (when the account used to connect may have changed).
    pub fn clear(&self) {
        if let Ok(mut contents) = self.contents.lock() {
            contents.entries.clear();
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
