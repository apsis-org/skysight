//! Changing labels, assignees and projects from the list: what can be chosen, sending changes to GitHub,
//! and keeping track of changes that the search results don't show yet.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::cache::{SectionId, StoredSearch};
use crate::error::AppError;
use crate::github::{self, GraphQlError, Item, ItemKind, Label, PageInfo, Person, Project};

/// GitHub's search can lag behind a change. Results of a fetch that started later than this after a change was saved
/// are trusted; until then the change is laid over them.
const SEARCH_LAG_MS: f64 = 60_000.0;
/// A saved change is forgotten after this, if no stored result needs it anymore. Longer than any search can take,
/// so one that was already running when the change was saved can't bring back the old value.
const KEEP_MS: f64 = 15.0 * 60_000.0;
/// Maximum number of pages of choices (100 per page).
const MAX_PAGES: usize = 50;
/// Color shown for a label whose color is unknown (GitHub's default).
const DEFAULT_LABEL_COLOR: &str = "ededed";

/// Whether a result whose fetch started at `fetched_at` may not show yet what was saved at `saved_at`.
pub fn may_miss(fetched_at: f64, saved_at: f64) -> bool {
    fetched_at < saved_at + SEARCH_LAG_MS
}

/// Whether what was saved at `saved_at` still has to be remembered. `oldest` is when the oldest stored result was fetched.
pub fn is_needed(saved_at: f64, oldest: f64, now: f64) -> bool {
    now < saved_at + KEEP_MS || may_miss(oldest, saved_at)
}

/// A column that can be changed from the list.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum EditField {
    Labels,
    Assignees,
    Project,
}

impl EditField {
    fn noun(self) -> &'static str {
        match self {
            EditField::Labels => "labels",
            EditField::Assignees => "assignees",
            EditField::Project => "projects",
        }
    }
}

/// A label, person, or project.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EditValue {
    /// GraphQL node ID of the label, user, or project.
    pub id: String,
    /// Label name, login, or project title.
    pub name: String,
    /// Labels only.
    pub color: Option<String>,
    /// People only.
    pub avatar_url: Option<String>,
    /// Projects only.
    pub url: Option<String>,
}

impl From<&EditValue> for Label {
    fn from(value: &EditValue) -> Self {
        Label {
            name: value.name.clone(),
            color: value
                .color
                .clone()
                .unwrap_or_else(|| DEFAULT_LABEL_COLOR.into()),
        }
    }
}

impl From<&EditValue> for Person {
    fn from(value: &EditValue) -> Self {
        Person {
            login: value.name.clone(),
            avatar_url: value.avatar_url.clone(),
        }
    }
}

impl From<&EditValue> for Project {
    fn from(value: &EditValue) -> Self {
        Project {
            title: value.name.clone(),
            url: value.url.clone().unwrap_or_default(),
        }
    }
}

/// A value offered in the cell editor.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EditChoice {
    pub value: EditValue,
    /// Whether the item has it now.
    pub selected: bool,
    /// Why it can't be changed (e.g. `Archived`). `None` if it can.
    pub locked: Option<String>,
}

/// The item being changed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EditTarget {
    /// Tab and list the item was changed in (refreshed when the change progresses).
    pub section_id: SectionId,
    pub kind: ItemKind,
    /// GraphQL node ID of the issue / PR.
    pub item_id: String,
    /// `owner/name#number`, shown in error messages.
    pub reference: String,
}

/// Values added and removed. Only these are sent, so values the app doesn't know about are kept.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct Delta {
    pub add: Vec<EditValue>,
    pub remove: Vec<EditValue>,
}

impl Delta {
    fn is_empty(&self) -> bool {
        self.add.is_empty() && self.remove.is_empty()
    }
}

// ---- Changes not in the search results yet ----

#[derive(Debug, Clone, PartialEq)]
enum State {
    /// Waiting out the time to undo before being sent.
    Held,
    /// Ready to be sent, once earlier changes to the same field are done.
    Queued,
    Sending,
    /// Saved at this time (UNIX time in milliseconds).
    Done(f64),
}

#[derive(Debug, Clone, PartialEq)]
enum Action {
    Delta(Delta),
    /// The values GitHub really has, read again after a change failed.
    Actual(Vec<EditValue>),
}

/// Changes to the same field of the same item are sent one at a time.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct EditKey {
    item_id: String,
    field: EditField,
}

#[derive(Debug, Clone, PartialEq)]
struct Edit {
    id: u32,
    /// What "Undo" refers to. One change may be sent in several parts. `None` once undone, and for changes made by an undo.
    change: Option<u32>,
    /// The edit this one undoes.
    reverts: Option<u32>,
    target: EditTarget,
    field: EditField,
    action: Action,
    state: State,
}

impl Edit {
    fn matches(&self, key: &EditKey) -> bool {
        self.field == key.field && self.target.item_id == key.item_id
    }

    fn key(&self) -> EditKey {
        EditKey {
            item_id: self.target.item_id.clone(),
            field: self.field,
        }
    }

    /// Whether a result whose fetch started at `fetched_at` may not show this change yet.
    fn applies_to(&self, fetched_at: f64) -> bool {
        match self.state {
            State::Done(at) => may_miss(fetched_at, at),
            _ => true,
        }
    }

    fn apply(&self, item: &mut Item) {
        match self.field {
            EditField::Labels => patch(
                &mut item.labels,
                &self.action,
                |label| &label.name,
                |value| Some(&value.name),
            ),
            EditField::Assignees => patch(
                &mut item.assignees,
                &self.action,
                |person| &person.login,
                |value| Some(&value.name),
            ),
            EditField::Project => patch(
                &mut item.projects,
                &self.action,
                |project| &project.url,
                |value| value.url.as_deref(),
            ),
        }
    }
}

