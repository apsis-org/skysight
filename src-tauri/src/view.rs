//! Builds what a view shows from the results of its searches: merging, markers, narrowing down, and counting.

use std::collections::HashMap;
use std::sync::Arc;

use serde::Serialize;
use specta::Type;

use crate::cache::StoredSearch;
use crate::config::{QuerySpec, View};
use crate::error::AppError;
use crate::github::{Item, Label, Person};

/// Login shown for deleted users, as on GitHub.
const GHOST: &str = "ghost";

/// A row of the view, before it is copied for the frontend.
struct Row<'a> {
    item: &'a Item,
    /// `tag`s of the queries that found it.
    tags: Vec<&'a str>,
}

/// What a view shows.
pub struct ViewResult<'a> {
    rows: Vec<Row<'a>>,
    /// Number of items before narrowing down by labels, people and projects.
    pub fetched_count: usize,
    /// Whether GitHub has more results than it returns, so some items may be missing.
    pub truncated: bool,
    /// Count label, e.g. `42`, `1000 / 1305`, `3+`. `None` if nothing has been fetched yet.
    pub count_label: Option<String>,
    /// Error when some or all of the searches failed.
    pub error: Option<&'a AppError>,
}

impl ViewResult<'_> {
    pub fn items(&self) -> Vec<Item> {
        self.rows
            .iter()
            .map(|row| Item {
                tags: row.tags.iter().map(|t| t.to_string()).collect(),
                ..row.item.clone()
            })
            .collect()
    }
}

/// The view's filters with lowercased names, so they can be compared regardless of case.
struct Filters {
    labels: Vec<String>,
    authors: Vec<String>,
    assignees: Vec<String>,
    reviewers: Vec<String>,
    projects: Vec<String>,
    no_project: bool,
}

impl Filters {
    fn new(view: &View) -> Self {
        let lower = |values: &[String]| values.iter().map(|v| v.to_lowercase()).collect();
        Filters {
            labels: lower(&view.labels),
            authors: lower(&view.authors),
            assignees: lower(&view.assignees),
            reviewers: lower(&view.reviewers),
            projects: lower(&view.projects),
            no_project: view.no_project,
        }
    }

    /// The same rules as the column filters: any of the values within a field, and every field that has values.
    fn matches(&self, item: &Item) -> bool {
        fn any<'a>(wanted: &[String], mut values: impl Iterator<Item = &'a str>) -> bool {
            wanted.is_empty() || values.any(|v| wanted.contains(&v.to_lowercase()))
        }
        let project = if self.no_project && item.projects.is_empty() {
            true
        } else if self.no_project && self.projects.is_empty() {
            false
        } else {
            any(
                &self.projects,
                item.projects.iter().map(|p| p.title.as_str()),
            )
        };
        project
            && any(&self.labels, item.labels.iter().map(|l| l.name.as_str()))
            && any(&self.authors, std::iter::once(author_login(item)))
            && any(
                &self.assignees,
                item.assignees.iter().map(|p| p.login.as_str()),
            )
            && any(
                &self.reviewers,
                item.reviewers.iter().map(|r| r.name.as_str()),
            )
    }
}

fn author_login(item: &Item) -> &str {
    item.author.as_ref().map_or(GHOST, |a| a.login.as_str())
}

/// Builds the view from its searches. `searches` are pairs of a query and its latest result (`None` if not fetched yet).
///
/// When GitHub has more results than it returns, the count label is:
/// - One search, not narrowed down: the total count returned by GitHub (`1000 / 1305`).
/// - Otherwise the total is unknown (several searches may overlap), so the shown count with `+` (`3+`).
pub fn build<'a>(
    view: &View,
    searches: &'a [(QuerySpec, Option<Arc<StoredSearch>>)],
) -> ViewResult<'a> {
    let mut rows: Vec<Row> = Vec::new();
    let mut index_by_id: HashMap<&str, usize> = HashMap::new();
    let mut truncated = false;
    let mut total_count = 0;
    let mut fetched = false;

    for (spec, stored) in searches {
        let Some(result) = stored.as_ref().and_then(|s| s.result.as_ref()) else {
            continue;
        };
        fetched = true;
        truncated |= result.truncated;
        total_count = result.total_count;
        for item in &result.items {
            let index = *index_by_id.entry(&item.id).or_insert_with(|| {
                rows.push(Row {
                    item,
                    tags: Vec::new(),
                });
                rows.len() - 1
            });
            let row = &mut rows[index];
            if let Some(tag) = &spec.tag {
                row.tags.push(tag);
            }
            // If the same row comes back newer from another search, use that one (keeping the tags).
            if item.updated_at > row.item.updated_at {
                row.item = item;
            }
        }
    }

    // ISO 8601 UTC (with `Z`), so string comparison gives chronological order.
    rows.sort_by(|a, b| b.item.updated_at.cmp(&a.item.updated_at));

    let fetched_count = rows.len();
    if view.has_filters() {
        let filters = Filters::new(view);
        rows.retain(|row| filters.matches(row.item));
    }

    let shown = rows.len();
    let count_label = fetched.then(|| {
        if !truncated {
            shown.to_string()
        } else if searches.len() == 1 && !view.has_filters() {
            format!("{shown} / {total_count}")
        } else {
            format!("{shown}+")
        }
    });
    ViewResult {
        rows,
        fetched_count,
        truncated,
        count_label,
        error: searches
            .iter()
            .filter_map(|(_, s)| s.as_ref())
            .find_map(|s| s.error.as_ref()),
    }
}

