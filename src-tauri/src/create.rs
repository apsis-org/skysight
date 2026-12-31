//! Creating an issue, and adding it to projects.

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::auth;
use crate::edit::{self, EditField, EditValue};
use crate::error::AppError;
use crate::github::{self, CREATED_ROW_FIELDS, GraphQlError, Item, Reply, SendError};

/// What was entered for a new issue.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NewIssue {
    /// GraphQL node ID of the repository.
    pub repository_id: String,
    pub title: String,
    /// Markdown.
    pub body: String,
    pub labels: Vec<EditValue>,
    pub assignees: Vec<EditValue>,
    pub projects: Vec<EditValue>,
}

/// An issue that was created.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CreatedIssue {
    pub number: u32,
    pub url: String,
    /// Why it could not be added to the projects, or to some of them.
    pub project_error: Option<AppError>,
}

/// What creating an issue led to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Creation {
    /// GraphQL node ID of the issue.
    pub id: String,
    pub issue: CreatedIssue,
    /// Its row in the list, to show until GitHub's search finds it. `None` if it could not be read.
    pub row: Option<Item>,
}

fn create_request(issue: &NewIssue) -> serde_json::Value {
    let ids =
        |values: &[EditValue]| -> Vec<String> { values.iter().map(|v| v.id.clone()).collect() };
    serde_json::json!({
        // The row is requested apart from the ID, so that failing to read a part of it doesn't lose the ID as well,
        // which would look as if the issue had not been created.
        "query": format!(
            "mutation ($input: CreateIssueInput!) {{ createIssue(input: $input) {{ \
             issue {{ id number url }} row: issue {{ {CREATED_ROW_FIELDS} }} }} }}"
        ),
        "variables": {
            "input": {
                "repositoryId": issue.repository_id,
                "title": issue.title,
                "body": issue.body,
                "labelIds": ids(&issue.labels),
                "assigneeIds": ids(&issue.assignees),
            },
        },
    })
}

#[derive(Debug, PartialEq, Deserialize)]
struct IssueNode {
    id: String,
    number: u32,
    url: String,
}

