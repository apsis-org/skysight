//! Runs GitHub GraphQL API searches and shapes the results for the frontend.

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::error::AppError;

const GRAPHQL_URL: &str = "https://api.github.com/graphql";

/// Fields shared by issues and PRs.
macro_rules! common_fields {
    () => {
        r"
        id number title url state createdAt updatedAt
        repository { nameWithOwner }
        author { login avatarUrl(size: 40) }
        labels(first: 10) { nodes { name color } }
        comments { totalCount }
        assignees(first: 10) { nodes { login avatarUrl(size: 40) } }
        milestone { title }
"
    };
}

/// Search prefix. Uses the legacy search (`type: ISSUE`), because in advanced search space-separated `repo:` qualifiers mean AND.
macro_rules! search_head {
    () => {
        r"
query ($q: String!, $first: Int!) {
  rateLimit { cost limit remaining resetAt }
  search(query: $q, type: ISSUE, first: $first) {
    issueCount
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
        projectItems(first: 5) { nodes { isArchived project { title url closed } } }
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
        reviewRequests(first: 10) {
          nodes {
            requestedReviewer {
              ... on User { login avatarUrl(size: 40) }
              ... on Team { name avatarUrl(size: 40) }
              ... on Bot { login avatarUrl(size: 40) }
              ... on Mannequin { login avatarUrl(size: 40) }
            }
          }
        }
        latestReviews(first: 10) { nodes { author { login avatarUrl(size: 40) } state } }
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

/// Result of one search.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchPage {
    /// Total count returned by GitHub (may exceed the number fetched).
    pub total_count: u32,
    pub items: Vec<Item>,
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
struct GraphQlError {
    message: String,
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
        })
    }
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
        items: search
            .nodes
            .into_iter()
            .flatten()
            .filter_map(Node::into_item)
            .collect(),
        rate_limit: data.rate_limit,
    })
}

/// Merged results of multiple queries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Merged {
    /// Deduplicated by `id` and sorted by most recently updated.
    pub items: Vec<Item>,
    /// Count label, e.g. `42`, `100 / 305`, `100+`.
    pub count_label: String,
}

/// Merges the results of each query in a section. `results` are pairs of a query's `tag` and its result.
///
/// When the fetch limit is exceeded, the count label is:
/// - One query: the total count returned by GitHub (`100 / 305`).
/// - Multiple queries: summing totals would include duplicates, so the fetched count with `+` (`100+`).
pub fn merge(results: Vec<(Option<String>, SearchPage)>) -> Merged {
    let single = results.len() == 1;
    let mut truncated = false;
    let mut total_of_single = 0;
    let mut items: Vec<Item> = Vec::new();
    let mut index_by_id = std::collections::HashMap::new();

    for (tag, page) in results {
        truncated |= page.total_count as usize > page.items.len();
        total_of_single = page.total_count;
        for mut item in page.items {
            let index = *index_by_id.entry(item.id.clone()).or_insert_with(|| {
                item.tags.clear();
                items.push(item.clone());
                items.len() - 1
            });
            if let Some(tag) = &tag
                && !items[index].tags.contains(tag)
            {
                items[index].tags.push(tag.clone());
            }
            // If the same row comes back newer from another query, use that one (keeping the tags).
            if item.updated_at > items[index].updated_at {
                item.tags = std::mem::take(&mut items[index].tags);
                items[index] = item;
            }
        }
    }

    // ISO 8601 UTC (with `Z`), so string comparison gives chronological order.
    items.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));

    let shown = items.len();
    let count_label = match (truncated, single) {
        (false, _) => shown.to_string(),
        (true, true) => format!("{shown} / {total_of_single}"),
        (true, false) => format!("{shown}+"),
    };
    Merged { items, count_label }
}

/// Sends a GraphQL query and returns the response body. 401 becomes `NotLoggedIn` (the caller refetches the token).
async fn post(
    client: &reqwest::Client,
    token: &str,
    body: &serde_json::Value,
) -> Result<String, AppError> {
    let response = client
        .post(GRAPHQL_URL)
        .bearer_auth(token)
        .json(body)
        .send()
        .await
        .map_err(|e| AppError::Network(e.to_string()))?;

    let status = response.status();
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Err(AppError::NotLoggedIn("Token is invalid".into()));
    }
    let text = response
        .text()
        .await
        .map_err(|e| AppError::Network(e.to_string()))?;
    if !status.is_success() {
        return Err(AppError::Unexpected(format!(
            "GitHub returned {status}: {text}"
        )));
    }
    Ok(text)
}

