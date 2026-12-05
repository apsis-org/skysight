//! Keeps the latest fetch results in memory only. Nothing is written to disk.

use std::collections::HashMap;
use std::sync::Mutex;

use serde::Serialize;
use specta::Type;

use crate::error::AppError;
use crate::github::{Item, ItemKind};

/// Tab ID: the login name of the account or org.
pub type SectionId = String;

/// Issue / PR list for a tab (account or org) passed to the frontend.
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SectionData {
    pub section_id: SectionId,
    pub title: String,
    pub kind: ItemKind,
    /// The query actually searched (with `is:issue` / `is:pr` added).
    pub queries: Vec<String>,
    /// Order of repositories in the sidebar (the config file's `repoOrder`).
    pub repo_order: Vec<String>,
    /// Deduplicated and sorted by most recently updated.
    pub items: Vec<Item>,
    /// Count label, e.g. `42`, `100 / 305`, `100+`.
    pub count_label: String,
    /// Error when some or all queries failed. Even on failure, what was fetched plus the previous results stay in `items`.
    pub error: Option<AppError>,
    /// When it was fetched (UNIX time in milliseconds).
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

/// Whether there is a change to notify the frontend of. Besides rows added, removed or updated, a changed count label or error also counts as a change.
pub fn has_changed(old: Option<&SectionData>, new: &SectionData) -> bool {
    let Some(old) = old else {
        return true;
    };
    fingerprint(&old.items) != fingerprint(&new.items)
        || old.count_label != new.count_label
        || old.error != new.error
        || old.title != new.title
}

/// Latest results per tab and kind.
#[derive(Default)]
pub struct Cache {
    entries: Mutex<HashMap<(SectionId, ItemKind), SectionData>>,
}

impl Cache {
    pub fn get(&self, id: &str, kind: ItemKind) -> Option<SectionData> {
        self.entries
            .lock()
            .ok()?
            .get(&(id.to_string(), kind))
            .cloned()
    }

    /// Returns only the count label and error (for the tab, without cloning the whole list).
    pub fn summary(&self, id: &str, kind: ItemKind) -> Option<(String, Option<AppError>)> {
        let entries = self.entries.lock().ok()?;
        let data = entries.get(&(id.to_string(), kind))?;
        Some((data.count_label.clone(), data.error.clone()))
    }

    /// Stores a result. Returns `true` if there is a change to notify the frontend of.
    pub fn put(&self, data: SectionData) -> bool {
        let Ok(mut entries) = self.entries.lock() else {
            return false;
        };
        let key = (data.section_id.clone(), data.kind);
        let changed = has_changed(entries.get(&key), &data);
        entries.insert(key, data);
        changed
    }

    /// Discards everything (when the config file was reloaded and its contents changed).
    pub fn clear(&self) {
        if let Ok(mut entries) = self.entries.lock() {
            entries.clear();
        }
    }

    /// Discards one tab's results (when the repositories or filters to fetch were changed).
    pub fn remove(&self, id: &str) {
        if let Ok(mut entries) = self.entries.lock() {
            entries.retain(|(entry_id, _), _| entry_id != id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(id: &str, updated_at: &str) -> Item {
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

    fn data(items: Vec<Item>) -> SectionData {
        SectionData {
            section_id: "Coralworks-Dev".into(),
            title: "Coralworks-Dev".into(),
            kind: ItemKind::Issues,
            queries: vec!["is:issue is:open".into()],
            repo_order: Vec::new(),
            count_label: items.len().to_string(),
            items,
            error: None,
            fetched_at: 0.0,
        }
    }

    #[test]
    fn first_result_is_a_change() {
        assert!(has_changed(None, &data(vec![])));
    }

    #[test]
    fn same_ids_and_updated_at_is_not_a_change() {
        let old = data(vec![item("a", "1"), item("b", "2")]);
        let mut new = data(vec![item("b", "2"), item("a", "1")]);
        // Different order, fetch time, or values other than `updatedAt` still mean "no change".
        new.fetched_at = 100.0;
        new.items[0].comment_count = 3;
        assert!(!has_changed(Some(&old), &new));
    }

    #[test]
    fn detects_added_removed_and_updated_items() {
        let old = data(vec![item("a", "1"), item("b", "2")]);
        assert!(has_changed(
            Some(&old),
            &data(vec![item("a", "1"), item("b", "2"), item("c", "3")])
        ));
        assert!(has_changed(Some(&old), &data(vec![item("a", "1")])));
        assert!(has_changed(
            Some(&old),
            &data(vec![item("a", "1"), item("b", "9")])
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
    fn put_reports_changes() {
        let cache = Cache::default();
        assert!(cache.put(data(vec![item("a", "1")])));
        assert!(!cache.put(data(vec![item("a", "1")])));
        assert!(cache.put(data(vec![item("a", "2")])));
        cache.remove("other");
        assert!(cache.get("Coralworks-Dev", ItemKind::Issues).is_some());
        cache.remove("Coralworks-Dev");
        assert_eq!(cache.get("Coralworks-Dev", ItemKind::Issues), None);
        assert!(cache.put(data(vec![item("a", "2")])));
        cache.clear();
        assert_eq!(cache.get("Coralworks-Dev", ItemKind::Issues), None);
    }
}