/// Values offered in the view editor, collected from the items fetched so far. Each list is sorted by name.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FilterChoices {
    pub labels: Vec<Label>,
    pub authors: Vec<String>,
    pub assignees: Vec<String>,
    /// Logins and team names.
    pub reviewers: Vec<String>,
    pub projects: Vec<String>,
}

pub fn filter_choices<'a>(items: impl Iterator<Item = &'a Item>) -> FilterChoices {
    let mut choices = FilterChoices::default();
    for item in items {
        choices.labels.extend(item.labels.iter().cloned());
        choices.authors.push(author_login(item).to_string());
        let logins = |people: &[Person]| people.iter().map(|p| p.login.clone()).collect::<Vec<_>>();
        choices.assignees.extend(logins(&item.assignees));
        choices
            .reviewers
            .extend(item.reviewers.iter().map(|r| r.name.clone()));
        choices
            .projects
            .extend(item.projects.iter().map(|p| p.title.clone()));
    }
    // Filters ignore case, so the same name in different repositories is offered once.
    choices.labels.sort_by_cached_key(|l| l.name.to_lowercase());
    choices
        .labels
        .dedup_by(|a, b| a.name.to_lowercase() == b.name.to_lowercase());
    for names in [
        &mut choices.authors,
        &mut choices.assignees,
        &mut choices.reviewers,
        &mut choices.projects,
    ] {
        names.sort_by_cached_key(|n| n.to_lowercase());
        names.dedup_by(|a, b| a.to_lowercase() == b.to_lowercase());
    }
    choices
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cache::tests::{item, stored};
    use crate::github::{Project, Reviewer};

    type Searches = Vec<(QuerySpec, Option<Arc<StoredSearch>>)>;

    fn search(tag: Option<&str>, stored: StoredSearch) -> (QuerySpec, Option<Arc<StoredSearch>>) {
        (
            QuerySpec {
                query: String::new(),
                tag: tag.map(String::from),
            },
            Some(Arc::new(stored)),
        )
    }

    fn all(items: Vec<Item>) -> Searches {
        vec![search(None, stored(items.len() as u32, items))]
    }

    fn strings(values: &[&str]) -> Vec<String> {
        values.iter().map(|v| v.to_string()).collect()
    }

    fn ids(view: &View, searches: &Searches) -> Vec<String> {
        build(view, searches)
            .items()
            .into_iter()
            .map(|i| i.id)
            .collect()
    }

    fn count(view: &View, searches: &Searches) -> Option<String> {
        build(view, searches).count_label
    }

    fn person(login: &str) -> Person {
        Person {
            login: login.into(),
            avatar_url: None,
        }
    }

    fn label(name: &str) -> Label {
        Label {
            name: name.into(),
            color: "ededed".into(),
        }
    }

    fn project(title: &str) -> Project {
        Project {
            title: title.into(),
            url: String::new(),
        }
    }

    #[test]
    fn merges_searches_without_duplicates_and_adds_tags() {
        let mut newer = item("b", "4");
        newer.title = "new".into();
        let searches = vec![
            search(Some("me"), stored(2, vec![item("a", "1"), item("b", "3")])),
            search(Some("review"), stored(2, vec![newer, item("c", "2")])),
        ];
        let items = build(&View::default(), &searches).items();
        let got: Vec<_> = items
            .iter()
            .map(|i| (i.title.as_str(), i.tags.join(",")))
            .collect();
        assert_eq!(
            got,
            [
                ("new", "me,review".to_string()),
                ("c", "review".to_string()),
                ("a", "me".to_string())
            ],
            "deduplicated with the newest state, most recently updated first"
        );
        assert_eq!(count(&View::default(), &searches).as_deref(), Some("3"));
    }

    #[test]
    fn counts_when_not_everything_is_returned() {
        let plain = View::default();
        let filtered = View {
            labels: strings(&["bug"]),
            ..View::default()
        };
        let one = vec![search(None, stored(1305, vec![item("a", "1")]))];
        assert_eq!(count(&plain, &one).as_deref(), Some("1 / 1305"));
        assert_eq!(count(&filtered, &one).as_deref(), Some("0+"));
        assert!(build(&plain, &one).truncated);

        let two = vec![
            search(None, stored(1305, vec![item("a", "1")])),
            search(None, stored(1, vec![item("b", "1")])),
        ];
        assert_eq!(count(&plain, &two).as_deref(), Some("2+"));

        assert_eq!(count(&plain, &all(vec![])).as_deref(), Some("0"));
    }

    #[test]
    fn has_no_count_until_fetched_and_keeps_what_succeeded() {
        let failed = StoredSearch {
            result: None,
            error: Some(AppError::Query("bad".into())),
            fetched_at: 0.0,
            result_at: 0.0,
        };
        let mut searches = vec![search(None, failed)];
        let result = build(&View::default(), &searches);
        assert_eq!(result.count_label, None);
        assert_eq!(result.error, Some(&AppError::Query("bad".into())));

        searches.push(search(None, stored(1, vec![item("a", "1")])));
        assert_eq!(ids(&View::default(), &searches), ["a"]);
        assert!(build(&View::default(), &searches).error.is_some());
    }

    #[test]
    fn narrows_down_by_any_value_and_every_field() {
        let mut a = item("a", "3");
        a.labels = vec![label("Bug"), label("ui")];
        a.author = Some(person("Alice"));
        a.assignees = vec![person("bob")];
        a.reviewers = vec![Reviewer {
            name: "web-team".into(),
            avatar_url: None,
            state: None,
        }];
        let mut b = item("b", "2");
        b.labels = vec![label("docs")];
        b.author = Some(person("carol"));
        let c = item("c", "1");
        let searches = all(vec![a, b, c]);
        let check = |view: View, expected: &[&str]| assert_eq!(ids(&view, &searches), expected);

        // Names are compared regardless of case; any of the values within a field.
        check(
            View {
                labels: strings(&["bug", "DOCS"]),
                ..View::default()
            },
            &["a", "b"],
        );
        // Fields are combined with AND.
        check(
            View {
                labels: strings(&["bug", "docs"]),
                authors: strings(&["alice"]),
                ..View::default()
            },
            &["a"],
        );
        check(
            View {
                assignees: strings(&["Bob"]),
                reviewers: strings(&["Web-Team"]),
                ..View::default()
            },
            &["a"],
        );
        // Deleted users are shown as ghost.
        check(
            View {
                authors: strings(&["ghost"]),
                ..View::default()
            },
            &["c"],
        );
        let none = View {
            labels: strings(&["missing"]),
            ..View::default()
        };
        check(none.clone(), &[]);
        assert_eq!(build(&none, &searches).fetched_count, 3);
    }

    #[test]
    fn narrows_down_by_project_or_none() {
        let mut a = item("a", "3");
        a.projects = vec![project("Roadmap"), project("Incidents")];
        let mut b = item("b", "2");
        b.projects = vec![project("Backlog")];
        let searches = all(vec![a, b, item("c", "1")]);
        let view = |projects: &[&str], no_project| View {
            projects: strings(projects),
            no_project,
            ..View::default()
        };
        assert_eq!(ids(&view(&["roadmap"], false), &searches), ["a"]);
        assert_eq!(ids(&view(&[], true), &searches), ["c"]);
        assert_eq!(ids(&view(&["Backlog"], true), &searches), ["b", "c"]);
    }

    /// Items past the first 100 results must not be missing from a narrowed-down view.
    #[test]
    fn finds_matches_beyond_the_first_page() {
        let mut items: Vec<Item> = (0..250)
            .map(|i| item(&i.to_string(), &format!("{:03}", 999 - i)))
            .collect();
        items[180].labels = vec![label("bug")];
        let view = View {
            labels: strings(&["bug"]),
            ..View::default()
        };
        let searches = all(items);
        assert_eq!(ids(&view, &searches), ["180"]);
        assert_eq!(count(&view, &searches).as_deref(), Some("1"));
    }

    #[test]
    fn collects_choices_by_name() {
        let mut a = item("a", "1");
        a.labels = vec![label("ui"), label("Bug")];
        a.author = Some(person("zoe"));
        a.projects = vec![project("Roadmap")];
        let mut b = item("b", "1");
        b.labels = vec![label("bug")];
        b.assignees = vec![person("bob"), person("Al")];
        let choices = filter_choices([&a, &b].into_iter());
        assert_eq!(choices.labels, vec![label("Bug"), label("ui")]);
        assert_eq!(choices.authors, strings(&["ghost", "zoe"]));
        assert_eq!(choices.assignees, strings(&["Al", "bob"]));
        assert_eq!(choices.projects, strings(&["Roadmap"]));
        assert!(choices.reviewers.is_empty());
    }
}