/// Applies a change to a list shown in a row. `key` and `value_key` identify a value (the rows don't have node IDs).
fn patch<T: for<'a> From<&'a EditValue>>(
    list: &mut Vec<T>,
    action: &Action,
    key: impl Fn(&T) -> &str,
    value_key: impl Fn(&EditValue) -> Option<&str>,
) {
    match action {
        Action::Actual(values) => *list = values.iter().map(T::from).collect(),
        Action::Delta(delta) => {
            list.retain(|t| !delta.remove.iter().any(|v| value_key(v) == Some(key(t))));
            for value in &delta.add {
                if !list.iter().any(|t| value_key(value) == Some(key(t))) {
                    list.push(T::from(value));
                }
            }
        }
    }
}

/// Result of registering a change.
pub struct Registered {
    /// What to pass to "Undo". `None` if there is nothing to undo.
    pub change: Option<u32>,
    /// Fields that now have something to send.
    pub ready: Vec<EditKey>,
    /// Whether a part of it waits for the time to undo.
    pub held: bool,
}

/// Result of undoing a change.
#[derive(Debug, Default, PartialEq)]
pub struct Undone {
    pub targets: Vec<EditTarget>,
    pub ready: Vec<EditKey>,
    /// Whether the item had already been sent for removal from a project, which discards its Status and other fields there.
    pub project_fields_lost: bool,
}

/// What to send next.
pub struct Outgoing {
    pub id: u32,
    pub target: EditTarget,
    pub field: EditField,
    pub delta: Delta,
}

/// Changes made in the app, oldest first.
#[derive(Default)]
pub struct EditLog {
    edits: Vec<Edit>,
    last_id: u32,
}

impl EditLog {
    fn next_id(&mut self) -> u32 {
        self.last_id = self.last_id.wrapping_add(1);
        self.last_id
    }

    /// Adds a change. Changes still held are released, since "Undo" now refers to the new one.
    pub fn register(
        &mut self,
        target: EditTarget,
        field: EditField,
        mut delta: Delta,
    ) -> Registered {
        self.cancel_held_removals(&target, field, &mut delta);
        let mut ready = self.release(None);
        if delta.is_empty() {
            return Registered {
                change: None,
                ready,
                held: false,
            };
        }
        // Removing an item from a project discards its Status and other fields there, so it is held while it can be undone.
        let removed = if field == EditField::Project {
            std::mem::take(&mut delta.remove)
        } else {
            Vec::new()
        };
        let held = Delta {
            add: Vec::new(),
            remove: removed,
        };
        let is_held = !held.is_empty();
        let change = self.next_id();
        for (delta, state) in [(delta, State::Queued), (held, State::Held)] {
            if delta.is_empty() {
                continue;
            }
            let edit = Edit {
                id: self.next_id(),
                change: Some(change),
                reverts: None,
                target: target.clone(),
                field,
                action: Action::Delta(delta),
                state,
            };
            if edit.state == State::Queued {
                ready.push(edit.key());
            }
            self.edits.push(edit);
        }
        Registered {
            change: Some(change),
            ready,
            held: is_held,
        }
    }

    /// Adding back a project whose removal hasn't been sent yet just drops the removal, which keeps its fields.
    fn cancel_held_removals(&mut self, target: &EditTarget, field: EditField, delta: &mut Delta) {
        for edit in &mut self.edits {
            if edit.state != State::Held
                || edit.field != field
                || edit.target.item_id != target.item_id
            {
                continue;
            }
            if let Action::Delta(held) = &mut edit.action {
                delta.add.retain(|value| {
                    let before = held.remove.len();
                    held.remove.retain(|v| v.id != value.id);
                    held.remove.len() == before
                });
            }
        }
        self.edits
            .retain(|e| !matches!(&e.action, Action::Delta(delta) if delta.is_empty()));
    }

    /// Makes held changes ready to be sent (only those of `change`, if given).
    pub fn release(&mut self, change: Option<u32>) -> Vec<EditKey> {
        self.edits
            .iter_mut()
            .filter(|e| e.state == State::Held && (change.is_none() || e.change == change))
            .map(|e| {
                e.state = State::Queued;
                e.key()
            })
            .collect()
    }

    /// Fields with changes that haven't finished being sent.
    pub fn unfinished(&self) -> Vec<EditKey> {
        let mut keys: Vec<EditKey> = Vec::new();
        for edit in &self.edits {
            if matches!(edit.state, State::Queued | State::Sending) && !keys.contains(&edit.key()) {
                keys.push(edit.key());
            }
        }
        keys
    }

    /// Undoes a change. Parts not sent yet are dropped; the others are reversed, after they finish.
    pub fn undo(&mut self, change: u32) -> Undone {
        let mut undone = Undone::default();
        let parts: Vec<Edit> = self
            .edits
            .iter()
            .filter(|e| e.change == Some(change))
            .cloned()
            .collect();
        for part in parts {
            if !undone.targets.contains(&part.target) {
                undone.targets.push(part.target.clone());
            }
            if matches!(part.state, State::Held | State::Queued) {
                self.edits.retain(|e| e.id != part.id);
                continue;
            }
            let Action::Delta(Delta { add, remove }) = part.action else {
                continue;
            };
            undone.project_fields_lost |= part.field == EditField::Project && !remove.is_empty();
            if let Some(edit) = self.edits.iter_mut().find(|e| e.id == part.id) {
                edit.change = None;
            }
            let reverse = Edit {
                id: self.next_id(),
                change: None,
                reverts: Some(part.id),
                target: part.target,
                field: part.field,
                action: Action::Delta(Delta {
                    add: remove,
                    remove: add,
                }),
                state: State::Queued,
            };
            undone.ready.push(reverse.key());
            self.edits.push(reverse);
        }
        undone
    }