/// Reads the response to creating an issue, along with its row if it can be read. Errors tell whether GitHub refused it, or it may have been created anyway.
fn parse_created(body: &str) -> Result<(IssueNode, Option<Item>), AppError> {
    #[derive(Deserialize)]
    struct Payload {
        issue: Option<IssueNode>,
        /// Read separately, so that failing to read it isn't taken for a failure to create the issue.
        row: Option<serde_json::Value>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Data {
        create_issue: Option<Payload>,
    }
    #[derive(Deserialize)]
    struct Response {
        data: Option<Data>,
        #[serde(default)]
        errors: Vec<GraphQlError>,
    }
    let response: Response = serde_json::from_str(body)
        .map_err(|e| AppError::MaybeCreated(format!("Cannot read the response: {e}")))?;
    if let Some((issue, row)) = response
        .data
        .and_then(|data| data.create_issue)
        .and_then(|payload| Some((payload.issue?, payload.row)))
    {
        return Ok((issue, row.and_then(github::parse_row)));
    }
    Err(match response.errors.into_iter().next() {
        // Refusals have a type (e.g. `FORBIDDEN`). Failures inside GitHub, such as timeouts, don't.
        Some(error) if error.kind.is_some() => AppError::CreateIssue(error.message),
        Some(error) => AppError::MaybeCreated(error.message),
        None => AppError::MaybeCreated("The response has no issue".into()),
    })
}

fn create_error(error: SendError) -> AppError {
    match error {
        SendError::NotSent(message) => {
            AppError::CreateIssue(format!("Cannot connect to GitHub ({message})"))
        }
        SendError::Interrupted(message) => AppError::MaybeCreated(message),
        SendError::Status(status, _) if status.is_server_error() => {
            AppError::MaybeCreated(format!("GitHub returned {status}"))
        }
        SendError::Status(status, text) => {
            AppError::CreateIssue(format!("GitHub returned {status}: {text}"))
        }
        // Not carried out, so it is safe to retry with another token.
        SendError::Unauthorized => error.into(),
    }
}

/// Turns failures other than those with their own instructions into a plain reason.
fn project_error(error: AppError) -> AppError {
    match error {
        AppError::GhNotFound
        | AppError::NotLoggedIn(_)
        | AppError::MissingProjectScope
        | AppError::Edit(_) => error,
        other => AppError::Edit(other.to_string()),
    }
}

/// Creates an issue with its labels and assignees, then adds it to the projects.
/// The two requests are retried separately when the token has to be replaced, so the issue is never created twice.
pub async fn create<G, GFut, S, SFut>(
    issue: &NewIssue,
    get_token: G,
    invalidate_token: impl Fn() -> Result<(), AppError>,
    send: S,
) -> Result<Creation, AppError>
where
    G: Fn() -> GFut,
    GFut: Future<Output = Result<String, AppError>>,
    S: Fn(String, serde_json::Value) -> SFut,
    SFut: Future<Output = Result<Reply, SendError>>,
{
    let request = create_request(issue);
    let (node, row) = auth::with_token(&get_token, &invalidate_token, |token| {
        let sending = send(token, request.clone());
        async move { parse_created(&sending.await.map_err(create_error)?.body) }
    })
    .await?;

    // The projects it was added to, and why it could not be added to the others.
    let (added, error) = match edit::project_request(&node.id, &issue.projects, &[]) {
        Some(request) => auth::with_token(&get_token, &invalidate_token, |token| {
            let sending = send(token, request.clone());
            async move {
                let body = sending.await?.body;
                match edit::check_saved(&body, EditField::Project) {
                    Ok(()) => Ok((issue.projects.iter().collect(), None)),
                    Err(error) => match edit::added_projects(&body, &issue.projects) {
                        added if added.is_empty() => Err(error),
                        added => Ok((added, Some(error))),
                    },
                }
            }
        })
        .await
        .unwrap_or_else(|error| (Vec::new(), Some(error))),
        None => (Vec::new(), None),
    };
    let row = row.map(|row| Item {
        labels: issue.labels.iter().map(Into::into).collect(),
        assignees: issue.assignees.iter().map(Into::into).collect(),
        projects: added.into_iter().map(Into::into).collect(),
        ..row
    });
    Ok(Creation {
        id: node.id,
        issue: CreatedIssue {
            number: node.number,
            url: node.url,
            project_error: error.map(project_error),
        },
        row,
    })
}

#[cfg(test)]
mod tests {
    use std::cell::{Cell, RefCell};

    use reqwest::StatusCode;
    use serde_json::json;

    use super::*;
    use crate::github::{Label, Person, Project};

    const CREATED: &str = r#"{"data":{"createIssue":{"issue":{"id":"I1","number":7,"url":"https://github.com/o/r/issues/7"}}}}"#;
    const ADDED: &str = r#"{"data":{"add0":{"clientMutationId":null}}}"#;
    const NO_SCOPE: &str =
        r#"{"data":null,"errors":[{"type":"INSUFFICIENT_SCOPES","message":"Your token"}]}"#;

    fn value(id: &str) -> EditValue {
        EditValue {
            id: id.into(),
            name: id.into(),
            color: None,
            avatar_url: None,
            url: None,
        }
    }

    fn issue(projects: &[&str]) -> NewIssue {
        NewIssue {
            repository_id: "R".into(),
            title: "Title".into(),
            body: "Body".into(),
            labels: vec![value("L")],
            assignees: vec![value("U")],
            projects: projects.iter().map(|id| value(id)).collect(),
        }
    }

    fn reply(body: &str) -> Result<Reply, SendError> {
        Ok(Reply {
            body: body.into(),
            scopes: None,
        })
    }

    struct Run {
        result: Result<Creation, AppError>,
        /// Token and body of each request.
        sent: Vec<(String, serde_json::Value)>,
    }

    impl Run {
        /// What each request does and the token it used.
        fn steps(&self) -> Vec<(&str, &str)> {
            self.sent
                .iter()
                .map(|(token, body)| {
                    let creates = body["query"].as_str().unwrap().contains("createIssue");
                    (if creates { "create" } else { "add" }, token.as_str())
                })
                .collect()
        }
    }

    /// Creates an issue, answering the requests with `replies` in order. Tokens are `t0`, then `t1` once discarded, and so on.
    fn run(issue: &NewIssue, replies: Vec<Result<Reply, SendError>>) -> Run {
        let generation = Cell::new(0);
        let replies = RefCell::new(replies.into_iter());
        let sent = RefCell::new(Vec::new());
        let result = futures::executor::block_on(create(
            issue,
            || std::future::ready(Ok(format!("t{}", generation.get()))),
            || {
                generation.set(generation.get() + 1);
                Ok(())
            },
            |token, body| {
                sent.borrow_mut().push((token, body));
                std::future::ready(replies.borrow_mut().next().expect("unexpected request"))
            },
        ));
        Run {
            result,
            sent: sent.into_inner(),
        }
    }

    fn created(project_error: Option<AppError>) -> Result<Creation, AppError> {
        Ok(Creation {
            id: "I1".into(),
            issue: CreatedIssue {
                number: 7,
                url: "https://github.com/o/r/issues/7".into(),
                project_error,
            },
            row: None,
        })
    }

    /// Response to creating an issue, with this as its row.
    fn created_with_row(row: serde_json::Value) -> serde_json::Value {
        let mut response: serde_json::Value = serde_json::from_str(CREATED).unwrap();
        response["data"]["createIssue"]["row"] = row;
        response
    }

    fn row_node() -> serde_json::Value {
        json!({
            "__typename": "Issue",
            "id": "I1",
            "number": 7,
            "title": "Title",
            "url": "https://github.com/o/r/issues/7",
            "state": "OPEN",
            "createdAt": "2026-12-31T00:00:00Z",
            "updatedAt": "2026-12-31T00:00:00Z",
            "repository": { "nameWithOwner": "o/r" },
            "author": { "login": "me", "avatarUrl": "https://avatars/me" },
            "labels": { "nodes": [] },
            "comments": { "totalCount": 0 },
            "assignees": { "nodes": [] },
            "milestone": null,
            "viewerCanLabel": true,
            "viewerCanAssign": true,
        })
    }

    #[test]
    fn returns_the_row_with_what_was_entered() {
        let mut issue = issue(&["P"]);
        issue.labels[0].color = Some("d73a4a".into());
        issue.assignees[0].avatar_url = Some("https://avatars/U".into());
        issue.projects[0].url = Some("https://github.com/orgs/o/projects/1".into());
        let response = created_with_row(row_node()).to_string();

        let creation = run(&issue, vec![reply(&response), reply(ADDED)])
            .result
            .unwrap();
        let row = creation.row.unwrap();
        assert_eq!((row.id.as_str(), row.number), ("I1", 7));
        assert_eq!(row.repository, "o/r");
        assert_eq!(row.author.unwrap().login, "me");
        assert_eq!(row.updated_at, "2026-12-31T00:00:00Z");
        assert!(row.can_label && row.can_assign && !row.is_pull_request);
        assert_eq!(
            row.labels,
            [Label {
                name: "L".into(),
                color: "d73a4a".into()
            }]
        );
        assert_eq!(
            row.assignees,
            [Person {
                login: "U".into(),
                avatar_url: Some("https://avatars/U".into())
            }]
        );
        assert_eq!(
            row.projects,
            [Project {
                title: "P".into(),
                url: "https://github.com/orgs/o/projects/1".into()
            }]
        );

        // Not in the project if adding it failed.
        let offline = Err(SendError::NotSent("offline".into()));
        let creation = run(&issue, vec![reply(&response), offline]).result.unwrap();
        assert!(creation.issue.project_error.is_some());
        let row = creation.row.unwrap();
        assert!(row.projects.is_empty());
        assert_eq!(row.labels.len(), 1);
    }

    #[test]
    fn the_row_has_only_the_projects_it_was_added_to() {
        let response = created_with_row(row_node()).to_string();
        let partial = r#"{"data":{"add0":null,"add1":{"clientMutationId":null}},"errors":[{"type":"FORBIDDEN","path":["add0"],"message":"No"}]}"#;
        let run = run(&issue(&["P", "Q"]), vec![reply(&response), reply(partial)]);
        assert_eq!(run.steps(), [("create", "t0"), ("add", "t0")]);
        let creation = run.result.unwrap();
        assert_eq!(
            creation.issue.project_error,
            Some(AppError::Edit("No".into()))
        );
        let projects = creation.row.unwrap().projects;
        let titles: Vec<_> = projects.iter().map(|p| p.title.as_str()).collect();
        assert_eq!(titles, ["Q"]);
    }

    #[test]
    fn failing_to_read_the_row_still_reports_the_issue() {
        let mut refused = created_with_row(json!(null));
        refused["errors"] = json!([{
            "type": "FORBIDDEN",
            "path": ["createIssue", "row", "repository"],
            "message": "Resource not accessible",
        }]);
        let mut without_repository = row_node();
        without_repository["repository"] = json!(null);
        let mut misshapen = row_node();
        misshapen["labels"] = json!("none");
        let responses = [
            refused,
            created_with_row(without_repository),
            created_with_row(misshapen),
            created_with_row(json!("I1")),
        ];
        for response in responses {
            let run = run(
                &issue(&["P"]),
                vec![reply(&response.to_string()), reply(ADDED)],
            );
            assert_eq!(run.result, created(None), "{response}");
            assert_eq!(run.steps(), [("create", "t0"), ("add", "t0")]);
        }
    }

    #[test]
    fn creates_with_labels_and_assignees_then_adds_to_projects() {
        let run = run(&issue(&["P"]), vec![reply(CREATED), reply(ADDED)]);
        assert_eq!(run.result, created(None));
        assert_eq!(run.steps(), [("create", "t0"), ("add", "t0")]);
        assert_eq!(
            run.sent[0].1["variables"]["input"],
            serde_json::json!({
                "repositoryId": "R",
                "title": "Title",
                "body": "Body",
                "labelIds": ["L"],
                "assigneeIds": ["U"],
            })
        );
        assert_eq!(
            run.sent[1].1["variables"],
            serde_json::json!({ "id": "I1", "add0": "P" })
        );
    }

    #[test]
    fn sends_nothing_more_without_projects() {
        let run = run(&issue(&[]), vec![reply(CREATED)]);
        assert_eq!(run.result, created(None));
        assert_eq!(run.steps(), [("create", "t0")]);
    }

    #[test]
    fn retrying_projects_does_not_create_the_issue_again() {
        // The scope was granted after the app got its token.
        let recovered = run(
            &issue(&["P"]),
            vec![reply(CREATED), reply(NO_SCOPE), reply(ADDED)],
        );
        assert_eq!(recovered.result, created(None));
        assert_eq!(
            recovered.steps(),
            [("create", "t0"), ("add", "t0"), ("add", "t1")]
        );

        let missing = run(
            &issue(&["P"]),
            vec![reply(CREATED), reply(NO_SCOPE), reply(NO_SCOPE)],
        );
        assert_eq!(missing.result, created(Some(AppError::MissingProjectScope)));
        assert_eq!(
            missing.steps(),
            [("create", "t0"), ("add", "t0"), ("add", "t1")]
        );

        let expired = run(
            &issue(&["P"]),
            vec![reply(CREATED), Err(SendError::Unauthorized), reply(ADDED)],
        );
        assert_eq!(expired.result, created(None));
        assert_eq!(
            expired.steps(),
            [("create", "t0"), ("add", "t0"), ("add", "t1")]
        );
    }

    #[test]
    fn an_expired_token_is_replaced_before_creating() {
        let run = run(
            &issue(&[]),
            vec![Err(SendError::Unauthorized), reply(CREATED)],
        );
        assert_eq!(run.result, created(None));
        assert_eq!(run.steps(), [("create", "t0"), ("create", "t1")]);
    }

    #[test]
    fn failing_to_add_to_projects_still_reports_the_issue() {
        let refused = r#"{"data":{"add0":null},"errors":[{"type":"FORBIDDEN","message":"No"}]}"#;
        assert_eq!(
            run(&issue(&["P"]), vec![reply(CREATED), reply(refused)]).result,
            created(Some(AppError::Edit("No".into())))
        );
        let offline = Err(SendError::NotSent("offline".into()));
        assert_eq!(
            run(&issue(&["P"]), vec![reply(CREATED), offline]).result,
            created(Some(AppError::Edit(
                "Cannot connect to GitHub: offline".into()
            )))
        );
    }

    #[test]
    fn tells_refusals_from_unknown_outcomes() {
        // Each is sent only once: retrying could create the issue twice.
        let fail = |reply| run(&issue(&["P"]), vec![reply]).result.unwrap_err();
        let refused = [
            reply(
                r#"{"data":{"createIssue":null},"errors":[{"type":"FORBIDDEN","message":"No"}]}"#,
            ),
            Err(SendError::Status(StatusCode::FORBIDDEN, "limit".into())),
            Err(SendError::NotSent("offline".into())),
        ];
        for reply in refused {
            let error = fail(reply);
            assert!(matches!(error, AppError::CreateIssue(_)), "{error:?}");
        }
        let unknown = [
            Err(SendError::Interrupted("timed out".into())),
            Err(SendError::Status(StatusCode::BAD_GATEWAY, String::new())),
            reply("<html>"),
            reply(r#"{"data":{"createIssue":{"issue":null}}}"#),
            reply(r#"{"data":null,"errors":[{"message":"Something went wrong"}]}"#),
        ];
        for reply in unknown {
            let error = fail(reply);
            assert!(matches!(error, AppError::MaybeCreated(_)), "{error:?}");
        }
    }
}
