//! Runs GitHub GraphQL API searches and shapes the results for the frontend.

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::error::AppError;

const GRAPHQL_URL: &str = "https://api.github.com/graphql";
const MARKDOWN_URL: &str = "https://api.github.com/markdown";

/// Items fetched per request (the maximum GitHub allows).
const PAGE_SIZE: usize = 100;
/// GitHub returns at most this many results per search, however many match.
const MAX_SEARCH_RESULTS: usize = 1000;

/// Fields shared by issues and PRs.
///
/// Views are narrowed down by labels, people and projects inside the app, so these lists are fetched in full
/// (GitHub allows 100 labels per item). Raising `first` here doesn't change the rate limit cost, which depends only on
/// the number of lists.
macro_rules! common_fields {
    () => {
        r"
        id number title url state createdAt updatedAt
        repository { nameWithOwner }
        author { login avatarUrl(size: 40) }
        labels(first: 100) { nodes { name color } }
        comments { totalCount }
        assignees(first: 100) { nodes { login avatarUrl(size: 40) } }
        milestone { title }
        viewerCanLabel viewerCanAssign
"
    };
}

/// Fields that make up the row of an issue just created. Projects and linked PRs are left out: a token without permission
/// to read them would get the creation itself refused.
pub const CREATED_ROW_FIELDS: &str = concat!("__typename", common_fields!());

/// Search prefix. Uses the legacy search (`type: ISSUE`), because in advanced search space-separated `repo:` qualifiers mean AND.
macro_rules! search_head {
    () => {
        r"
query ($q: String!, $first: Int!, $after: String) {
  rateLimit { cost limit remaining resetAt }
  search(query: $q, type: ISSUE, first: $first, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes {
      __typename
"
    };
}

/// Issue search. Kept separate from PRs because including PR-only fields would increase rate limit usage even for issue searches.
const ISSUE_QUERY: &str = concat!(
    search_head!(),
    "      ... on Issue {",
    common_fields!(),
    r"
        closedByPullRequestsReferences(first: 10, includeClosedPrs: true) {
          nodes { number title url state isDraft repository { nameWithOwner } }
        }
        projectItems(first: 100) { nodes { isArchived project { title url closed } } }
",
    "      }\n    }\n  }\n}\n"
);

/// PR search. Also fetches reviewers, changed line counts, branches, and CI status.
const PR_QUERY: &str = concat!(
    search_head!(),
    "      ... on PullRequest {",
    common_fields!(),
    r"
        isDraft reviewDecision
        additions deletions baseRefName headRefName
        reviewRequests(first: 100) {
          nodes {
            requestedReviewer {
              ... on User { login avatarUrl(size: 40) }
              ... on Team { name avatarUrl(size: 40) }
              ... on Bot { login avatarUrl(size: 40) }
              ... on Mannequin { login avatarUrl(size: 40) }
            }
          }
        }
        latestReviews(first: 100) { nodes { author { login avatarUrl(size: 40) } state } }
        closingIssuesReferences(first: 10) {
          nodes { number title url state repository { nameWithOwner } }
        }
        commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
",
    "      }\n    }\n  }\n}\n"
);

/// List kind.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ItemKind {
    Issues,
    Prs,
}

impl ItemKind {
    pub const ALL: [ItemKind; 2] = [ItemKind::Issues, ItemKind::Prs];

    fn graphql(self) -> &'static str {
        match self {
            ItemKind::Issues => ISSUE_QUERY,
            ItemKind::Prs => PR_QUERY,
        }
    }

    fn qualifier(self) -> &'static str {
        match self {
            ItemKind::Issues => "is:issue",
            ItemKind::Prs => "is:pr",
        }
    }
}

/// Returns the query with `is:issue` / `is:pr` added according to the kind.
pub fn with_kind(query: &str, kind: ItemKind) -> String {
    format!("{} {}", kind.qualifier(), query.trim())
}

/// Label. `color` is GitHub's 6-digit hex value (without `#`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Label {
    pub name: String,
    pub color: String,
}

/// A person (author or assignee).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    pub login: String,
    /// Avatar image URL (`avatars.githubusercontent.com`).
    pub avatar_url: Option<String>,
}

/// A PR reviewer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Reviewer {
    /// User login name, or team name.
    pub name: String,
    /// Avatar image URL (`avatars.githubusercontent.com`).
    pub avatar_url: Option<String>,
    /// Review result (`APPROVED` / `CHANGES_REQUESTED` / `COMMENTED` / `DISMISSED`).
    /// `None` when a review is requested but not yet given (or was re-requested).
    pub state: Option<String>,
}

/// A linked item (for an issue, the PRs that close it; for a PR, the issues it closes). What GitHub shows under "Development".
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LinkedItem {
    pub number: u32,
    pub title: String,
    pub url: String,
    /// `OPEN` / `CLOSED` / `MERGED` (`MERGED` is PR only).
    pub state: String,
    pub is_draft: bool,
    /// `owner/name`
    pub repository: String,
}

/// A GitHub Projects project the issue belongs to (name only).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub title: String,
    pub url: String,
}

/// One list row (issue or PR).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    pub number: u32,
    pub title: String,
    pub url: String,
    pub state: String,
    pub is_pull_request: bool,
    pub is_draft: bool,
    /// `owner/name`
    pub repository: String,
    /// `None` for deleted users.
    pub author: Option<Person>,
    pub labels: Vec<Label>,
    /// Number of comments in the conversation tab. Excludes PR review comments.
    pub comment_count: u32,
    /// PR review decision (`APPROVED` / `CHANGES_REQUESTED` / `REVIEW_REQUIRED`). `None` for issues.
    pub review_decision: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    /// `tag`s of the queries that found this row (set in the config file).
    pub tags: Vec<String>,
    /// Assignees.
    pub assignees: Vec<Person>,
    /// Milestone name.
    pub milestone: Option<String>,
    /// PR reviewers (those who reviewed and those with pending requests). Empty for issues.
    pub reviewers: Vec<Reviewer>,
    /// Lines added in the PR. `None` for issues.
    pub additions: Option<u32>,
    /// Lines deleted in the PR. `None` for issues.
    pub deletions: Option<u32>,
    /// PR base branch. `None` for issues.
    pub base_ref: Option<String>,
    /// PR head branch. `None` for issues.
    pub head_ref: Option<String>,
    /// Linked items. For an issue, the PRs that close it (including closed and merged); for a PR, the issues it closes.
    pub linked: Vec<LinkedItem>,
    /// Projects the issue belongs to (excluding closed projects and archived items). Empty for PRs.
    pub projects: Vec<Project>,
    /// CI status of the PR's latest commit (`SUCCESS` / `FAILURE` / `ERROR` / `PENDING` / `EXPECTED`).
    /// `None` for PRs without CI and for issues.
    pub checks: Option<String>,
    /// Whether you have permission to change the labels.
    pub can_label: bool,
    /// Whether you have permission to change the assignees.
    pub can_assign: bool,
}

/// Rate limit status.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RateLimit {
    pub cost: u32,
    /// Point limit per hour.
    pub limit: u32,
    pub remaining: u32,
    pub reset_at: String,
}

/// One page of a search.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchPage {
    /// Total count returned by GitHub (may exceed the number fetched).
    pub total_count: u32,
    /// Number of results on this page, including ones left out of `items` because they can't be shown.
    pub received: usize,
    pub items: Vec<Item>,
    pub rate_limit: Option<RateLimit>,
    /// Where the next page starts. `None` on the last page.
    pub next: Option<String>,
}

/// Everything a search found, up to `MAX_SEARCH_RESULTS`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SearchResult {
    /// Total count returned by GitHub.
    pub total_count: u32,
    /// Whether some results are missing from `items` because GitHub doesn't return them.
    pub truncated: bool,
    pub items: Vec<Item>,
}

/// Outcome of fetching all pages of a search.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchOutcome {
    /// An error on any page makes the whole search fail (a partial list would look as if items had disappeared).
    pub result: Result<SearchResult, AppError>,
    /// Points used by every page that was fetched, even if the search failed later.
    pub cost: u32,
    /// Rate limit status returned with the last page fetched.
    pub rate_limit: Option<RateLimit>,
}

// ---- GraphQL response ----

#[derive(Deserialize)]
struct Response {
    data: Option<Data>,
    #[serde(default)]
    errors: Vec<GraphQlError>,
}