    /// Takes the next change to send for `key`, marking it as being sent.
    pub fn take_next(&mut self, key: &EditKey) -> Option<Outgoing> {
        let edit = self
            .edits
            .iter_mut()
            .find(|e| e.state == State::Queued && e.matches(key))?;
        edit.state = State::Sending;
        let Action::Delta(delta) = &edit.action else {
            return None;
        };
        Some(Outgoing {
            id: edit.id,
            target: edit.target.clone(),
            field: edit.field,
            delta: delta.clone(),
        })
    }

    pub fn finish(&mut self, id: u32, at: f64) {
        if let Some(edit) = self.edits.iter_mut().find(|e| e.id == id) {
            edit.state = State::Done(at);
        }
    }

    /// Takes back a change that failed, along with what depended on it. Shows `actual` (what GitHub has, and when it was read)
    /// instead if it is known. Returns the change it belonged to.
    pub fn fail(&mut self, id: u32, actual: Option<(Vec<EditValue>, f64)>) -> Option<u32> {
        let index = self.edits.iter().position(|e| e.id == id)?;
        let change = self.edits[index].change.take();
        match actual {
            Some((values, at)) => {
                self.edits[index].action = Action::Actual(values);
                self.edits[index].state = State::Done(at);
            }
            None => {
                self.edits.remove(index);
            }
        }
        // If adding to one project failed, don't go on to remove the item from another.
        self.edits.retain(|e| {
            e.reverts != Some(id)
                && !(e.state == State::Held && change.is_some() && e.change == change)
        });
        change
    }

    /// Lays the changes over a search result that may not show them yet.
    pub fn overlay(&self, stored: &Arc<StoredSearch>) -> Arc<StoredSearch> {
        let Some(result) = &stored.result else {
            return Arc::clone(stored);
        };
        let edits: Vec<&Edit> = self
            .edits
            .iter()
            .filter(|e| e.applies_to(stored.result_at))
            .collect();
        if edits.is_empty()
            || !result
                .items
                .iter()
                .any(|item| edits.iter().any(|e| e.target.item_id == item.id))
        {
            return Arc::clone(stored);
        }
        let mut result = github::SearchResult::clone(result);
        for edit in edits {
            for item in result
                .items
                .iter_mut()
                .filter(|item| item.id == edit.target.item_id)
            {
                edit.apply(item);
            }
        }
        Arc::new(StoredSearch {
            result: Some(Arc::new(result)),
            ..StoredSearch::clone(stored)
        })
    }

    /// Lays the changes over the choices read at `read_at`.
    pub fn overlay_choices(&self, choices: &mut Vec<EditChoice>, key: &EditKey, read_at: f64) {
        for edit in self
            .edits
            .iter()
            .filter(|e| e.matches(key) && e.applies_to(read_at))
        {
            // What was read is newer than `Actual`.
            let Action::Delta(delta) = &edit.action else {
                continue;
            };
            for (values, selected) in [(&delta.remove, false), (&delta.add, true)] {
                for value in values {
                    match choices.iter_mut().find(|c| c.value.id == value.id) {
                        Some(choice) => choice.selected = selected,
                        None => choices.push(EditChoice {
                            value: value.clone(),
                            selected,
                            locked: None,
                        }),
                    }
                }
            }
        }
    }

    /// Forgets saved changes that no result needs anymore. `oldest` is when the oldest stored result was fetched.
    pub fn prune(&mut self, oldest: f64, now: f64) {
        self.edits.retain(|e| match e.state {
            State::Done(at) => is_needed(at, oldest, now),
            _ => true,
        });
    }
}

// ---- Reading the current values and the choices ----

const LABELS_QUERY: &str = r"
query ($id: ID!, $after: String) {
  node(id: $id) {
    ... on Labelable {
      page: labels(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { id name color } }
    }
  }
}
";

const ASSIGNEES_QUERY: &str = r"
query ($id: ID!, $after: String) {
  node(id: $id) {
    ... on Assignable {
      page: assignees(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { id name: login avatarUrl(size: 40) }
      }
    }
  }
}
";

const PROJECTS_QUERY: &str = r"
query ($id: ID!, $after: String) {
  node(id: $id) {
    ... on Issue {
      page: projectItems(first: 100, after: $after, includeArchived: true) {
        pageInfo { hasNextPage endCursor }
        nodes { id isArchived project { id name: title url closed viewerCanUpdate } }
      }
    }
  }
}
";

const LABEL_CHOICES_QUERY: &str = r"
query ($id: ID!, $after: String) {
  node(id: $id) {
    ... on RepositoryNode {
      repository {
        page: labels(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { id name color } }
      }
    }
  }
}
";

const ASSIGNEE_CHOICES_QUERY: &str = r"
query ($id: ID!, $after: String) {
  node(id: $id) {
    ... on RepositoryNode {
      repository {
        page: assignableUsers(first: 100, after: $after) {
          pageInfo { hasNextPage endCursor }
          nodes { id name: login avatarUrl(size: 40) }
        }
      }
    }
  }
}
";

/// Projects of the repository's owner (account or org).
const PROJECT_CHOICES_QUERY: &str = r"
query ($id: ID!, $after: String) {
  node(id: $id) {
    ... on RepositoryNode {
      repository {
        owner {
          ... on ProjectV2Owner {
            page: projectsV2(first: 100, after: $after) {
              pageInfo { hasNextPage endCursor }
              nodes { id name: title url closed viewerCanUpdate }
            }
          }
        }
      }
    }
  }
}
";