/// Runs one search. `first` is 1-100. `kind` changes which fields are fetched (since some are PR only).
pub async fn search(
    client: &reqwest::Client,
    token: &str,
    query: &str,
    first: u32,
    kind: ItemKind,
) -> Result<SearchPage, AppError> {
    let body = serde_json::json!({
        "query": kind.graphql(),
        "variables": { "q": query, "first": first },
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
      nodes { name isPrivate isArchived }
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

/// An owner's repository (shown in the screen for choosing repositories to fetch).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RepoInfo {
    pub name: String,
    pub is_private: bool,
    pub is_archived: bool,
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
    nodes: Vec<Option<RepoInfo>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PageInfo {
    has_next_page: bool,
    end_cursor: Option<String>,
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
        repos.extend(page.nodes.into_iter().flatten());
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

/// Body and conversation of an issue / PR. Every body is the HTML GitHub renders from Markdown.
/// For PRs, reviews (approve / request changes / comment) and the inline review threads are fetched too:
/// `comments` alone returns only comments posted directly in the conversation tab.
const DETAIL_QUERY: &str = r"
query ($id: ID!, $comments: Int!, $threads: Int!, $threadComments: Int!) {
  node(id: $id) {
    ... on Issue {
      bodyHTML
      comments(last: $comments) {
        totalCount
        nodes { author { login avatarUrl(size: 40) } bodyHTML createdAt url }
      }
    }
    ... on PullRequest {
      bodyHTML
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
    #[serde(rename = "bodyHTML")]
    body_html: Option<String>,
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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CommentNode {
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

fn issue_detail(body_html: String, comments: Option<CommentConnection>) -> ItemDetail {
    let (comment_count, nodes) = comments.map_or((0, Vec::new()), |c| (c.total_count, c.nodes));
    ItemDetail {
        body_html,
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
    body_html: String,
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
        body_html,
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
        let body_html = node.body_html?;
        Some(match node.timeline_items {
            Some(timeline) => {
                pr_detail(body_html, node.comment_total, timeline, node.review_threads)
            }
            None => issue_detail(body_html, node.comments),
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

#[cfg(test)]
mod tests {
    use super::*;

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
        }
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
        }
    }

    fn page(total_count: u32, items: Vec<Item>) -> SearchPage {
        SearchPage {
            total_count,
            items,
            rate_limit: None,
        }
    }

    #[test]
    fn merges_queries_without_duplicates_and_adds_tags() {
        let merged = merge(vec![
            (
                Some("me".into()),
                page(
                    2,
                    vec![
                        item("a", "2026-12-01T00:00:00Z"),
                        item("b", "2026-12-03T00:00:00Z"),
                    ],
                ),
            ),
            (
                Some("review requested".into()),
                page(
                    2,
                    vec![
                        item("b", "2026-12-03T00:00:00Z"),
                        item("c", "2026-12-02T00:00:00Z"),
                    ],
                ),
            ),
            (None, page(1, vec![item("c", "2026-12-02T00:00:00Z")])),
        ]);

        let ids: Vec<_> = merged.items.iter().map(|i| i.id.as_str()).collect();
        assert_eq!(
            ids,
            ["b", "c", "a"],
            "deduplicated, most recently updated first"
        );
        let tags: Vec<_> = merged.items.iter().map(|i| i.tags.clone()).collect();
        assert_eq!(
            tags,
            vec![
                vec!["me", "review requested"],
                vec!["review requested"],
                vec!["me"]
            ]
        );
        assert_eq!(merged.count_label, "3");
    }

    #[test]
    fn keeps_the_newest_state_of_a_duplicated_item() {
        let mut newer = item("a", "2026-12-02T00:00:00Z");
        newer.title = "new".into();
        let merged = merge(vec![
            (
                Some("x".into()),
                page(1, vec![item("a", "2026-12-01T00:00:00Z")]),
            ),
            (Some("y".into()), page(1, vec![newer])),
        ]);
        assert_eq!(merged.items[0].title, "new");
        assert_eq!(merged.items[0].tags, vec!["x", "y"]);
    }

    #[test]
    fn shows_total_count_for_a_single_truncated_query() {
        let merged = merge(vec![(
            None,
            page(305, vec![item("a", "2026-12-01T00:00:00Z")]),
        )]);
        assert_eq!(merged.count_label, "1 / 305");
    }

    #[test]
    fn shows_plus_for_multiple_queries_when_any_is_truncated() {
        let merged = merge(vec![
            (None, page(150, vec![item("a", "2026-12-01T00:00:00Z")])),
            (None, page(1, vec![item("b", "2026-12-01T00:00:00Z")])),
        ]);
        assert_eq!(merged.count_label, "2+");
    }

    #[test]
    fn empty_results_count_zero() {
        assert_eq!(merge(vec![]).count_label, "0");
        assert_eq!(merge(vec![(None, page(0, vec![]))]).count_label, "0");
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
        let body = r#"{"data":{"repositoryOwner":{"repositories":{"pageInfo":{"hasNextPage":true,"endCursor":"c1"},"nodes":[{"name":"web","isPrivate":true,"isArchived":false},null]}}}}"#;
        let page = parse_repos(body, "o").unwrap();
        assert!(page.page_info.has_next_page);
        assert_eq!(page.page_info.end_cursor.as_deref(), Some("c1"));
        assert_eq!(
            page.nodes.into_iter().flatten().collect::<Vec<_>>(),
            vec![RepoInfo {
                name: "web".into(),
                is_private: true,
                is_archived: false
            }]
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
        let body = r#"{"data":{"node":{"bodyHTML":"<p>Hi</p>","comments":{"totalCount":31,"nodes":[{"author":{"login":"a","avatarUrl":"https://avatars.githubusercontent.com/u/1"},"bodyHTML":"<p>c</p>","createdAt":"2026-12-01T00:00:00Z","url":"https://github.com/o/r/issues/1#issuecomment-1"},null,{"author":null,"bodyHTML":"","createdAt":"2026-12-02T00:00:00Z","url":"https://github.com/o/r/issues/1#issuecomment-2"}]}}}}"#;
        let detail = parse_detail(body).unwrap();
        assert_eq!(detail.body_html, "<p>Hi</p>");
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
              "bodyHTML":"<p>PR</p>",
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
        let body = r#"{"data":{"node":{"bodyHTML":"","commentTotal":{"totalCount":40},"timelineItems":{"filteredCount":45,"nodes":[{"__typename":"IssueComment","author":null,"bodyHTML":"<p>c</p>","createdAt":"2026-12-01T00:00:00Z","url":"c"}]},"reviewThreads":{"nodes":[]}}}}"#;
        let detail = parse_detail(body).unwrap();
        assert_eq!(detail.comment_count, 40);
        assert_eq!(detail.review_count, 5);
        assert_eq!(detail.omitted_count, 44);
        assert_eq!(detail.comments.len(), 1);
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
