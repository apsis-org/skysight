//! Keeps the latest search results in memory only. Nothing is written to disk.
//!
//! Results are kept per search (the query string), not per view, so views that need the same search share its result.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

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
}

/// The `id` and `updatedAt` pair of each row, used to detect changes.
fn fingerprint(items: &[Item]) -> Vec<(&str, &str)> {
    let mut pairs: Vec<_> = items
        .iter()
        .map(|i| (i.id.as_str(), i.updated_at.as_str()))
        .collect();
    pairs.sort_unstable();
    pairs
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

/// Latest result per search.
#[derive(Default)]
pub struct Cache {
    entries: Mutex<HashMap<String, Arc<StoredSearch>>>,
}

impl Cache {
    pub fn get(&self, query: &str) -> Option<Arc<StoredSearch>> {
        self.entries.lock().ok()?.get(query).cloned()
    }

    /// Stores a result. Returns `true` if there is a change to notify the frontend of.
    pub fn put(&self, query: &str, search: Arc<StoredSearch>) -> bool {
        let Ok(mut entries) = self.entries.lock() else {
            return false;
        };
        let changed = has_changed(entries.get(query).map(Arc::as_ref), &search);
        entries.insert(query.to_string(), search);
        changed
    }

    /// Discards everything (when the account used to connect may have changed).
    pub fn clear(&self) {
        if let Ok(mut entries) = self.entries.lock() {
            entries.clear();
        }
    }

    /// Discards the results of searches that no view needs anymore.
    pub fn retain(&self, in_use: &HashSet<&str>) {
        if let Ok(mut entries) = self.entries.lock() {
            entries.retain(|query, _| in_use.contains(query.as_str()));
        }
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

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
            cache.put(query, Arc::new(data(vec![item("a", updated_at)])))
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