const REPO_LABELS_QUERY: &str = r"
query ($id: ID!, $after: String) {
  node(id: $id) {
    ... on Repository {
      page: labels(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { id name color } }
    }
  }
}
";

const REPO_ASSIGNEES_QUERY: &str = r"
query ($id: ID!, $after: String) {
  node(id: $id) {
    ... on Repository {
      page: assignableUsers(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { id name: login avatarUrl(size: 40) }
      }
    }
  }
}
";

const REPO_PROJECTS_QUERY: &str = r"
query ($id: ID!, $after: String) {
  node(id: $id) {
    ... on Repository {
      owner {
        ... on ProjectV2Owner {
          page: projectsV2(first: 100, after: $after) {
            pageInfo { hasNextPage endCursor }
            nodes { id name: title url closed viewerCanUpdate }
          }
        }
      }
    }
  }
}
";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Page<T> {
    page_info: PageInfo,
    nodes: Vec<Option<T>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ValueNode {
    id: String,
    name: String,
    color: Option<String>,
    avatar_url: Option<String>,
    url: Option<String>,
    /// Projects only.
    #[serde(default)]
    closed: bool,
    /// Projects only.
    #[serde(default)]
    viewer_can_update: bool,
}

impl From<ValueNode> for EditValue {
    fn from(node: ValueNode) -> Self {
        EditValue {
            id: node.id,
            name: node.name,
            color: node.color,
            avatar_url: node.avatar_url,
            url: node.url,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectItemNode {
    id: String,
    is_archived: bool,
    /// `null` for projects you don't have permission to read.
    project: Option<ValueNode>,
}

/// Turns the first error GitHub returned into an `AppError`.
fn to_error(errors: &[GraphQlError], field: EditField) -> Option<AppError> {
    let first = errors.first()?;
    let missing_scope = errors
        .iter()
        .any(|e| e.kind.as_deref() == Some("INSUFFICIENT_SCOPES"));
    Some(if missing_scope && field == EditField::Project {
        AppError::MissingProjectScope
    } else {
        AppError::Edit(first.message.clone())
    })
}

/// Reading projects works with `read:project`, but changing them doesn't. Checked before offering choices that can't be saved.
fn check_scopes(scopes: Option<&str>, field: EditField) -> Result<(), AppError> {
    match scopes {
        Some(scopes)
            if field == EditField::Project
                && !scopes.split(',').any(|scope| scope.trim() == "project") =>
        {
            Err(AppError::MissingProjectScope)
        }
        _ => Ok(()),
    }
}

/// Extracts the list at `pointer` from a response.
fn parse_page<T: serde::de::DeserializeOwned>(
    body: &str,
    pointer: &str,
    field: EditField,
) -> Result<Page<T>, AppError> {
    #[derive(Deserialize)]
    struct Response {
        #[serde(default)]
        data: serde_json::Value,
        #[serde(default)]
        errors: Vec<GraphQlError>,
    }
    let unreadable =
        |e: serde_json::Error| AppError::Unexpected(format!("Cannot read the response: {e}"));
    let mut response: Response = serde_json::from_str(body).map_err(unreadable)?;
    match response.data.pointer_mut(pointer).map(|page| page.take()) {
        Some(page) if !page.is_null() => serde_json::from_value(page).map_err(unreadable),
        _ => Err(to_error(&response.errors, field)
            .unwrap_or_else(|| AppError::Edit(format!("GitHub returned no {}", field.noun())))),
    }
}

/// Fetches every page of the list at `pointer`.
async fn fetch_pages<T: serde::de::DeserializeOwned>(
    client: &reqwest::Client,
    token: &str,
    query: &str,
    pointer: &str,
    item_id: &str,
    field: EditField,
) -> Result<Vec<T>, AppError> {
    let mut list = Vec::new();
    let mut after: Option<String> = None;
    for _ in 0..MAX_PAGES {
        let body = serde_json::json!({
            "query": query,
            "variables": { "id": item_id, "after": after },
        });
        let reply = github::send(client, token, &body).await?;
        check_scopes(reply.scopes.as_deref(), field)?;
        let page: Page<T> = parse_page(&reply.body, pointer, field)?;
        list.extend(page.nodes.into_iter().flatten());
        match (page.page_info.has_next_page, page.page_info.end_cursor) {
            (true, Some(cursor)) => after = Some(cursor),
            _ => break,
        }
    }
    Ok(list)
}

/// A value the item has now.
struct Current {
    value: EditValue,
    locked: Option<&'static str>,
    /// Whether the list shows it (closed projects and archived items are not shown).
    shown: bool,
    /// ID of the item within the project (projects only).
    project_item_id: Option<String>,
}

impl From<ValueNode> for Current {
    fn from(node: ValueNode) -> Self {
        Current {
            value: node.into(),
            locked: None,
            shown: true,
            project_item_id: None,
        }
    }
}

impl Current {
    fn from_project(node: ProjectItemNode) -> Option<Self> {
        let project = node.project?;
        Some(Current {
            locked: if node.is_archived {
                Some("Archived")
            } else if project.closed {
                Some("Closed")
            } else if !project.viewer_can_update {
                Some("Read-only")
            } else {
                None
            },
            shown: !node.is_archived && !project.closed,
            project_item_id: Some(node.id),
            value: project.into(),
        })
    }
}

async fn fetch_current(
    client: &reqwest::Client,
    token: &str,
    item_id: &str,
    field: EditField,
) -> Result<Vec<Current>, AppError> {
    const POINTER: &str = "/node/page";
    let query = match field {
        EditField::Labels => LABELS_QUERY,
        EditField::Assignees => ASSIGNEES_QUERY,
        EditField::Project => {
            let items: Vec<ProjectItemNode> =
                fetch_pages(client, token, PROJECTS_QUERY, POINTER, item_id, field).await?;
            return Ok(items
                .into_iter()
                .filter_map(Current::from_project)
                .collect());
        }
    };
    let nodes: Vec<ValueNode> = fetch_pages(client, token, query, POINTER, item_id, field).await?;
    Ok(nodes.into_iter().map(Current::from).collect())
}

/// Values the list should show for the item, read from GitHub (after a change failed).
pub async fn fetch_actual(
    client: &reqwest::Client,
    token: &str,
    item_id: &str,
    field: EditField,
) -> Result<Vec<EditValue>, AppError> {
    let current = fetch_current(client, token, item_id, field).await?;
    Ok(current
        .into_iter()
        .filter(|c| c.shown)
        .map(|c| c.value)
        .collect())
}

/// Fetches what can be chosen for a field of an item, and which of it the item has now.
pub async fn fetch_choices(
    client: &reqwest::Client,
    token: &str,
    item_id: &str,
    field: EditField,
) -> Result<Vec<EditChoice>, AppError> {
    let (query, pointer) = match field {
        EditField::Labels => (LABEL_CHOICES_QUERY, "/node/repository/page"),
        EditField::Assignees => (ASSIGNEE_CHOICES_QUERY, "/node/repository/page"),
        EditField::Project => (PROJECT_CHOICES_QUERY, "/node/repository/owner/page"),
    };
    let (current, available) = futures::future::try_join(
        fetch_current(client, token, item_id, field),
        fetch_pages::<ValueNode>(client, token, query, pointer, item_id, field),
    )
    .await?;
    Ok(merge_choices(current, offered(available, field)))
}

/// Fetches what can be chosen for a field of a new issue in a repository. Nothing is selected.
pub async fn fetch_new_issue_choices(
    client: &reqwest::Client,
    token: &str,
    repository_id: &str,
    field: EditField,
) -> Result<Vec<EditChoice>, AppError> {
    let (query, pointer) = match field {
        EditField::Labels => (REPO_LABELS_QUERY, "/node/page"),
        EditField::Assignees => (REPO_ASSIGNEES_QUERY, "/node/page"),
        EditField::Project => (REPO_PROJECTS_QUERY, "/node/owner/page"),
    };
    let available =
        fetch_pages::<ValueNode>(client, token, query, pointer, repository_id, field).await?;
    Ok(merge_choices(Vec::new(), offered(available, field)))
}

/// Leaves out projects that are closed or can't be changed.
fn offered(nodes: Vec<ValueNode>, field: EditField) -> impl Iterator<Item = EditValue> {
    nodes
        .into_iter()
        .filter(move |node| field != EditField::Project || (!node.closed && node.viewer_can_update))
        .map(EditValue::from)
}

fn merge_choices(
    current: Vec<Current>,
    available: impl Iterator<Item = EditValue>,
) -> Vec<EditChoice> {
    let mut choices: Vec<EditChoice> = current
        .into_iter()
        .map(|c| EditChoice {
            value: c.value,
            selected: true,
            locked: c.locked.map(String::from),
        })
        .collect();
    let has: std::collections::HashSet<String> =
        choices.iter().map(|c| c.value.id.clone()).collect();
    choices.extend(
        available
            .filter(|value| !has.contains(&value.id))
            .map(|value| EditChoice {
                value,
                selected: false,
                locked: None,
            }),
    );
    choices
}

/// Selected values first, then by name.
pub fn sort_choices(choices: &mut [EditChoice]) {
    choices.sort_by_cached_key(|c| (!c.selected, c.value.name.to_lowercase()));
}

pub fn edit_key(item_id: &str, field: EditField) -> EditKey {
    EditKey {
        item_id: item_id.to_string(),
        field,
    }
}

// ---- Sending ----

/// Request that changes labels or assignees. Removes first, so a replacement fits within GitHub's limit per item.
fn people_or_labels_request(item_id: &str, field: EditField, delta: &Delta) -> serde_json::Value {
    let (remove, add, item, values) = match field {
        EditField::Assignees => (
            "removeAssigneesFromAssignable",
            "addAssigneesToAssignable",
            "assignableId",
            "assigneeIds",
        ),
        _ => (
            "removeLabelsFromLabelable",
            "addLabelsToLabelable",
            "labelableId",
            "labelIds",
        ),
    };
    let mut params = String::from("$id: ID!");
    let mut steps = String::new();
    let mut variables = serde_json::json!({ "id": item_id });
    for (name, mutation, list) in [("remove", remove, &delta.remove), ("add", add, &delta.add)] {
        if list.is_empty() {
            continue;
        }
        params += &format!(", ${name}: [ID!]!");
        steps += &format!(
            "  {name}: {mutation}(input: {{ {item}: $id, {values}: ${name} }}) {{ clientMutationId }}\n"
        );
        variables[name] = list.iter().map(|v| v.id.as_str()).collect();
    }
    serde_json::json!({
        "query": format!("mutation ({params}) {{\n{steps}}}"),
        "variables": variables,
    })
}

/// Request that adds the item to projects and removes it from others. `removed` are pairs of a project ID and the item's ID in it.
/// `None` if there is nothing to send.
pub fn project_request(
    item_id: &str,
    added: &[EditValue],
    removed: &[(String, String)],
) -> Option<serde_json::Value> {
    let mut params = Vec::new();
    let mut steps = String::new();
    let mut variables = serde_json::Map::new();
    let mut variable = |name: String, value: &str| {
        params.push(format!("${name}: ID!"));
        variables.insert(name, value.into());
    };
    if !added.is_empty() {
        variable("id".into(), item_id);
    }
    for (i, project) in added.iter().enumerate() {
        variable(format!("add{i}"), &project.id);
        steps += &format!(
            "  add{i}: addProjectV2ItemById(input: {{ projectId: $add{i}, contentId: $id }}) {{ clientMutationId }}\n"
        );
    }
    for (i, (project_id, project_item_id)) in removed.iter().enumerate() {
        variable(format!("project{i}"), project_id);
        variable(format!("item{i}"), project_item_id);
        steps += &format!(
            "  remove{i}: deleteProjectV2Item(input: {{ projectId: $project{i}, itemId: $item{i} }}) {{ clientMutationId }}\n"
        );
    }
    (!steps.is_empty()).then(|| {
        serde_json::json!({
            "query": format!("mutation ({}) {{\n{steps}}}", params.join(", ")),
            "variables": variables,
        })
    })
}

/// Any error means that at least a part of the change was not saved.
pub fn check_saved(body: &str, field: EditField) -> Result<(), AppError> {
    #[derive(Deserialize)]
    struct Response {
        #[serde(default)]
        errors: Vec<GraphQlError>,
    }
    let response: Response = serde_json::from_str(body)
        .map_err(|e| AppError::Unexpected(format!("Cannot read the response: {e}")))?;
    to_error(&response.errors, field).map_or(Ok(()), Err)
}

/// Those of the projects that the item was added to, according to the reply to `project_request`. Empty if it can't be read.
pub fn added_projects<'a>(body: &str, projects: &'a [EditValue]) -> Vec<&'a EditValue> {
    let response: serde_json::Value = serde_json::from_str(body).unwrap_or_default();
    projects
        .iter()
        .enumerate()
        .filter(|(i, _)| !response["data"][format!("add{i}")].is_null())
        .map(|(_, project)| project)
        .collect()
}

/// Saves a change to GitHub.
pub async fn save(
    client: &reqwest::Client,
    token: &str,
    item_id: &str,
    field: EditField,
    delta: &Delta,
) -> Result<(), AppError> {
    let request = if field == EditField::Project {
        // Removing needs the item's ID within each project, which changes every time it is added.
        let current = if delta.remove.is_empty() {
            Vec::new()
        } else {
            fetch_current(client, token, item_id, field).await?
        };
        let removed: Vec<(String, String)> = current
            .into_iter()
            .filter(|c| c.locked.is_none() && delta.remove.iter().any(|v| v.id == c.value.id))
            .filter_map(|c| Some((c.value.id, c.project_item_id?)))
            .collect();
        match project_request(item_id, &delta.add, &removed) {
            Some(request) => request,
            // Someone else already removed it.
            None => return Ok(()),
        }
    } else {
        people_or_labels_request(item_id, field, delta)
    };
    let reply = github::send(client, token, &request).await?;
    check_saved(&reply.body, field)
}

/// Says which item and field an error is about. Errors with their own instructions are kept as they are.
pub fn describe_failure(error: AppError, outgoing: &Outgoing) -> AppError {
    let reason = match error {
        AppError::GhNotFound | AppError::NotLoggedIn(_) | AppError::MissingProjectScope => {
            return error;
        }
        AppError::Edit(message) => message,
        other => other.to_string(),
    };
    AppError::Edit(format!(
        "Could not change the {} of {}: {reason}",
        outgoing.field.noun(),
        outgoing.target.reference
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cache::tests::{item, stored};

    fn value(name: &str) -> EditValue {
        EditValue {
            id: format!("id-{name}"),
            name: name.into(),
            color: None,
            avatar_url: None,
            url: Some(format!("https://github.com/{name}")),
        }
    }

    fn delta(add: &[&str], remove: &[&str]) -> Delta {
        let values = |names: &[&str]| names.iter().map(|n| value(n)).collect();
        Delta {
            add: values(add),
            remove: values(remove),
        }
    }

    fn target(item_id: &str) -> EditTarget {
        EditTarget {
            section_id: "o".into(),
            kind: ItemKind::Issues,
            item_id: item_id.into(),
            reference: "o/r#1".into(),
        }
    }

    /// An item in project `p` with label `old`, fetched at `at`.
    fn search(at: f64) -> Arc<StoredSearch> {
        let mut a = item("a", "1");
        a.labels = vec![Label {
            name: "old".into(),
            color: "000000".into(),
        }];
        a.projects = vec![Project {
            title: "p".into(),
            url: "https://github.com/p".into(),
        }];
        Arc::new(StoredSearch {
            result_at: at,
            ..stored(2, vec![a, item("b", "1")])
        })
    }

    fn first(log: &EditLog, at: f64) -> Item {
        log.overlay(&search(at)).result.as_ref().unwrap().items[0].clone()
    }

    fn labels(log: &EditLog, at: f64) -> Vec<String> {
        first(log, at).labels.into_iter().map(|l| l.name).collect()
    }

    fn projects(log: &EditLog) -> Vec<String> {
        let item = first(log, 0.0);
        item.projects.into_iter().map(|p| p.title).collect()
    }

    /// Registers a change and returns what "Undo" needs.
    fn change(log: &mut EditLog, field: EditField, delta: Delta) -> Option<u32> {
        log.register(target("a"), field, delta).change
    }

    fn take(log: &mut EditLog, field: EditField) -> Option<Outgoing> {
        log.take_next(&edit_key("a", field))
    }

    use EditField::{Assignees, Labels, Project as InProject};

    #[test]
    fn lays_a_change_over_results_until_search_catches_up() {
        let mut log = EditLog::default();
        change(&mut log, Labels, delta(&["new"], &["old"]));
        assert_eq!(labels(&log, 1e12), ["new"], "applies while unsaved");
        let sent = take(&mut log, Labels).unwrap();
        assert_eq!(sent.delta, delta(&["new"], &["old"]));
        assert_eq!(labels(&log, 1e12), ["new"]);

        log.finish(sent.id, 1000.0);
        assert_eq!(labels(&log, 0.0), ["new"]);
        assert_eq!(labels(&log, 1000.0 + SEARCH_LAG_MS - 1.0), ["new"]);
        assert_eq!(labels(&log, 1000.0 + SEARCH_LAG_MS), ["old"]);
    }

    #[test]
    fn keeps_values_the_change_does_not_mention_and_other_items() {
        let mut log = EditLog::default();
        let before = search(0.0);
        assert!(Arc::ptr_eq(&log.overlay(&before), &before));
        change(&mut log, Labels, delta(&["new", "old"], &["missing"]));
        assert_eq!(labels(&log, 0.0), ["old", "new"], "no duplicates");
        change(&mut log, Assignees, delta(&["me"], &[]));
        let after = log.overlay(&before);
        let items = &after.result.as_ref().unwrap().items;
        assert_eq!(items[0].assignees[0].login, "me");
        assert_eq!(items[1], before.result.as_ref().unwrap().items[1]);
    }

    #[test]
    fn sends_changes_to_the_same_field_in_order() {
        let mut log = EditLog::default();
        change(&mut log, Labels, delta(&["x"], &[]));
        change(&mut log, Labels, delta(&[], &["x"]));
        assert_eq!(log.unfinished().len(), 1);
        assert_eq!(take(&mut log, Labels).unwrap().delta, delta(&["x"], &[]));
        assert_eq!(take(&mut log, Labels).unwrap().delta, delta(&[], &["x"]));
        assert!(take(&mut log, Labels).is_none());
        assert_eq!(labels(&log, 0.0), ["old"]);
    }

    #[test]
    fn holds_removal_from_a_project_until_released() {
        let mut log = EditLog::default();
        let registered = log.register(target("a"), InProject, delta(&["q"], &["p"]));
        assert!(registered.held);
        assert_eq!(registered.ready.len(), 1);
        assert_eq!(projects(&log), ["q"], "shown as removed right away");
        // Only the addition is sent at first.
        assert_eq!(take(&mut log, InProject).unwrap().delta, delta(&["q"], &[]));
        assert!(take(&mut log, InProject).is_none());
        assert_eq!(log.release(registered.change).len(), 1);
        assert_eq!(take(&mut log, InProject).unwrap().delta, delta(&[], &["p"]));
    }

    #[test]
    fn the_next_change_releases_held_removals() {
        let mut log = EditLog::default();
        change(&mut log, InProject, delta(&[], &["p"]));
        let next = log.register(target("b"), Labels, delta(&["x"], &[]));
        assert_eq!(next.ready.len(), 2);
        assert!(take(&mut log, InProject).is_some());
    }

    #[test]
    fn adding_back_a_held_removal_sends_nothing() {
        let mut log = EditLog::default();
        change(&mut log, InProject, delta(&[], &["p"]));
        let back = log.register(target("a"), InProject, delta(&["p"], &[]));
        assert_eq!(back.change, None);
        assert!(back.ready.is_empty() && log.unfinished().is_empty());
        assert_eq!(projects(&log), ["p"]);
    }

    #[test]
    fn undoing_drops_what_was_not_sent() {
        let mut log = EditLog::default();
        let id = change(&mut log, InProject, delta(&[], &["p"])).unwrap();
        let undone = log.undo(id);
        assert!(undone.ready.is_empty() && !undone.project_fields_lost);
        assert_eq!(undone.targets, [target("a")]);
        assert_eq!(projects(&log), ["p"]);
        assert!(log.release(None).is_empty());
    }

    #[test]
    fn undoing_reverses_what_was_sent_once() {
        let mut log = EditLog::default();
        let id = change(&mut log, Labels, delta(&["new"], &["old"])).unwrap();
        let sent = take(&mut log, Labels).unwrap();
        // Undone while still being sent.
        assert_eq!(log.undo(id).ready.len(), 1);
        assert_eq!(labels(&log, 0.0), ["old"]);
        assert_eq!(log.undo(id), Undone::default());
        log.finish(sent.id, 1.0);
        let reverse = take(&mut log, Labels).unwrap();
        assert_eq!(reverse.delta, delta(&["old"], &["new"]));
        assert!(take(&mut log, Labels).is_none());
    }

    #[test]
    fn undoing_a_sent_removal_reports_lost_project_fields() {
        let mut log = EditLog::default();
        let id = change(&mut log, InProject, delta(&[], &["p"])).unwrap();
        log.release(Some(id));
        take(&mut log, InProject).unwrap();
        assert!(log.undo(id).project_fields_lost);
        assert_eq!(take(&mut log, InProject).unwrap().delta, delta(&["p"], &[]));
    }

    #[test]
    fn failure_restores_the_value_and_drops_what_depended_on_it() {
        let mut log = EditLog::default();
        let id = change(&mut log, Labels, delta(&["new"], &[])).unwrap();
        let sent = take(&mut log, Labels).unwrap();
        log.undo(id);
        log.fail(sent.id, None);
        assert_eq!(labels(&log, 0.0), ["old"]);
        assert!(log.unfinished().is_empty(), "nothing to reverse");

        // Adding to q failed, so the item stays in p.
        let id = change(&mut log, InProject, delta(&["q"], &["p"]));
        let sent = take(&mut log, InProject).unwrap();
        assert_eq!(log.fail(sent.id, None), id);
        assert_eq!(projects(&log), ["p"]);
        assert!(log.release(None).is_empty());
    }

    #[test]
    fn failure_shows_what_github_has_under_later_changes() {
        let mut log = EditLog::default();
        change(&mut log, Labels, delta(&["x", "y"], &[]));
        let sent = take(&mut log, Labels).unwrap();
        change(&mut log, Labels, delta(&["z"], &[]));
        log.fail(sent.id, Some((vec![value("old"), value("x")], 5.0)));
        assert_eq!(labels(&log, 0.0), ["old", "x", "z"]);
    }

    #[test]
    fn forgets_saved_changes_no_result_needs() {
        let mut log = EditLog::default();
        change(&mut log, Labels, delta(&["new"], &[]));
        let sent = take(&mut log, Labels).unwrap();
        log.finish(sent.id, 0.0);
        log.prune(SEARCH_LAG_MS, KEEP_MS - 1.0);
        assert_eq!(log.edits.len(), 1, "a search may still be running");
        log.prune(SEARCH_LAG_MS - 1.0, KEEP_MS);
        assert_eq!(log.edits.len(), 1, "an old result still needs it");
        log.prune(SEARCH_LAG_MS, KEEP_MS);
        assert!(log.edits.is_empty());
    }

    #[test]
    fn lays_changes_over_choices() {
        let mut log = EditLog::default();
        change(&mut log, Labels, delta(&["b", "gone"], &["a"]));
        let choice = |name: &str, selected| EditChoice {
            value: value(name),
            selected,
            locked: None,
        };
        let mut choices = vec![choice("a", true), choice("b", false), choice("c", false)];
        log.overlay_choices(&mut choices, &edit_key("a", Labels), 0.0);
        sort_choices(&mut choices);
        assert_eq!(
            choices,
            [
                choice("b", true),
                choice("gone", true),
                choice("a", false),
                choice("c", false)
            ]
        );
    }

    #[test]
    fn locks_projects_that_cannot_be_changed() {
        let body = r#"{"data":{"node":{"page":{"pageInfo":{"hasNextPage":false,"endCursor":null},"nodes":[
            {"id":"I1","isArchived":true,"project":{"id":"P1","name":"One","url":"u1","closed":false,"viewerCanUpdate":true}},
            {"id":"I2","isArchived":false,"project":{"id":"P2","name":"Two","url":"u2","closed":true,"viewerCanUpdate":true}},
            {"id":"I3","isArchived":false,"project":{"id":"P3","name":"Three","url":"u3","closed":false,"viewerCanUpdate":false}},
            {"id":"I4","isArchived":false,"project":{"id":"P4","name":"Four","url":"u4","closed":false,"viewerCanUpdate":true}},
            {"id":"I5","isArchived":false,"project":null}]}}}}"#;
        let page: Page<ProjectItemNode> = parse_page(body, "/node/page", InProject).unwrap();
        let current: Vec<Current> = page
            .nodes
            .into_iter()
            .flatten()
            .filter_map(Current::from_project)
            .collect();
        let shown: Vec<bool> = current.iter().map(|c| c.shown).collect();
        assert_eq!(shown, [false, false, true, true]);
        let available = ["P1", "P9"].map(|id| EditValue {
            id: id.into(),
            ..value(id)
        });
        let choices = merge_choices(current, available.into_iter());
        let got: Vec<_> = choices
            .iter()
            .map(|c| (c.value.id.as_str(), c.selected, c.locked.as_deref()))
            .collect();
        assert_eq!(
            got,
            [
                ("P1", true, Some("Archived")),
                ("P2", true, Some("Closed")),
                ("P3", true, Some("Read-only")),
                ("P4", true, None),
                ("P9", false, None),
            ]
        );
    }

    #[test]
    fn detects_a_missing_project_scope() {
        let missing = Err(AppError::MissingProjectScope);
        assert_eq!(check_scopes(Some("repo, read:project"), InProject), missing);
        assert_eq!(check_scopes(Some(""), InProject), missing);
        assert_eq!(check_scopes(Some("gist, project, repo"), InProject), Ok(()));
        assert_eq!(check_scopes(Some("repo"), Labels), Ok(()));
        // Fine-grained tokens have no scopes.
        assert_eq!(check_scopes(None, InProject), Ok(()));

        let body = r#"{"errors":[{"type":"INSUFFICIENT_SCOPES","message":"Your token"}]}"#;
        assert_eq!(check_saved(body, InProject), missing);
        assert!(matches!(
            parse_page::<ValueNode>(body, "/node/page", InProject),
            Err(AppError::MissingProjectScope)
        ));
        assert_eq!(
            check_saved(body, Labels),
            Err(AppError::Edit("Your token".into()))
        );
    }

    #[test]
    fn any_error_means_not_saved() {
        let partial = r#"{"data":{"remove":{},"add":null},"errors":[{"type":"NOT_FOUND","message":"No such label"}]}"#;
        assert_eq!(
            check_saved(partial, Labels),
            Err(AppError::Edit("No such label".into()))
        );
        assert_eq!(check_saved(r#"{"data":{"add":{}}}"#, Labels), Ok(()));
    }

    #[test]
    fn requests_contain_only_the_difference() {
        let request = people_or_labels_request("I", Labels, &delta(&["x"], &[]));
        let query = request["query"].as_str().unwrap();
        assert!(query.contains("addLabelsToLabelable") && !query.contains("remove"));
        assert_eq!(
            request["variables"],
            serde_json::json!({ "id": "I", "add": ["id-x"] })
        );
        let request = people_or_labels_request("I", Assignees, &delta(&["x"], &["y"]));
        let query = request["query"].as_str().unwrap();
        assert!(query.find("removeAssignees").unwrap() < query.find("addAssignees").unwrap());

        let removed = [("P".to_string(), "PI".to_string())];
        let request = project_request("I", &[], &removed).unwrap();
        assert_eq!(
            request["variables"],
            serde_json::json!({ "project0": "P", "item0": "PI" })
        );
        assert!(project_request("I", &[], &[]).is_none());
    }
}