#[derive(Deserialize)]
pub struct GraphQlError {
    /// e.g. `INSUFFICIENT_SCOPES`, `NOT_FOUND`.
    #[serde(rename = "type")]
    pub kind: Option<String>,
    pub message: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Data {
    rate_limit: Option<RateLimit>,
    search: Option<Search>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Search {
    issue_count: u32,
    page_info: Option<PageInfo>,
    nodes: Vec<Option<Node>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Node {
    #[serde(rename = "__typename")]
    typename: String,
    id: Option<String>,
    number: Option<u32>,
    title: Option<String>,
    url: Option<String>,
    state: Option<String>,
    #[serde(default)]
    is_draft: bool,
    created_at: Option<String>,
    updated_at: Option<String>,
    repository: Option<Repository>,
    author: Option<Author>,
    labels: Option<Connection<LabelNode>>,
    comments: Option<Count>,
    review_decision: Option<String>,
    assignees: Option<Connection<Author>>,
    milestone: Option<Milestone>,
    additions: Option<u32>,
    deletions: Option<u32>,
    base_ref_name: Option<String>,
    head_ref_name: Option<String>,
    review_requests: Option<Connection<ReviewRequest>>,
    latest_reviews: Option<Connection<Review>>,
    closed_by_pull_requests_references: Option<Connection<LinkedNode>>,
    closing_issues_references: Option<Connection<LinkedNode>>,
    project_items: Option<Connection<ProjectItemNode>>,
    commits: Option<Connection<CommitNode>>,
    #[serde(default)]
    viewer_can_label: bool,
    #[serde(default)]
    viewer_can_assign: bool,
}

#[derive(Deserialize)]
struct CommitNode {
    commit: Commit,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Commit {
    /// `null` for commits without CI.
    status_check_rollup: Option<StatusCheckRollup>,
}

#[derive(Deserialize)]
struct StatusCheckRollup {
    state: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectItemNode {
    #[serde(default)]
    is_archived: bool,
    /// `null` for projects you don't have permission to read.
    project: Option<ProjectNode>,
}

#[derive(Deserialize)]
struct ProjectNode {
    title: String,
    url: String,
    #[serde(default)]
    closed: bool,
}

#[derive(Deserialize)]
struct Milestone {
    title: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewRequest {
    requested_reviewer: Option<RequestedReviewer>,
}

/// Users and bots have `login`; teams have `name`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RequestedReviewer {
    login: Option<String>,
    name: Option<String>,
    avatar_url: Option<String>,
}

#[derive(Deserialize)]
struct Review {
    author: Option<Author>,
    state: String,
}

/// Extracts each node (skipping `null`).
fn nodes<T>(connection: Option<Connection<T>>) -> impl Iterator<Item = T> {
    connection
        .map(|c| c.nodes)
        .unwrap_or_default()
        .into_iter()
        .flatten()
}

/// Collects reviewers. Those who reviewed get their result; those with pending requests (including re-requests) get none.
/// Draft reviews (`PENDING`) are not counted since they haven't been submitted yet.
fn reviewers(
    latest: Option<Connection<Review>>,
    requests: Option<Connection<ReviewRequest>>,
) -> Vec<Reviewer> {
    let mut list: Vec<Reviewer> = nodes(latest)
        .filter(|r| r.state != "PENDING")
        .filter_map(|r| {
            let author = r.author?;
            Some(Reviewer {
                name: author.login,
                avatar_url: author.avatar_url,
                state: Some(r.state),
            })
        })
        .collect();
    for request in nodes(requests) {
        let Some(requested) = request.requested_reviewer else {
            continue;
        };
        let Some(name) = requested.login.or(requested.name) else {
            continue;
        };
        match list.iter_mut().find(|r| r.name == name) {
            Some(reviewer) => reviewer.state = None,
            None => list.push(Reviewer {
                name,
                avatar_url: requested.avatar_url,
                state: None,
            }),
        }
    }
    list
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Repository {
    name_with_owner: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Author {
    login: String,
    #[serde(default)]
    avatar_url: Option<String>,
}

impl From<Author> for Person {
    fn from(author: Author) -> Self {
        Person {
            login: author.login,
            avatar_url: author.avatar_url,
        }
    }
}

#[derive(Deserialize)]
struct Connection<T> {
    nodes: Vec<Option<T>>,
}

#[derive(Deserialize)]
struct LabelNode {
    name: String,
    color: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LinkedNode {
    number: u32,
    title: String,
    url: String,
    state: String,
    #[serde(default)]
    is_draft: bool,
    repository: Repository,
}

impl From<LinkedNode> for LinkedItem {
    fn from(node: LinkedNode) -> Self {
        LinkedItem {
            number: node.number,
            title: node.title,
            url: node.url,
            state: node.state,
            is_draft: node.is_draft,
            repository: node.repository.name_with_owner,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Count {
    total_count: u32,
}

impl Node {
    /// Nodes other than issues / PRs, or nodes missing required fields, become `None`.
    fn into_item(self) -> Option<Item> {
        let is_pull_request = match self.typename.as_str() {
            "Issue" => false,
            "PullRequest" => true,
            _ => return None,
        };
        Some(Item {
            id: self.id?,
            number: self.number?,
            title: self.title?,
            url: self.url?,
            state: self.state?,
            is_pull_request,
            is_draft: self.is_draft,
            repository: self.repository?.name_with_owner,
            author: self.author.map(Person::from),
            labels: self
                .labels
                .map(|c| {
                    c.nodes
                        .into_iter()
                        .flatten()
                        .map(|l| Label {
                            name: l.name,
                            color: l.color,
                        })
                        .collect()
                })
                .unwrap_or_default(),
            comment_count: self.comments.map_or(0, |c| c.total_count),
            review_decision: self.review_decision,
            created_at: self.created_at?,
            updated_at: self.updated_at?,
            tags: Vec::new(),
            assignees: nodes(self.assignees).map(Person::from).collect(),
            milestone: self.milestone.map(|m| m.title),
            reviewers: reviewers(self.latest_reviews, self.review_requests),
            additions: self.additions,
            deletions: self.deletions,
            base_ref: self.base_ref_name,
            head_ref: self.head_ref_name,
            linked: nodes(self.closed_by_pull_requests_references)
                .chain(nodes(self.closing_issues_references))
                .map(LinkedItem::from)
                .collect(),
            projects: nodes(self.project_items)
                .filter(|i| !i.is_archived)
                .filter_map(|i| i.project)
                .filter(|p| !p.closed)
                .map(|p| Project {
                    title: p.title,
                    url: p.url,
                })
                .collect(),
            checks: nodes(self.commits)
                .next()
                .and_then(|c| c.commit.status_check_rollup)
                .map(|r| r.state),
            can_label: self.viewer_can_label,
            can_assign: self.viewer_can_assign,
        })
    }
}

/// Reads a row requested with `CREATED_ROW_FIELDS`. `None` if it doesn't have what a row needs.
pub fn parse_row(node: serde_json::Value) -> Option<Item> {
    serde_json::from_value::<Node>(node).ok()?.into_item()
}

/// Shapes the GraphQL response body.
fn parse_response(body: &str) -> Result<SearchPage, AppError> {
    let response: Response = serde_json::from_str(body)
        .map_err(|e| AppError::Unexpected(format!("Cannot read the response: {e}")))?;

    // If a list was returned, use it and ignore errors on some fields (e.g. team review requests unreadable due to missing permissions).
    // If there is no list, the search query is likely malformed, so surface GitHub's error message.
    let first_error = || match response.errors.first() {
        Some(error) => AppError::Query(error.message.clone()),
        None => AppError::Unexpected("The response has no search results".into()),
    };
    let Some(data) = response.data else {
        return Err(first_error());
    };
    let Some(search) = data.search else {
        return Err(first_error());
    };

    Ok(SearchPage {
        total_count: search.issue_count,
        received: search.nodes.len(),
        next: search
            .page_info
            .filter(|p| p.has_next_page)
            .and_then(|p| p.end_cursor),
        items: search
            .nodes
            .into_iter()
            .flatten()
            .filter_map(Node::into_item)
            .collect(),
        rate_limit: data.rate_limit,
    })
}

/// Fetches a search page by page until there are no more results or GitHub's limit is reached.
/// `fetch` gets one page, given where it starts (`None` for the first).
pub async fn fetch_all<F, Fut>(fetch: F) -> SearchOutcome
where
    F: Fn(Option<String>) -> Fut,
    Fut: Future<Output = Result<SearchPage, AppError>>,
{
    let mut cost: u32 = 0;
    let mut rate_limit = None;
    let mut received = 0;
    let mut items: Vec<Item> = Vec::new();
    // An item updated while fetching moves to the top, pushing another one onto the next page again.
    let mut seen = std::collections::HashSet::new();
    let mut after = None;
    loop {
        let page = match fetch(after).await {
            Ok(page) => page,
            Err(e) => {
                return SearchOutcome {
                    result: Err(e),
                    cost,
                    rate_limit,
                };
            }
        };
        if let Some(limit) = page.rate_limit {
            cost = cost.saturating_add(limit.cost);
            rate_limit = Some(limit);
        }
        received += page.received;
        items.extend(
            page.items
                .into_iter()
                .filter(|item| seen.insert(item.id.clone())),
        );
        after = page.next;
        if after.is_none() || received >= MAX_SEARCH_RESULTS {
            return SearchOutcome {
                result: Ok(SearchResult {
                    total_count: page.total_count,
                    truncated: page.total_count as usize > received,
                    items,
                }),
                cost,
                rate_limit,
            };
        }
    }
}

/// A response from GitHub.
pub struct Reply {
    pub body: String,
    /// Scopes of the token. `None` for tokens that have no scopes (fine-grained tokens, for example).
    pub scopes: Option<String>,
}

/// Why a request got no usable response. Tells whether GitHub may have carried it out.
#[derive(Debug)]
pub enum SendError {
    /// GitHub was not reached, so nothing was sent.
    NotSent(String),
    /// The connection was lost, or the time ran out, before the whole response arrived.
    Interrupted(String),
    /// 401.
    Unauthorized,
    /// Any other HTTP error.
    Status(reqwest::StatusCode, String),
}

impl From<SendError> for AppError {
    fn from(error: SendError) -> Self {
        match error {
            SendError::NotSent(message) | SendError::Interrupted(message) => {
                AppError::Network(message)
            }
            SendError::Unauthorized => AppError::NotLoggedIn("Token is invalid".into()),
            SendError::Status(status, text) => {
                AppError::Unexpected(format!("GitHub returned {status}: {text}"))
            }
        }
    }
}

/// Sends a GraphQL query and returns the response body. 401 becomes `NotLoggedIn` (the caller refetches the token).
async fn post(
    client: &reqwest::Client,
    token: &str,
    body: &serde_json::Value,
) -> Result<String, AppError> {
    send(client, token, body).await.map(|reply| reply.body)
}

/// Like `post`, but also returns the token's scopes.
pub async fn send(
    client: &reqwest::Client,
    token: &str,
    body: &serde_json::Value,
) -> Result<Reply, AppError> {
    Ok(try_send(client, token, body).await?)
}

/// Like `send`, but keeps apart the ways it can fail.
pub async fn try_send(
    client: &reqwest::Client,
    token: &str,
    body: &serde_json::Value,
) -> Result<Reply, SendError> {
    try_send_to(client, GRAPHQL_URL, token, body).await
}

/// Sends JSON to one of GitHub's API URLs.
async fn try_send_to(
    client: &reqwest::Client,
    url: &str,
    token: &str,
    body: &serde_json::Value,
) -> Result<Reply, SendError> {
    let response = client
        .post(url)
        .bearer_auth(token)
        .json(body)
        .send()
        .await
        .map_err(|e| {
            if e.is_connect() {
                SendError::NotSent(e.to_string())
            } else {
                SendError::Interrupted(e.to_string())
            }
        })?;

    let status = response.status();
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Err(SendError::Unauthorized);
    }
    let scopes = response
        .headers()
        .get("x-oauth-scopes")
        .and_then(|value| value.to_str().ok())
        .map(String::from);
    let text = response
        .text()
        .await
        .map_err(|e| SendError::Interrupted(e.to_string()))?;
    if !status.is_success() {
        return Err(SendError::Status(status, text));
    }
    Ok(Reply { body: text, scopes })
}

/// Fetches one page of a search. `kind` changes which fields are fetched (since some are PR only).
pub async fn search_page(
    client: &reqwest::Client,
    token: &str,
    query: &str,
    kind: ItemKind,
    after: Option<&str>,
) -> Result<SearchPage, AppError> {
    let body = serde_json::json!({
        "query": kind.graphql(),
        "variables": { "q": query, "first": PAGE_SIZE, "after": after },
    });
    parse_response(&post(client, token, &body).await?)
}

// ---- Tabs and repository lists ----

/// Fetches your own account and the orgs you belong to (up to 100 orgs).
const VIEWER_QUERY: &str = r"
query {
  viewer {
    login
    organizations(first: 100) { nodes { login } }
  }
}
";

/// Fetches the owner's repositories. For your own account, limited to `OWNER` to exclude others' repositories you collaborate on.
const REPOS_QUERY: &str = r"
query ($login: String!, $after: String) {
  repositoryOwner(login: $login) {
    repositories(first: 100, after: $after, ownerAffiliations: [OWNER], orderBy: { field: NAME, direction: ASC }) {
      pageInfo { hasNextPage endCursor }
      nodes { id name isPrivate isArchived viewerCanCreateIssues viewerPermission }
    }
  }
}
";

/// Maximum number of pages when listing repositories (100 per page).
const MAX_REPO_PAGES: usize = 10;

/// Your own account and the orgs you belong to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Viewer {
    pub login: String,
    pub organizations: Vec<String>,
}

/// An owner's repository (shown where repositories to fetch, or the one to create an issue in, are chosen).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RepoInfo {
    /// GraphQL node ID.
    pub id: String,
    pub name: String,
    pub is_private: bool,
    pub is_archived: bool,
    /// Whether you can create issues in it.
    pub can_create_issues: bool,
    /// Whether you have the Triage role or higher, which setting labels and assignees needs.
    pub can_triage: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RepoNode {
    id: String,
    name: String,
    is_private: bool,
    is_archived: bool,
    /// `true` even for archived repositories.
    viewer_can_create_issues: bool,
    viewer_permission: Option<String>,
}

impl From<RepoNode> for RepoInfo {
    fn from(node: RepoNode) -> Self {
        RepoInfo {
            can_create_issues: node.viewer_can_create_issues && !node.is_archived,
            can_triage: matches!(
                node.viewer_permission.as_deref(),
                Some("ADMIN" | "MAINTAIN" | "WRITE" | "MODERATE" | "TRIAGE")
            ),
            id: node.id,
            name: node.name,
            is_private: node.is_private,
            is_archived: node.is_archived,
        }
    }
}

#[derive(Deserialize)]
struct GenericResponse<T> {
    data: Option<T>,
    #[serde(default)]
    errors: Vec<GraphQlError>,
}

impl<T> GenericResponse<T> {
    fn parse(body: &str) -> Result<Self, AppError>
    where
        T: serde::de::DeserializeOwned,
    {
        serde_json::from_str(body)
            .map_err(|e| AppError::Unexpected(format!("Cannot read the response: {e}")))
    }

    /// Extracts the contents of `data`. If missing, returns GitHub's error message.
    fn into_data<U>(self, pick: impl FnOnce(T) -> Option<U>) -> Result<U, AppError> {
        let error = match self.errors.into_iter().next() {
            Some(error) => AppError::Query(error.message),
            None => AppError::Unexpected("The response has no result".into()),
        };
        self.data.and_then(pick).ok_or(error)
    }
}

#[derive(Deserialize)]
struct ViewerData {
    viewer: ViewerNode,
}

#[derive(Deserialize)]
struct ViewerNode {
    login: String,
    organizations: Connection<LoginNode>,
}

#[derive(Deserialize)]
struct LoginNode {
    login: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OwnerData {
    repository_owner: Option<OwnerNode>,
}

#[derive(Deserialize)]
struct OwnerNode {
    repositories: RepoConnection,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RepoConnection {
    page_info: PageInfo,
    nodes: Vec<Option<RepoNode>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageInfo {
    pub has_next_page: bool,
    pub end_cursor: Option<String>,
}

fn parse_viewer(body: &str) -> Result<Viewer, AppError> {
    GenericResponse::<ViewerData>::parse(body)?.into_data(|data| {
        Some(Viewer {
            login: data.viewer.login,
            organizations: nodes(Some(data.viewer.organizations))
                .map(|o| o.login)
                .collect(),
        })
    })
}

fn parse_repos(body: &str, owner: &str) -> Result<RepoConnection, AppError> {
    let response = GenericResponse::<OwnerData>::parse(body)?;
    if response
        .data
        .as_ref()
        .is_some_and(|d| d.repository_owner.is_none())
        && response.errors.is_empty()
    {
        return Err(AppError::Query(format!("{owner} not found")));
    }
    response.into_data(|data| data.repository_owner.map(|o| o.repositories))
}

/// Fetches your own account and the orgs you belong to.
pub async fn viewer(client: &reqwest::Client, token: &str) -> Result<Viewer, AppError> {
    let body = serde_json::json!({ "query": VIEWER_QUERY });
    parse_viewer(&post(client, token, &body).await?)
}

/// Fetches all of the owner's repositories in name order (up to `MAX_REPO_PAGES` pages).
pub async fn repositories(
    client: &reqwest::Client,
    token: &str,
    owner: &str,
) -> Result<Vec<RepoInfo>, AppError> {
    let mut repos = Vec::new();
    let mut after: Option<String> = None;
    for _ in 0..MAX_REPO_PAGES {
        let body = serde_json::json!({
            "query": REPOS_QUERY,
            "variables": { "login": owner, "after": after },
        });
        let page = parse_repos(&post(client, token, &body).await?, owner)?;
        repos.extend(page.nodes.into_iter().flatten().map(RepoInfo::from));
        match (page.page_info.has_next_page, page.page_info.end_cursor) {
            (true, Some(cursor)) => after = Some(cursor),
            _ => break,
        }
    }
    Ok(repos)
}

// ---- Single item detail (detail panel) ----

/// Number of conversation entries shown in the detail panel (newest first): comments, plus reviews for PRs.
const DETAIL_COMMENTS: u32 = 30;
/// Number of inline review threads fetched for a PR (newest first).
const DETAIL_THREADS: u32 = 50;
/// Number of comments fetched per review thread (oldest first, so the comment that started it is always included).
const DETAIL_THREAD_COMMENTS: u32 = 30;

/// Body and conversation of an issue / PR. Every body is the HTML GitHub renders from Markdown; that of the issue / PR itself
/// is also fetched as Markdown, for editing.
/// For PRs, reviews (approve / request changes / comment) and the inline review threads are fetched too:
/// `comments` alone returns only comments posted directly in the conversation tab.
const DETAIL_QUERY: &str = r"
query ($id: ID!, $comments: Int!, $threads: Int!, $threadComments: Int!) {
  node(id: $id) {
    ... on Issue {
      body bodyHTML updatedAt
      comments(last: $comments) {
        totalCount
        nodes { author { login avatarUrl(size: 40) } bodyHTML createdAt url }
      }
    }
    ... on PullRequest {
      body bodyHTML updatedAt
      commentTotal: comments { totalCount }
      timelineItems(last: $comments, itemTypes: [ISSUE_COMMENT, PULL_REQUEST_REVIEW]) {
        filteredCount
        nodes {
          __typename
          ... on IssueComment { author { login avatarUrl(size: 40) } bodyHTML createdAt url }
          ... on PullRequestReview {
            id author { login avatarUrl(size: 40) } bodyHTML state submittedAt createdAt url
          }
        }
      }
      reviewThreads(last: $threads) {
        nodes {
          path line isResolved isOutdated
          comments(first: $threadComments) {
            nodes {
              author { login avatarUrl(size: 40) } bodyHTML createdAt url
              pullRequestReview { id }
            }
          }
        }
      }
    }
  }
}
";

/// A conversation entry: a comment, or a PR review.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Comment {
    /// `None` for deleted users.
    pub author: Option<Person>,
    /// HTML rendered by GitHub from Markdown. May be empty for reviews (e.g. an approval without a message).
    pub body_html: String,
    /// When it was posted (submitted, for reviews).
    pub created_at: String,
    pub url: String,
    /// Review result (`APPROVED` / `CHANGES_REQUESTED` / `COMMENTED` / `DISMISSED`). `None` for plain comments.
    pub review_state: Option<String>,
    /// Inline review threads started in this review (oldest first), replies included. Empty for plain comments.
    pub threads: Vec<ReviewThread>,
}

/// An inline review thread on a line of the diff.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReviewThread {
    /// File path the thread is on.
    pub path: String,
    /// Line in the current diff. `None` when the line no longer exists (outdated) or the thread is on the whole file.
    pub line: Option<u32>,
    pub is_resolved: bool,
    /// The code the thread was on has since changed.
    pub is_outdated: bool,
    /// Comments (oldest first). The first one started the thread; the rest are replies.
    pub comments: Vec<ReviewComment>,
}

/// One comment in an inline review thread.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReviewComment {
    /// `None` for deleted users.
    pub author: Option<Person>,
    /// HTML rendered by GitHub from Markdown.
    pub body_html: String,
    pub created_at: String,
    pub url: String,
}

/// Issue / PR detail (shown in the detail panel).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ItemDetail {
    /// Body: HTML rendered by GitHub from Markdown (empty string if the body is empty).
    pub body_html: String,
    /// Body as Markdown.
    pub body: String,
    /// When the issue / PR was last updated, as of this body.
    pub updated_at: String,
    /// Conversation entries (oldest first): up to `DETAIL_COMMENTS` of the newest. Includes reviews for PRs.
    pub comments: Vec<Comment>,
    /// Total number of comments posted in the conversation tab (reviews not included).
    pub comment_count: u32,
    /// Total number of submitted reviews. Always 0 for issues.
    pub review_count: u32,
    /// Number of earlier entries (comments and reviews) not included in `comments`.
    pub omitted_count: u32,
}

#[derive(Deserialize)]
struct DetailData {
    node: Option<DetailNode>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DetailNode {
    body: Option<String>,
    #[serde(rename = "bodyHTML")]
    body_html: Option<String>,
    updated_at: Option<String>,
    /// Issues only.
    comments: Option<CommentConnection>,
    /// PRs only.
    comment_total: Option<Count>,
    /// PRs only.
    timeline_items: Option<TimelineConnection>,
    /// PRs only.
    review_threads: Option<Connection<ThreadNode>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CommentConnection {
    total_count: u32,
    nodes: Vec<Option<CommentNode>>,
}

/// Fields of an `IssueComment` to read as `CommentNode`.
pub const COMMENT_FIELDS: &str = "author { login avatarUrl(size: 40) } bodyHTML createdAt url";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommentNode {
    author: Option<Author>,
    #[serde(rename = "bodyHTML")]
    body_html: String,
    created_at: String,
    url: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TimelineConnection {
    /// Count after the `itemTypes` filter (`totalCount` counts every timeline event).
    filtered_count: u32,
    nodes: Vec<Option<TimelineNode>>,
}

#[derive(Deserialize)]
#[serde(tag = "__typename")]
enum TimelineNode {
    IssueComment(CommentNode),
    PullRequestReview(ReviewNode),
    #[serde(other)]
    Other,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewNode {
    id: String,
    author: Option<Author>,
    #[serde(rename = "bodyHTML")]
    body_html: String,
    state: String,
    submitted_at: Option<String>,
    created_at: String,
    url: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ThreadNode {
    path: String,
    line: Option<u32>,
    is_resolved: bool,
    is_outdated: bool,
    comments: Option<Connection<ThreadCommentNode>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ThreadCommentNode {
    author: Option<Author>,
    #[serde(rename = "bodyHTML")]
    body_html: String,
    created_at: String,
    url: String,
    pull_request_review: Option<ReviewRef>,
}

#[derive(Deserialize)]
struct ReviewRef {
    id: String,
}

impl From<CommentNode> for Comment {
    fn from(c: CommentNode) -> Self {
        Comment {
            author: c.author.map(Person::from),
            body_html: c.body_html,
            created_at: c.created_at,
            url: c.url,
            review_state: None,
            threads: Vec::new(),
        }
    }
}

/// Number of fetched nodes, as a count comparable with GitHub's totals.
fn fetched(len: usize) -> u32 {
    u32::try_from(len).unwrap_or(u32::MAX)
}

/// Body of an issue / PR, and when that was last updated.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ItemBody {
    /// Markdown.
    pub body: String,
    /// HTML rendered by GitHub from Markdown.
    #[serde(rename(deserialize = "bodyHTML"))]
    pub body_html: String,
    pub updated_at: String,
}

fn issue_detail(body: ItemBody, comments: Option<CommentConnection>) -> ItemDetail {
    let (comment_count, nodes) = comments.map_or((0, Vec::new()), |c| (c.total_count, c.nodes));
    ItemDetail {
        body_html: body.body_html,
        body: body.body,
        updated_at: body.updated_at,
        omitted_count: comment_count.saturating_sub(fetched(nodes.len())),
        comments: nodes.into_iter().flatten().map(Comment::from).collect(),
        comment_count,
        review_count: 0,
    }
}

/// Puts each review thread under the review that started it, the way GitHub's conversation tab does.
/// Replying to a thread creates a review of its own, which the timeline leaves out, so threads are matched
/// to the first of their comments whose review is among the fetched reviews.
fn pr_detail(
    body: ItemBody,
    comment_total: Option<Count>,
    timeline: TimelineConnection,
    review_threads: Option<Connection<ThreadNode>>,
) -> ItemDetail {
    let review_ids: std::collections::HashSet<String> = timeline
        .nodes
        .iter()
        .flatten()
        .filter_map(|node| match node {
            TimelineNode::PullRequestReview(review) => Some(review.id.clone()),
            _ => None,
        })
        .collect();

    let mut threads: std::collections::HashMap<String, Vec<ReviewThread>> =
        std::collections::HashMap::new();
    for thread in nodes(review_threads) {
        let comments: Vec<ThreadCommentNode> = nodes(thread.comments).collect();
        let Some(review_id) = comments
            .iter()
            .filter_map(|c| c.pull_request_review.as_ref())
            .find(|r| review_ids.contains(&r.id))
            .map(|r| r.id.clone())
        else {
            // Started in a review older than the fetched ones: it belongs to the omitted entries.
            continue;
        };
        threads.entry(review_id).or_default().push(ReviewThread {
            path: thread.path,
            line: thread.line,
            is_resolved: thread.is_resolved,
            is_outdated: thread.is_outdated,
            comments: comments
                .into_iter()
                .map(|c| ReviewComment {
                    author: c.author.map(Person::from),
                    body_html: c.body_html,
                    created_at: c.created_at,
                    url: c.url,
                })
                .collect(),
        });
    }

    let omitted_count = timeline
        .filtered_count
        .saturating_sub(fetched(timeline.nodes.len()));
    let comments = timeline
        .nodes
        .into_iter()
        .flatten()
        .filter_map(|node| match node {
            TimelineNode::IssueComment(comment) => Some(Comment::from(comment)),
            TimelineNode::PullRequestReview(review) => {
                // A draft review (the viewer's own) hasn't been submitted yet.
                if review.state == "PENDING" {
                    return None;
                }
                let threads = threads.remove(&review.id).unwrap_or_default();
                // Nothing to show (e.g. its inline comments were all deleted).
                if review.state == "COMMENTED"
                    && threads.is_empty()
                    && review.body_html.trim().is_empty()
                {
                    return None;
                }
                Some(Comment {
                    author: review.author.map(Person::from),
                    body_html: review.body_html,
                    created_at: review.submitted_at.unwrap_or(review.created_at),
                    url: review.url,
                    review_state: Some(review.state),
                    threads,
                })
            }
            TimelineNode::Other => None,
        })
        .collect();

    let comment_count = comment_total.map_or(0, |c| c.total_count);
    ItemDetail {
        body_html: body.body_html,
        body: body.body,
        updated_at: body.updated_at,
        comments,
        comment_count,
        review_count: timeline.filtered_count.saturating_sub(comment_count),
        omitted_count,
    }
}

fn parse_detail(body: &str) -> Result<ItemDetail, AppError> {
    let response = GenericResponse::<DetailData>::parse(body)?;
    if response.data.as_ref().is_some_and(|d| d.node.is_none()) && response.errors.is_empty() {
        return Err(AppError::Query("Issue / PR not found".into()));
    }
    response.into_data(|data| {
        // Nodes other than issues / PRs have none of the fields (no `bodyHTML`).
        let node = data.node?;
        let body = ItemBody {
            body: node.body?,
            body_html: node.body_html?,
            updated_at: node.updated_at?,
        };
        Some(match node.timeline_items {
            Some(timeline) => pr_detail(body, node.comment_total, timeline, node.review_threads),
            None => issue_detail(body, node.comments),
        })
    })
}

/// Fetches one issue / PR by ID (GraphQL node ID).
pub async fn item_detail(
    client: &reqwest::Client,
    token: &str,
    id: &str,
) -> Result<ItemDetail, AppError> {
    let body = serde_json::json!({
        "query": DETAIL_QUERY,
        "variables": {
            "id": id,
            "comments": DETAIL_COMMENTS,
            "threads": DETAIL_THREADS,
            "threadComments": DETAIL_THREAD_COMMENTS,
        },
    });
    parse_detail(&post(client, token, &body).await?)
}

// ---- Preview of Markdown being written ----

/// Request that renders Markdown the way issue bodies and comments are. `repository` (`owner/name`) is where references
/// like `#123` point to; without it they stay plain text.
fn markdown_request(text: &str, repository: Option<&str>) -> serde_json::Value {
    let mut request = serde_json::json!({ "text": text, "mode": "gfm" });
    if let Some(repository) = repository {
        request["context"] = repository.into();
    }
    request
}

/// Renders Markdown to HTML with GitHub's REST API, which returns the HTML itself rather than JSON.
pub async fn render_markdown(
    client: &reqwest::Client,
    token: &str,
    text: &str,
    repository: Option<&str>,
) -> Result<String, AppError> {
    let request = markdown_request(text, repository);
    Ok(try_send_to(client, MARKDOWN_URL, token, &request)
        .await?
        .body)
}

// ---- What can be done with a PR (detail panel) ----

/// Way to merge a PR.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum MergeMethod {
    Merge,
    Squash,
    Rebase,
}

/// Whether GitHub lets an open PR be merged without bypassing any rules.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Mergeability {
    /// Can be merged, though checks that aren't required may have failed or be running.
    Ready,
    /// GitHub is still working it out, or returned something unknown.
    Unknown,
    /// Its base branch uses a merge queue, which the app doesn't support.
    Queue,
    Draft,
    Conflicting,
    /// The base branch has commits that the PR must include first.
    Behind,
    /// The repository's rules aren't met (reviews, required checks, and so on).
    Blocked,
}

/// Current state of a PR and what you can do with it. Fetched apart from `ItemDetail`, because `updatedAt` doesn't change
/// when checks finish.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PrStatus {
    /// `OPEN` / `CLOSED` / `MERGED`.
    pub state: String,
    pub is_draft: bool,
    pub updated_at: String,
    /// Latest commit. Passed back when merging, so commits pushed since then are never merged unseen.
    pub head_oid: String,
    /// Same values as `Item::review_decision`.
    pub review_decision: Option<String>,
    /// Same values as `Item::checks`.
    pub checks: Option<String>,
    /// Meaningful only while the PR is open.
    pub mergeability: Mergeability,
    /// Methods the repository allows.
    pub merge_methods: Vec<MergeMethod>,
    /// The method GitHub offers first.
    pub default_merge_method: MergeMethod,
    pub can_comment: bool,
    /// Whether you have permission to merge PRs in the repository.
    pub can_merge: bool,
    pub can_close: bool,
    pub can_reopen: bool,
    pub can_edit_body: bool,
}

/// Fields of a `PullRequest` that `PrStatusNode` reads.
const PR_STATUS_FIELDS: &str = r"
state isDraft locked updatedAt headRefOid reviewDecision
mergeable mergeStateStatus isMergeQueueEnabled isInMergeQueue
viewerCanClose viewerCanReopen viewerCanUpdate
statusCheckRollup { state }
repository {
  isArchived viewerPermission
  mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed viewerDefaultMergeMethod
}
";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrStatusNode {
    state: String,
    is_draft: bool,
    locked: bool,
    updated_at: String,
    head_ref_oid: String,
    review_decision: Option<String>,
    mergeable: String,
    merge_state_status: String,
    is_merge_queue_enabled: bool,
    is_in_merge_queue: bool,
    viewer_can_close: bool,
    viewer_can_reopen: bool,
    viewer_can_update: bool,
    status_check_rollup: Option<StatusCheckRollup>,
    repository: MergeSettings,
}

/// What you may do in the repository of an issue or a PR.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RepoAccess {
    is_archived: bool,
    viewer_permission: Option<String>,
}

impl RepoAccess {
    fn can_write(&self) -> bool {
        !self.is_archived
            && matches!(
                self.viewer_permission.as_deref(),
                Some("ADMIN" | "MAINTAIN" | "WRITE")
            )
    }

    /// `locked` is whether the conversation is.
    fn can_comment(&self, locked: bool) -> bool {
        !self.is_archived && (!locked || self.can_write())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MergeSettings {
    #[serde(flatten)]
    access: RepoAccess,
    merge_commit_allowed: bool,
    squash_merge_allowed: bool,
    rebase_merge_allowed: bool,
    viewer_default_merge_method: MergeMethod,
}

impl PrStatusNode {
    fn mergeability(&self) -> Mergeability {
        if self.is_merge_queue_enabled || self.is_in_merge_queue {
            return Mergeability::Queue;
        }
        if self.is_draft {
            return Mergeability::Draft;
        }
        match (self.mergeable.as_str(), self.merge_state_status.as_str()) {
            ("CONFLICTING", _) | (_, "DIRTY") => Mergeability::Conflicting,
            ("MERGEABLE", "CLEAN" | "HAS_HOOKS" | "UNSTABLE") => Mergeability::Ready,
            ("MERGEABLE", "BEHIND") => Mergeability::Behind,
            ("MERGEABLE", "BLOCKED") => Mergeability::Blocked,
            ("MERGEABLE", "DRAFT") => Mergeability::Draft,
            _ => Mergeability::Unknown,
        }
    }
}

impl From<PrStatusNode> for PrStatus {
    fn from(node: PrStatusNode) -> Self {
        let mergeability = node.mergeability();
        let repository = node.repository;
        let writable = !repository.access.is_archived;
        let is_open = node.state == "OPEN";
        PrStatus {
            can_comment: repository.access.can_comment(node.locked),
            can_merge: repository.access.can_write() && is_open,
            // GitHub also returns `true` for PRs that are already closed or merged.
            can_close: writable && is_open && node.viewer_can_close,
            can_reopen: writable && node.state == "CLOSED" && node.viewer_can_reopen,
            can_edit_body: writable && node.viewer_can_update,
            state: node.state,
            is_draft: node.is_draft,
            updated_at: node.updated_at,
            head_oid: node.head_ref_oid,
            review_decision: node.review_decision,
            checks: node.status_check_rollup.map(|rollup| rollup.state),
            mergeability,
            merge_methods: [
                (repository.merge_commit_allowed, MergeMethod::Merge),
                (repository.squash_merge_allowed, MergeMethod::Squash),
                (repository.rebase_merge_allowed, MergeMethod::Rebase),
            ]
            .into_iter()
            .filter_map(|(allowed, method)| allowed.then_some(method))
            .collect(),
            default_merge_method: repository.viewer_default_merge_method,
        }
    }
}

/// Current state of an issue or a PR and what you can do with it, read by ID.
pub trait ItemStatus: Sized {
    const KIND: ItemKind;
    /// What to call it in a message.
    const NOUN: &'static str;
    /// GraphQL type.
    const TYPE: &'static str;
    /// Fields of the GraphQL type that `Node` reads.
    const FIELDS: &'static str;
    type Node: serde::de::DeserializeOwned + Into<Self>;

    /// `OPEN` / `CLOSED` / `MERGED` (`MERGED` is PR only).
    fn state(&self) -> &str;
}

impl ItemStatus for PrStatus {
    const KIND: ItemKind = ItemKind::Prs;
    const NOUN: &'static str = "PR";
    const TYPE: &'static str = "PullRequest";
    const FIELDS: &'static str = PR_STATUS_FIELDS;
    type Node = PrStatusNode;

    fn state(&self) -> &str {
        &self.state
    }
}

/// Request that reads the status of an issue or a PR by ID (GraphQL node ID).
pub fn status_request<S: ItemStatus>(id: &str) -> serde_json::Value {
    let (item_type, fields) = (S::TYPE, S::FIELDS);
    serde_json::json!({
        "query": format!("query ($id: ID!) {{ node(id: $id) {{ ... on {item_type} {{ {fields} }} }} }}"),
        "variables": { "id": id },
    })
}

pub fn parse_status<S: ItemStatus>(body: &str) -> Result<S, AppError> {
    #[derive(Deserialize)]
    struct Data<N> {
        node: Option<N>,
    }
    GenericResponse::<Data<S::Node>>::parse(body)?.into_data(|data| data.node.map(Into::into))
}

/// Fetches the status of one issue or PR.
pub async fn status<S: ItemStatus>(
    client: &reqwest::Client,
    token: &str,
    id: &str,
) -> Result<S, AppError> {
    parse_status(&post(client, token, &status_request::<S>(id)).await?)
}

// ---- What can be done with an issue (detail panel) ----

/// Current state of an issue and what you can do with it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct IssueStatus {
    /// `OPEN` / `CLOSED`.
    pub state: String,
    /// Why it was closed (`COMPLETED` / `NOT_PLANNED` / `DUPLICATE`), or `REOPENED`. `None` if it was never closed.
    pub state_reason: Option<String>,
    pub updated_at: String,
    pub can_comment: bool,
    pub can_close: bool,
    pub can_reopen: bool,
    pub can_edit_body: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueStatusNode {
    state: String,
    state_reason: Option<String>,
    locked: bool,
    updated_at: String,
    viewer_can_close: bool,
    viewer_can_reopen: bool,
    viewer_can_update: bool,
    repository: RepoAccess,
}

impl From<IssueStatusNode> for IssueStatus {
    fn from(node: IssueStatusNode) -> Self {
        let writable = !node.repository.is_archived;
        IssueStatus {
            can_comment: node.repository.can_comment(node.locked),
            // GitHub returns `true` whether the issue is open or closed.
            can_close: writable && node.state == "OPEN" && node.viewer_can_close,
            can_reopen: writable && node.state == "CLOSED" && node.viewer_can_reopen,
            can_edit_body: writable && node.viewer_can_update,
            state: node.state,
            state_reason: node.state_reason,
            updated_at: node.updated_at,
        }
    }
}

impl ItemStatus for IssueStatus {
    const KIND: ItemKind = ItemKind::Issues;
    const NOUN: &'static str = "issue";
    const TYPE: &'static str = "Issue";
    const FIELDS: &'static str = r"
state stateReason locked updatedAt viewerCanClose viewerCanReopen viewerCanUpdate
repository { isArchived viewerPermission }
";
    type Node = IssueStatusNode;

    fn state(&self) -> &str {
        &self.state
    }
}

// ---- Issues that another one can be a duplicate of ----

/// Number of issues offered at a time.
const CANDIDATES: usize = 20;

/// Issues found by title and, if a number was typed, the one with that number.
const CANDIDATES_QUERY: &str = r"
query ($q: String!, $first: Int!, $owner: String!, $name: String!, $number: Int!, $byNumber: Boolean!) {
  search(query: $q, type: ISSUE, first: $first) { nodes { ... on Issue { id number title state } } }
  repository(owner: $owner, name: $name) @include(if: $byNumber) {
    issue(number: $number) { id number title state }
  }
}
";

/// An issue that another one can be closed as a duplicate of.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct IssueCandidate {
    /// GraphQL node ID.
    pub id: String,
    pub number: u32,
    pub title: String,
    /// `OPEN` / `CLOSED`.
    pub state: String,
}

/// The issue number that was typed (`12` or `#12`).
fn typed_number(text: &str) -> Option<u32> {
    let text = text.trim();
    let digits = text.strip_prefix('#').unwrap_or(text);
    if !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    // GraphQL's `Int` is signed.
    digits
        .parse()
        .ok()
        .filter(|n| (1..=i32::MAX as u32).contains(n))
}

/// Search for issues of the repository whose titles have all the typed words, or its latest updated ones if there are none.
/// Each word is quoted, so that `repo:` and the like are looked for in the titles rather than changing the search.
fn candidates_query(repository: &str, text: &str) -> String {
    let words: Vec<String> = text
        // These would end the quotes.
        .replace(['"', '\\'], " ")
        .split_whitespace()
        .map(|word| format!("\"{word}\""))
        .collect();
    let scope = format!("repo:{repository} is:issue");
    if words.is_empty() {
        format!("{scope} sort:updated-desc")
    } else {
        format!("{scope} in:title {}", words.join(" "))
    }
}

fn candidates_request(repository: &str, text: &str) -> serde_json::Value {
    let (owner, name) = repository.split_once('/').unwrap_or((repository, ""));
    let number = typed_number(text);
    serde_json::json!({
        "query": CANDIDATES_QUERY,
        "variables": {
            "q": candidates_query(repository, text),
            // One more, as the issue being closed is left out.
            "first": CANDIDATES + 1,
            "owner": owner,
            "name": name,
            "number": number.unwrap_or(0),
            "byNumber": number.is_some(),
        },
    })
}

/// Reads the issues found, the one with the typed number first. `exclude` is the ID of the issue being closed.
fn parse_candidates(body: &str, exclude: &str) -> Result<Vec<IssueCandidate>, AppError> {
    #[derive(Deserialize)]
    struct ByNumber {
        issue: Option<IssueCandidate>,
    }
    #[derive(Deserialize)]
    struct Data {
        search: Option<Connection<IssueCandidate>>,
        repository: Option<ByNumber>,
    }
    #[derive(Deserialize)]
    struct Error {
        #[serde(rename = "type")]
        kind: Option<String>,
        message: String,
        #[serde(default)]
        path: Vec<serde_json::Value>,
    }
    #[derive(Deserialize)]
    struct Response {
        data: Option<Data>,
        #[serde(default)]
        errors: Vec<Error>,
    }
    let response: Response = serde_json::from_str(body)
        .map_err(|e| AppError::Unexpected(format!("Cannot read the response: {e}")))?;
    // No issue has the number, or it is a PR's.
    let no_such_number = |error: &Error| {
        error.kind.as_deref() == Some("NOT_FOUND")
            && error.path.iter().eq(["repository", "issue"].iter())
    };
    if let Some(error) = response.errors.into_iter().find(|e| !no_such_number(e)) {
        return Err(AppError::Query(error.message));
    }
    let Some((search, repository)) = response
        .data
        .and_then(|data| Some((data.search?, data.repository)))
    else {
        return Err(AppError::Unexpected("The response has no result".into()));
    };
    let mut found: Vec<IssueCandidate> = Vec::new();
    for issue in repository
        .and_then(|r| r.issue)
        .into_iter()
        .chain(nodes(Some(search)))
    {
        if issue.id != exclude && found.iter().all(|f| f.id != issue.id) {
            found.push(issue);
        }
    }
    found.truncate(CANDIDATES);
    Ok(found)
}

fn read_candidates(
    reply: Result<Reply, SendError>,
    exclude: &str,
) -> Result<Vec<IssueCandidate>, AppError> {
    parse_candidates(&reply?.body, exclude)
}

/// Finds issues of the repository (`owner/name`), open or closed, by words in the title or by number.
/// The latest updated ones if `text` is blank.
pub async fn duplicate_candidates(
    client: &reqwest::Client,
    token: &str,
    repository: &str,
    text: &str,
    exclude: &str,
) -> Result<Vec<IssueCandidate>, AppError> {
    let request = candidates_request(repository, text);
    read_candidates(try_send(client, token, &request).await, exclude)
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// A PR as GitHub returns it: open and ready to be merged, except for `changes`.
    pub fn pr_node(changes: serde_json::Value) -> serde_json::Value {
        let mut node = serde_json::json!({
            "state": "OPEN",
            "isDraft": false,
            "locked": false,
            "updatedAt": "2026-12-01T00:00:00Z",
            "headRefOid": "abc",
            "reviewDecision": null,
            "mergeable": "MERGEABLE",
            "mergeStateStatus": "CLEAN",
            "isMergeQueueEnabled": false,
            "isInMergeQueue": false,
            "viewerCanClose": true,
            "viewerCanReopen": false,
            "viewerCanUpdate": true,
            "statusCheckRollup": { "state": "SUCCESS" },
            "repository": {
                "isArchived": false,
                "viewerPermission": "WRITE",
                "mergeCommitAllowed": true,
                "squashMergeAllowed": true,
                "rebaseMergeAllowed": false,
                "viewerDefaultMergeMethod": "SQUASH",
            },
        });
        for (key, value) in changes.as_object().unwrap() {
            match value.as_object() {
                Some(nested) if key == "repository" => {
                    for (key, value) in nested {
                        node["repository"][key] = value.clone();
                    }
                }
                _ => node[key] = value.clone(),
            }
        }
        node
    }

    pub fn pr_status_body(changes: serde_json::Value) -> String {
        serde_json::json!({ "data": { "node": pr_node(changes) } }).to_string()
    }

    /// An open issue as GitHub returns it, except for `changes`.
    pub fn issue_node(changes: serde_json::Value) -> serde_json::Value {
        let mut node = serde_json::json!({
            "state": "OPEN",
            "stateReason": null,
            "locked": false,
            "updatedAt": "2026-12-01T00:00:00Z",
            "viewerCanClose": true,
            "viewerCanReopen": true,
            "viewerCanUpdate": true,
            "repository": { "isArchived": false, "viewerPermission": "WRITE" },
        });
        for (key, value) in changes.as_object().unwrap() {
            node[key] = value.clone();
        }
        node
    }

    #[test]
    fn offers_only_what_is_permitted_on_an_issue() {
        // Whether you can comment, close, and reopen.
        let offered = |changes: serde_json::Value| {
            let body = serde_json::json!({ "data": { "node": issue_node(changes) } }).to_string();
            let status: IssueStatus = parse_status(&body).unwrap();
            (status.can_comment, status.can_close, status.can_reopen)
        };
        use serde_json::json;
        let access = |permission: &str, archived: bool| json!({ "isArchived": archived, "viewerPermission": permission });
        assert_eq!(offered(json!({})), (true, true, false));
        assert_eq!(offered(json!({ "state": "CLOSED" })), (true, false, true));
        let others = json!({
            "viewerCanClose": false, "viewerCanReopen": false, "repository": access("READ", false),
        });
        assert_eq!(offered(others), (true, false, false));
        let locked =
            |permission| json!({ "locked": true, "repository": access(permission, false) });
        assert!(!offered(locked("TRIAGE")).0);
        assert!(offered(locked("WRITE")).0);
        for state in ["OPEN", "CLOSED"] {
            let archived = json!({ "state": state, "repository": access("ADMIN", true) });
            assert_eq!(offered(archived), (false, false, false));
        }
    }

    #[test]
    fn the_body_can_be_edited_only_with_permission() {
        use serde_json::json;
        let on_issue = |changes| {
            let body = json!({ "data": { "node": issue_node(changes) } }).to_string();
            parse_status::<IssueStatus>(&body).unwrap().can_edit_body
        };
        let on_pr = |changes| status(changes).can_edit_body;
        for can_edit in [&on_issue as &dyn Fn(serde_json::Value) -> bool, &on_pr] {
            assert!(can_edit(json!({})));
            assert!(can_edit(json!({ "state": "CLOSED" })));
            assert!(!can_edit(json!({ "viewerCanUpdate": false })));
            // Archived repositories are read-only, whatever the permission.
            let archived = json!({ "isArchived": true, "viewerPermission": "ADMIN" });
            assert!(!can_edit(json!({ "repository": archived })));
        }
    }

    #[test]
    fn reads_why_an_issue_was_closed() {
        let node = issue_node(serde_json::json!({ "state": "CLOSED", "stateReason": "DUPLICATE" }));
        let body = serde_json::json!({ "data": { "node": node } }).to_string();
        let status: IssueStatus = parse_status(&body).unwrap();
        assert_eq!(status.state_reason.as_deref(), Some("DUPLICATE"));
    }

    #[test]
    fn typed_words_do_not_act_as_search_qualifiers() {
        let query = |text| candidates_query("o/r", text);
        assert_eq!(
            query("fix repo:x/y -login"),
            r#"repo:o/r is:issue in:title "fix" "repo:x/y" "-login""#
        );
        // Quotes can't be closed from inside.
        assert_eq!(
            query(r#"a" repo:x/y "b \" is:pr"#),
            r#"repo:o/r is:issue in:title "a" "repo:x/y" "b" "is:pr""#
        );
        for blank in ["", " \u{3000}", "\""] {
            assert_eq!(query(blank), "repo:o/r is:issue sort:updated-desc");
        }
    }

    #[test]
    fn looks_up_a_typed_number_too() {
        let variables = |text| candidates_request("o/r", text)["variables"].clone();
        for text in ["12", " #12 "] {
            let variables = variables(text);
            assert_eq!(variables["byNumber"], true);
            assert_eq!(variables["number"], 12);
            assert_eq!(
                (&variables["owner"], &variables["name"]),
                (&"o".into(), &"r".into())
            );
            assert!(variables["q"].as_str().unwrap().contains("12"));
        }
        for text in ["", "#", "0", "v12", "+12", "12 13", "99999999999"] {
            assert_eq!(variables(text)["byNumber"], false, "{text}");
        }
    }

    fn candidate(number: u32) -> serde_json::Value {
        serde_json::json!({
            "id": format!("I{number}"), "number": number, "title": "T", "state": "CLOSED",
        })
    }

    fn candidate_numbers(body: serde_json::Value) -> Result<Vec<u32>, AppError> {
        parse_candidates(&body.to_string(), "I1")
            .map(|found| found.iter().map(|issue| issue.number).collect())
    }

    #[test]
    fn offers_the_typed_number_first_and_never_the_issue_itself() {
        let found = |by_number: u32, search: &[u32]| {
            let search: Vec<_> = search.iter().map(|n| candidate(*n)).collect();
            candidate_numbers(serde_json::json!({ "data": {
                "search": { "nodes": search },
                "repository": { "issue": candidate(by_number) },
            } }))
        };
        assert_eq!(found(3, &[2, 1, 3]), Ok(vec![3, 2]));
        assert_eq!(found(1, &[1]), Ok(vec![]));
        let many: Vec<u32> = (1..=21).collect();
        assert_eq!(found(1, &many).unwrap().len(), CANDIDATES);
    }

    #[test]
    fn a_number_that_is_not_an_issue_is_no_match() {
        // The same reply for a PR's number.
        let missing = serde_json::json!({
            "data": { "search": { "nodes": [candidate(2)] }, "repository": { "issue": null } },
            "errors": [{
                "type": "NOT_FOUND", "path": ["repository", "issue"],
                "message": "Could not resolve to an Issue with the number of 45.",
            }],
        });
        assert_eq!(candidate_numbers(missing), Ok(vec![2]));
        let none = serde_json::json!({ "data": { "search": { "nodes": [] } } });
        assert_eq!(candidate_numbers(none), Ok(vec![]));
    }

    #[test]
    fn a_failed_search_for_duplicates_is_an_error() {
        let failed = |error: serde_json::Value| {
            candidate_numbers(serde_json::json!({
                "data": { "search": { "nodes": [] }, "repository": null }, "errors": [error],
            }))
        };
        for error in [
            serde_json::json!({ "message": "Something went wrong", "path": ["search"] }),
            serde_json::json!({
                "message": "No access", "type": "FORBIDDEN", "path": ["repository", "issue"],
            }),
            serde_json::json!({
                "message": "No repository", "type": "NOT_FOUND", "path": ["repository"],
            }),
        ] {
            assert_eq!(
                failed(error.clone()),
                Err(AppError::Query(error["message"].as_str().unwrap().into()))
            );
        }
        let empty = candidate_numbers(serde_json::json!({ "data": null }));
        assert!(matches!(empty, Err(AppError::Unexpected(_))), "{empty:?}");
        assert!(parse_candidates("<html>", "I1").is_err());
    }

    #[test]
    fn failing_to_reach_github_is_not_an_empty_result() {
        let read = |error| read_candidates(Err(error), "I1");
        for error in [
            SendError::NotSent("x".into()),
            SendError::Interrupted("x".into()),
        ] {
            assert_eq!(read(error), Err(AppError::Network("x".into())));
        }
        // Has the token replaced.
        let unauthorized = read(SendError::Unauthorized);
        assert!(matches!(unauthorized, Err(AppError::NotLoggedIn(_))));
        let limited = SendError::Status(reqwest::StatusCode::FORBIDDEN, "limit".into());
        assert!(read(limited).is_err());
    }

    fn status(changes: serde_json::Value) -> PrStatus {
        parse_status(&pr_status_body(changes)).unwrap()
    }

    #[test]
    fn parses_pr_status() {
        assert_eq!(
            status(serde_json::json!({})),
            PrStatus {
                state: "OPEN".into(),
                is_draft: false,
                updated_at: "2026-12-01T00:00:00Z".into(),
                head_oid: "abc".into(),
                review_decision: None,
                checks: Some("SUCCESS".into()),
                mergeability: Mergeability::Ready,
                merge_methods: vec![MergeMethod::Merge, MergeMethod::Squash],
                default_merge_method: MergeMethod::Squash,
                can_comment: true,
                can_merge: true,
                can_close: true,
                can_reopen: false,
                can_edit_body: true,
            }
        );
        assert_eq!(
            status(serde_json::json!({ "statusCheckRollup": null })).checks,
            None
        );
        let missing = r#"{"data":{"node":null},"errors":[{"message":"Could not resolve"}]}"#;
        assert!(
            matches!(parse_status::<PrStatus>(missing), Err(AppError::Query(m)) if m == "Could not resolve")
        );
    }

    #[test]
    fn tells_why_a_pr_cannot_be_merged() {
        let cases = [
            ("MERGEABLE", "CLEAN", Mergeability::Ready),
            ("MERGEABLE", "HAS_HOOKS", Mergeability::Ready),
            // Checks that aren't required failed or are running.
            ("MERGEABLE", "UNSTABLE", Mergeability::Ready),
            ("MERGEABLE", "BLOCKED", Mergeability::Blocked),
            ("MERGEABLE", "BEHIND", Mergeability::Behind),
            ("MERGEABLE", "UNKNOWN", Mergeability::Unknown),
            ("MERGEABLE", "SOMETHING_NEW", Mergeability::Unknown),
            ("UNKNOWN", "CLEAN", Mergeability::Unknown),
            ("CONFLICTING", "DIRTY", Mergeability::Conflicting),
            ("CONFLICTING", "BLOCKED", Mergeability::Conflicting),
        ];
        for (mergeable, state, expected) in cases {
            let status =
                status(serde_json::json!({ "mergeable": mergeable, "mergeStateStatus": state }));
            assert_eq!(status.mergeability, expected, "{mergeable} {state}");
        }
        let draft = status(serde_json::json!({ "isDraft": true, "mergeStateStatus": "DRAFT" }));
        assert_eq!(draft.mergeability, Mergeability::Draft);
        for queue in ["isMergeQueueEnabled", "isInMergeQueue"] {
            let queued = status(serde_json::json!({ queue: true }));
            assert_eq!(queued.mergeability, Mergeability::Queue);
        }
    }

    #[test]
    fn offers_only_what_is_permitted() {
        let can = |changes| {
            let s = status(changes);
            (s.can_comment, s.can_merge, s.can_close, s.can_reopen)
        };
        // Someone else's repository.
        assert_eq!(
            can(serde_json::json!({
                "viewerCanClose": false, "repository": { "viewerPermission": "READ" },
            })),
            (true, false, false, false)
        );
        // Only those who can write comment on a locked conversation.
        assert_eq!(
            can(serde_json::json!({
                "locked": true, "repository": { "viewerPermission": "TRIAGE" },
            })),
            (false, false, true, false)
        );
        assert!(can(serde_json::json!({ "locked": true })).0);
        assert_eq!(
            can(serde_json::json!({ "state": "CLOSED", "viewerCanReopen": true })),
            (true, false, false, true)
        );
        // GitHub says that merged PRs can be closed.
        assert_eq!(
            can(serde_json::json!({ "state": "MERGED" })),
            (true, false, false, false)
        );
        assert_eq!(
            can(serde_json::json!({ "repository": { "isArchived": true } })),
            (false, false, false, false)
        );
    }

    const FIXTURE: &str = include_str!("../tests/fixtures/search_mixed.json");

    #[test]
    fn adds_kind_qualifier() {
        assert_eq!(
            with_kind(" is:open author:@me ", ItemKind::Issues),
            "is:issue is:open author:@me"
        );
        assert_eq!(with_kind("is:open", ItemKind::Prs), "is:pr is:open");
    }

    #[test]
    fn parses_issues_and_pull_requests() {
        let page = parse_response(FIXTURE).unwrap();
        assert_eq!(page.total_count, 120);
        assert_eq!(page.items.len(), 3);
        assert_eq!(
            page.rate_limit,
            Some(RateLimit {
                cost: 1,
                limit: 5000,
                remaining: 4999,
                reset_at: "2026-12-03T01:00:00Z".into()
            })
        );

        let issue = &page.items[0];
        assert!(!issue.is_pull_request);
        assert_eq!(issue.repository, "Coralworks-Dev/atlas.app");
        assert_eq!(
            issue.labels,
            vec![Label {
                name: "bug".into(),
                color: "d73a4a".into()
            }]
        );
        assert_eq!(issue.comment_count, 2);
        assert_eq!(issue.review_decision, None);
        assert_eq!(
            issue.author,
            Some(Person {
                login: "Coralworks-Dev".into(),
                avatar_url: Some("https://avatars.githubusercontent.com/u/1?s=40".into()),
            })
        );
        assert_eq!(
            issue.assignees,
            vec![Person {
                login: "Coralworks-Dev".into(),
                avatar_url: Some("https://avatars.githubusercontent.com/u/1?s=40".into()),
            }]
        );
        assert_eq!(issue.milestone.as_deref(), Some("v1.0"));
        // Archived items, closed projects, and unreadable projects are not shown.
        assert_eq!(
            issue.projects,
            vec![Project {
                title: "Indie-hack tasks".into(),
                url: "https://github.com/users/Coralworks-Dev/projects/1".into(),
            }]
        );
        assert!(issue.reviewers.is_empty());
        assert_eq!((issue.additions, issue.base_ref.as_deref()), (None, None));
        assert_eq!(
            issue.linked,
            vec![
                LinkedItem {
                    number: 415,
                    title: "Fix creating recurring tasks".into(),
                    url: "https://github.com/Coralworks-Dev/atlas.app/pull/415".into(),
                    state: "MERGED".into(),
                    is_draft: false,
                    repository: "Coralworks-Dev/atlas.app".into(),
                },
                LinkedItem {
                    number: 7,
                    title: "Fix shared components".into(),
                    url: "https://github.com/Coralworks-Dev/shared/pull/7".into(),
                    state: "OPEN".into(),
                    is_draft: true,
                    repository: "Coralworks-Dev/shared".into(),
                },
            ]
        );

        let pr = &page.items[1];
        assert!(pr.is_pull_request);
        assert!(pr.is_draft);
        assert_eq!(pr.review_decision.as_deref(), Some("REVIEW_REQUIRED"));
        assert!(pr.labels.is_empty());
        assert!(pr.projects.is_empty());
        assert_eq!(pr.checks.as_deref(), Some("FAILURE"));
        // Responses without the CI field (issues, older fixtures) become `None`.
        assert_eq!(issue.checks, None);
        assert_eq!((pr.additions, pr.deletions), (Some(120), Some(30)));
        assert_eq!(pr.base_ref.as_deref(), Some("main"));
        assert_eq!(pr.head_ref.as_deref(), Some("fix/csp"));
        assert!(pr.assignees.is_empty());
        assert_eq!(pr.milestone, None);
        assert_eq!(
            pr.linked,
            vec![LinkedItem {
                number: 640,
                title: "Images don't show on public pages".into(),
                url: "https://github.com/Coralworks-Dev/inkwell/issues/640".into(),
                state: "OPEN".into(),
                is_draft: false,
                repository: "Coralworks-Dev/inkwell".into(),
            }]
        );
        // Responses without the linked-items field (older fixtures, etc.) become an empty list.
        assert!(page.items[2].linked.is_empty());
    }

    #[test]
    fn merges_reviews_and_review_requests() {
        let page = parse_response(FIXTURE).unwrap();
        let reviewer = |name: &str, state: Option<&str>| Reviewer {
            name: name.into(),
            avatar_url: Some(format!("https://avatars.githubusercontent.com/{name}")),
            state: state.map(String::from),
        };
        assert_eq!(
            page.items[1].reviewers,
            vec![
                // bob has reviewed but was re-requested, so treat him as pending.
                reviewer("bob", None),
                reviewer("carol", Some("APPROVED")),
                reviewer("alice", None),
                // Teams are shown by name. Draft reviews (dave) and reviews by deleted users are not shown.
                reviewer("web-team", None),
            ]
        );
    }

    #[test]
    fn uses_items_despite_partial_errors() {
        let body = r#"{"data":{"rateLimit":null,"search":{"issueCount":0,"nodes":[]}},"errors":[{"message":"Resource not accessible by integration"}]}"#;
        assert_eq!(parse_response(body).unwrap().total_count, 0);
    }

    #[test]
    fn returns_error_when_search_is_null() {
        let body = r#"{"data":{"rateLimit":null,"search":null},"errors":[{"message":"Something went wrong"}]}"#;
        assert!(
            matches!(parse_response(body), Err(AppError::Query(m)) if m == "Something went wrong")
        );
    }

    #[test]
    fn issue_query_omits_pull_request_fields() {
        // Including PR-only fields in the issue search increases rate limit usage.
        for field in [
            "reviewRequests",
            "latestReviews",
            "additions",
            "on PullRequest",
        ] {
            assert!(!ISSUE_QUERY.contains(field), "{field}");
            assert!(PR_QUERY.contains(field), "{field}");
        }
        // Projects are shown only in the issue list, so they are not fetched in PR searches (to avoid extra usage).
        assert!(ISSUE_QUERY.contains("projectItems"));
        assert!(!PR_QUERY.contains("projectItems"));
        // Linked items: PRs for issues, issues for PRs.
        assert!(ISSUE_QUERY.contains("closedByPullRequestsReferences"));
        assert!(ISSUE_QUERY.contains("includeClosedPrs: true"));
        assert!(!ISSUE_QUERY.contains("closingIssuesReferences"));
        assert!(PR_QUERY.contains("closingIssuesReferences"));
        assert!(!PR_QUERY.contains("closedByPullRequestsReferences"));
        // CI status is shown only in the PR list, so it is not fetched in issue searches.
        assert!(PR_QUERY.contains("statusCheckRollup"));
        assert!(!ISSUE_QUERY.contains("statusCheckRollup"));
        for query in [ISSUE_QUERY, PR_QUERY] {
            assert_eq!(query.matches('{').count(), query.matches('}').count());
            assert!(query.contains("assignees") && query.contains("milestone"));
            assert!(query.contains("avatarUrl(size: 40)"));
            assert!(query.contains("viewerCanLabel") && query.contains("viewerCanAssign"));
        }
    }

    #[test]
    fn creating_an_issue_does_not_request_what_a_token_may_not_read() {
        for field in ["__typename", "nameWithOwner", "viewerCanLabel", "updatedAt"] {
            assert!(CREATED_ROW_FIELDS.contains(field), "{field}");
        }
        for field in ["projectItems", "closedByPullRequestsReferences"] {
            assert!(!CREATED_ROW_FIELDS.contains(field), "{field}");
        }
    }

    #[test]
    fn reads_whether_labels_and_assignees_can_be_changed() {
        let page = parse_response(FIXTURE).unwrap();
        assert!(page.items[0].can_label && !page.items[0].can_assign);
        // Responses without the fields are treated as not editable.
        assert!(!page.items[1].can_label && !page.items[1].can_assign);
    }

    #[test]
    fn deleted_author_becomes_none() {
        let page = parse_response(FIXTURE).unwrap();
        assert_eq!(page.items[2].author, None);
    }

    #[test]
    fn returns_query_error_from_github() {
        let body = r#"{"data":null,"errors":[{"message":"Invalid search query"}]}"#;
        assert!(
            matches!(parse_response(body), Err(AppError::Query(m)) if m == "Invalid search query")
        );
    }

    fn item(id: &str, updated_at: &str) -> Item {
        Item {
            id: id.into(),
            number: 1,
            title: id.into(),
            url: format!("https://github.com/o/r/issues/{id}"),
            state: "OPEN".into(),
            is_pull_request: false,
            is_draft: false,
            repository: "o/r".into(),
            author: None,
            labels: Vec::new(),
            comment_count: 0,
            review_decision: None,
            created_at: "2026-01-01T00:00:00Z".into(),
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

    /// Page `n` (from 0) of a search that matches `total` items.
    fn numbered_page(n: usize, total: usize) -> SearchPage {
        let start = n * PAGE_SIZE;
        let end = total.min(start + PAGE_SIZE);
        SearchPage {
            total_count: total as u32,
            received: end - start,
            items: (start..end).map(|i| item(&i.to_string(), "")).collect(),
            rate_limit: Some(RateLimit {
                cost: 6,
                limit: 5000,
                remaining: 5000 - 6 * (n as u32 + 1),
                reset_at: String::new(),
            }),
            // GitHub stops after MAX_SEARCH_RESULTS.
            next: (end < total.min(MAX_SEARCH_RESULTS)).then(|| (n + 1).to_string()),
        }
    }

    /// Runs `fetch_all` over the numbered pages, returning an error on page `fail_at`.
    fn fetch_numbered(total: usize, fail_at: Option<usize>) -> (SearchOutcome, usize) {
        let calls = std::cell::Cell::new(0);
        let outcome = futures::executor::block_on(fetch_all(|after| {
            let n: usize = after.map_or(0, |a| a.parse().unwrap());
            assert_eq!(n, calls.get(), "pages are fetched in order");
            calls.set(n + 1);
            async move {
                if fail_at == Some(n) {
                    Err(AppError::Network("offline".into()))
                } else {
                    Ok(numbered_page(n, total))
                }
            }
        }));
        (outcome, calls.get())
    }

    #[test]
    fn fetches_every_page() {
        let (outcome, calls) = fetch_numbered(250, None);
        let result = outcome.result.unwrap();
        assert_eq!(calls, 3);
        assert_eq!(result.items.len(), 250);
        assert_eq!(result.items[249].id, "249");
        assert_eq!((result.total_count, result.truncated), (250, false));
        assert_eq!(outcome.cost, 18);
        assert_eq!(outcome.rate_limit.unwrap().remaining, 5000 - 18);

        // Nothing more is requested when everything fits on one page.
        for total in [0, 1, 100] {
            assert_eq!(fetch_numbered(total, None).1, 1, "{total} items");
        }
    }

    #[test]
    fn stops_at_the_search_limit() {
        let (outcome, calls) = fetch_numbered(1300, None);
        let result = outcome.result.unwrap();
        assert_eq!(calls, 10);
        assert_eq!(result.items.len(), MAX_SEARCH_RESULTS);
        assert_eq!((result.total_count, result.truncated), (1300, true));

        // Exactly at the limit, nothing is missing.
        let (outcome, _) = fetch_numbered(1000, None);
        assert!(!outcome.result.unwrap().truncated);
    }

    #[test]
    fn failing_midway_fails_the_search_but_counts_the_points() {
        let (outcome, _) = fetch_numbered(250, Some(2));
        assert_eq!(outcome.result, Err(AppError::Network("offline".into())));
        assert_eq!(outcome.cost, 12);
        assert_eq!(outcome.rate_limit.unwrap().remaining, 5000 - 12);
    }

    #[test]
    fn drops_items_repeated_on_the_next_page() {
        let outcome = futures::executor::block_on(fetch_all(|after| async move {
            let (ids, next) = match after {
                None => (["a", "b"], Some("2".to_string())),
                Some(_) => (["b", "c"], None),
            };
            Ok(SearchPage {
                total_count: 4,
                received: 2,
                items: ids.iter().map(|id| item(id, "")).collect(),
                rate_limit: None,
                next,
            })
        }));
        let result = outcome.result.unwrap();
        let ids: Vec<_> = result.items.iter().map(|i| i.id.as_str()).collect();
        assert_eq!(ids, ["a", "b", "c"]);
        assert!(!result.truncated);
    }

    #[test]
    fn reads_where_the_next_page_starts() {
        let body = |info: &str| {
            format!(
                r#"{{"data":{{"rateLimit":null,"search":{{"issueCount":0,"pageInfo":{info},"nodes":[]}}}}}}"#
            )
        };
        let next = |info: &str| parse_response(&body(info)).unwrap().next;
        assert_eq!(
            next(r#"{"hasNextPage":true,"endCursor":"c1"}"#).as_deref(),
            Some("c1")
        );
        assert_eq!(next(r#"{"hasNextPage":false,"endCursor":"c1"}"#), None);
        for query in [ISSUE_QUERY, PR_QUERY] {
            assert!(query.contains("after: $after") && query.contains("hasNextPage endCursor"));
        }
    }

    #[test]
    fn parses_viewer_and_organizations() {
        let body = r#"{"data":{"viewer":{"login":"Coralworks-Dev","organizations":{"nodes":[{"login":"apsis-org"},null,{"login":"novaworks-team"}]}}}}"#;
        assert_eq!(
            parse_viewer(body).unwrap(),
            Viewer {
                login: "Coralworks-Dev".into(),
                organizations: vec!["apsis-org".into(), "novaworks-team".into()],
            }
        );
    }

    #[test]
    fn parses_repositories_page() {
        let body = r#"{"data":{"repositoryOwner":{"repositories":{"pageInfo":{"hasNextPage":true,"endCursor":"c1"},"nodes":[{"id":"R1","name":"web","isPrivate":true,"isArchived":false,"viewerCanCreateIssues":true,"viewerPermission":"TRIAGE"},null,{"id":"R2","name":"old","isPrivate":false,"isArchived":true,"viewerCanCreateIssues":true,"viewerPermission":"READ"}]}}}}"#;
        let page = parse_repos(body, "o").unwrap();
        assert!(page.page_info.has_next_page);
        assert_eq!(page.page_info.end_cursor.as_deref(), Some("c1"));
        assert_eq!(
            page.nodes
                .into_iter()
                .flatten()
                .map(RepoInfo::from)
                .collect::<Vec<_>>(),
            vec![
                RepoInfo {
                    id: "R1".into(),
                    name: "web".into(),
                    is_private: true,
                    is_archived: false,
                    can_create_issues: true,
                    can_triage: true,
                },
                RepoInfo {
                    id: "R2".into(),
                    name: "old".into(),
                    is_private: false,
                    is_archived: true,
                    can_create_issues: false,
                    can_triage: false,
                },
            ]
        );
    }

    #[test]
    fn missing_owner_is_a_query_error() {
        let body = r#"{"data":{"repositoryOwner":null}}"#;
        assert!(
            matches!(parse_repos(body, "nobody"), Err(AppError::Query(m)) if m.contains("nobody"))
        );
        let body = r#"{"data":null,"errors":[{"message":"Bad"}]}"#;
        assert!(matches!(parse_repos(body, "o"), Err(AppError::Query(m)) if m == "Bad"));
    }

    #[test]
    fn skips_null_and_unknown_nodes() {
        let body = r#"{"data":{"rateLimit":null,"search":{"issueCount":2,"nodes":[null,{"__typename":"Discussion"}]}}}"#;
        let page = parse_response(body).unwrap();
        assert!(page.items.is_empty());
        assert_eq!(page.total_count, 2);
    }
    #[test]
    fn parses_item_detail() {
        let body = r#"{"data":{"node":{"body":"Hi","bodyHTML":"<p>Hi</p>","updatedAt":"2026-12-03T00:00:00Z","comments":{"totalCount":31,"nodes":[{"author":{"login":"a","avatarUrl":"https://avatars.githubusercontent.com/u/1"},"bodyHTML":"<p>c</p>","createdAt":"2026-12-01T00:00:00Z","url":"https://github.com/o/r/issues/1#issuecomment-1"},null,{"author":null,"bodyHTML":"","createdAt":"2026-12-02T00:00:00Z","url":"https://github.com/o/r/issues/1#issuecomment-2"}]}}}}"#;
        let detail = parse_detail(body).unwrap();
        assert_eq!(detail.body_html, "<p>Hi</p>");
        assert_eq!(detail.body, "Hi");
        assert_eq!(detail.updated_at, "2026-12-03T00:00:00Z");
        assert_eq!(detail.comment_count, 31);
        assert_eq!(detail.review_count, 0);
        // 3 nodes were fetched (one of them null), so 28 earlier ones are not shown.
        assert_eq!(detail.omitted_count, 28);
        assert_eq!(detail.comments.len(), 2);
        assert_eq!(detail.comments[0].author.as_ref().unwrap().login, "a");
        assert!(detail.comments[0].review_state.is_none());
        assert!(detail.comments[1].author.is_none());
    }

    #[test]
    fn parses_pr_detail_with_reviews_and_threads() {
        let author = |login: &str| format!(r#"{{"login":"{login}","avatarUrl":null}}"#);
        let thread_comment = |login: &str, review: &str, n: u32| {
            format!(
                r#"{{"author":{},"bodyHTML":"<p>t{n}</p>","createdAt":"2026-12-0{n}T00:00:00Z","url":"u{n}","pullRequestReview":{{"id":"{review}"}}}}"#,
                author(login)
            )
        };
        let body = format!(
            r#"{{"data":{{"node":{{
              "body":"PR","bodyHTML":"<p>PR</p>","updatedAt":"2026-12-06T00:00:00Z",
              "commentTotal":{{"totalCount":1}},
              "timelineItems":{{"filteredCount":6,"nodes":[
                {{"__typename":"PullRequestReview","id":"R1","author":{bot},"bodyHTML":"<p>Overview</p>","state":"COMMENTED","submittedAt":"2026-12-01T00:00:01Z","createdAt":"2026-12-01T00:00:00Z","url":"r1"}},
                {{"__typename":"IssueComment","author":{me},"bodyHTML":"<p>Thanks</p>","createdAt":"2026-12-02T00:00:00Z","url":"c1"}},
                {{"__typename":"PullRequestReview","id":"R2","author":{rev},"bodyHTML":"","state":"CHANGES_REQUESTED","submittedAt":"2026-12-03T00:00:00Z","createdAt":"2026-12-03T00:00:00Z","url":"r2"}},
                {{"__typename":"PullRequestReview","id":"R3","author":{rev},"bodyHTML":"","state":"COMMENTED","submittedAt":"2026-12-04T00:00:00Z","createdAt":"2026-12-04T00:00:00Z","url":"r3"}},
                {{"__typename":"PullRequestReview","id":"R4","author":{me},"bodyHTML":"","state":"PENDING","submittedAt":null,"createdAt":"2026-12-05T00:00:00Z","url":"r4"}},
                null
              ]}},
              "reviewThreads":{{"nodes":[
                {{"path":"src/a.rs","line":10,"isResolved":true,"isOutdated":false,"comments":{{"nodes":[{t1},{t2}]}}}},
                {{"path":"src/b.rs","line":null,"isResolved":false,"isOutdated":true,"comments":{{"nodes":[{t3}]}}}},
                {{"path":"src/c.rs","line":3,"isResolved":false,"isOutdated":false,"comments":{{"nodes":[{t4},{t5}]}}}}
              ]}}
            }}}}}}"#,
            bot = author("bot"),
            me = author("me"),
            rev = author("rev"),
            t1 = thread_comment("bot", "R1", 1),
            // A reply creates a review of its own, which the timeline leaves out.
            t2 = thread_comment("me", "R-reply", 2),
            t3 = thread_comment("rev", "R2", 3),
            // Started in a review older than the fetched ones; the reply's review is not fetched either.
            t4 = thread_comment("rev", "R-old", 4),
            t5 = thread_comment("me", "R-reply-2", 5),
        );
        let detail = parse_detail(&body).unwrap();
        assert_eq!(detail.body_html, "<p>PR</p>");
        assert_eq!(detail.body, "PR");
        assert_eq!(detail.updated_at, "2026-12-06T00:00:00Z");
        assert_eq!(detail.comment_count, 1);
        assert_eq!(detail.review_count, 5);
        assert_eq!(detail.omitted_count, 0);

        // The pending review and the empty COMMENTED review without threads are left out.
        let urls: Vec<&str> = detail.comments.iter().map(|c| c.url.as_str()).collect();
        assert_eq!(urls, ["r1", "c1", "r2"]);

        let overview = &detail.comments[0];
        assert_eq!(overview.review_state.as_deref(), Some("COMMENTED"));
        // Reviews use the time they were submitted.
        assert_eq!(overview.created_at, "2026-12-01T00:00:01Z");
        assert_eq!(overview.threads.len(), 1);
        let thread = &overview.threads[0];
        assert_eq!((thread.path.as_str(), thread.line), ("src/a.rs", Some(10)));
        assert!(thread.is_resolved);
        // The reply stays in the thread it answers.
        let bodies: Vec<&str> = thread
            .comments
            .iter()
            .map(|c| c.body_html.as_str())
            .collect();
        assert_eq!(bodies, ["<p>t1</p>", "<p>t2</p>"]);

        assert!(detail.comments[1].review_state.is_none());
        assert!(detail.comments[1].threads.is_empty());

        let changes = &detail.comments[2];
        assert_eq!(changes.review_state.as_deref(), Some("CHANGES_REQUESTED"));
        assert_eq!(changes.threads.len(), 1);
        assert_eq!(changes.threads[0].line, None);
        assert!(changes.threads[0].is_outdated);
    }

    #[test]
    fn counts_pr_entries_not_fetched() {
        let body = r#"{"data":{"node":{"body":"","bodyHTML":"","updatedAt":"2026-12-01T00:00:00Z","commentTotal":{"totalCount":40},"timelineItems":{"filteredCount":45,"nodes":[{"__typename":"IssueComment","author":null,"bodyHTML":"<p>c</p>","createdAt":"2026-12-01T00:00:00Z","url":"c"}]},"reviewThreads":{"nodes":[]}}}}"#;
        let detail = parse_detail(body).unwrap();
        assert_eq!(detail.comment_count, 40);
        assert_eq!(detail.review_count, 5);
        assert_eq!(detail.omitted_count, 44);
        assert_eq!(detail.comments.len(), 1);
    }

    #[test]
    fn markdown_request_has_context_only_with_a_repository() {
        assert_eq!(
            markdown_request("See #38", Some("apsis-org/skysight")),
            serde_json::json!({ "text": "See #38", "mode": "gfm", "context": "apsis-org/skysight" })
        );
        assert_eq!(
            markdown_request("See #38", None),
            serde_json::json!({ "text": "See #38", "mode": "gfm" })
        );
    }

    #[test]
    fn item_detail_errors() {
        let missing = r#"{"data":{"node":null}}"#;
        assert!(matches!(parse_detail(missing), Err(AppError::Query(_))));
        // Nodes other than issues / PRs have no fields.
        let other = r#"{"data":{"node":{}}}"#;
        assert!(matches!(parse_detail(other), Err(AppError::Unexpected(_))));
        let error = r#"{"data":{"node":null},"errors":[{"message":"Could not resolve"}]}"#;
        assert!(matches!(parse_detail(error), Err(AppError::Query(m)) if m == "Could not resolve"));
    }
}
