//! Commenting on, merging, closing and reopening a PR, and what this shares with acting on an issue (`issue_action`).

use std::time::Duration;

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::auth;
use crate::error::AppError;
use crate::github::{
    self, COMMENT_FIELDS, Comment, CommentNode, GraphQlError, ItemStatus, MergeMethod, PrStatus,
    Reply, SendError,
};

/// What to do with a PR.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PrAction {
    /// `body` is Markdown.
    Comment {
        body: String,
    },
    /// `head_oid` is the latest commit shown to the user. GitHub refuses to merge if others were pushed since.
    Merge {
        method: MergeMethod,
        head_oid: String,
    },
    Close,
    Reopen,
}

/// What GitHub returned for an action that was done.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PrActionResult {
    /// The PR afterwards. `None` if it could not be read.
    pub status: Option<PrStatus>,
    /// The comment that was posted. `None` for other actions, or if it could not be read.
    pub comment: Option<Comment>,
}

/// Waits before each time the issue / PR is read again, when the reply doesn't tell whether it changed.
pub const CONFIRM_AFTER: [Duration; 2] = [Duration::from_secs(1), Duration::from_secs(3)];

/// Something to do with an issue or a PR.
pub trait Action {
    type Status: ItemStatus;

    /// The state once this is done. `None` if it doesn't change the state, which only a comment doesn't.
    fn wanted_state(&self) -> Option<&'static str>;

    /// `id` is the GraphQL node ID of the issue / PR.
    fn mutation(&self, id: &str) -> Mutation;
}

/// A GraphQL mutation that carries out an action.
pub struct Mutation {
    pub name: &'static str,
    pub input_type: &'static str,
    /// Field of the reply with the issue / PR.
    pub item: &'static str,
    /// Whether the reply has the comment that was posted.
    pub returns_comment: bool,
    pub input: serde_json::Value,
}

impl Mutation {
    pub fn comment(id: &str, body: &str) -> Self {
        Mutation {
            name: "addComment",
            input_type: "AddCommentInput",
            item: "subject",
            returns_comment: true,
            input: serde_json::json!({ "subjectId": id, "body": body }),
        }
    }

    fn request<S: ItemStatus>(&self) -> serde_json::Value {
        let Mutation {
            name,
            input_type,
            item,
            ..
        } = self;
        let (item_type, fields) = (S::TYPE, S::FIELDS);
        let comment = if self.returns_comment {
            format!("comment: commentEdge {{ node {{ {COMMENT_FIELDS} }} }}")
        } else {
            String::new()
        };
        serde_json::json!({
            "query": format!(
                "mutation ($input: {input_type}!) {{ done: {name}(input: $input) {{ \
                 item: {item} {{ ... on {item_type} {{ {fields} }} }} {comment} }} }}"
            ),
            "variables": { "input": self.input },
        })
    }
}

impl Action for PrAction {
    type Status = PrStatus;

    fn wanted_state(&self) -> Option<&'static str> {
        match self {
            PrAction::Comment { .. } => None,
            PrAction::Merge { .. } => Some("MERGED"),
            PrAction::Close => Some("CLOSED"),
            PrAction::Reopen => Some("OPEN"),
        }
    }

    fn mutation(&self, id: &str) -> Mutation {
        let (name, input_type, input) = match self {
            PrAction::Comment { body } => return Mutation::comment(id, body),
            PrAction::Merge { method, head_oid } => (
                "mergePullRequest",
                "MergePullRequestInput",
                serde_json::json!({
                    "pullRequestId": id, "mergeMethod": method, "expectedHeadOid": head_oid,
                }),
            ),
            PrAction::Close => (
                "closePullRequest",
                "ClosePullRequestInput",
                serde_json::json!({ "pullRequestId": id }),
            ),
            PrAction::Reopen => (
                "reopenPullRequest",
                "ReopenPullRequestInput",
                serde_json::json!({ "pullRequestId": id }),
            ),
        };
        Mutation {
            name,
            input_type,
            item: "pullRequest",
            returns_comment: false,
            input,
        }
    }
}

/// What GitHub returned for an action that was done.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Done<S> {
    /// The issue / PR afterwards. `None` if it could not be read.
    pub status: Option<S>,
    /// The comment that was posted. `None` for other actions, or if it could not be read.
    pub comment: Option<Comment>,
}

impl From<Done<PrStatus>> for PrActionResult {
    fn from(Done { status, comment }: Done<PrStatus>) -> Self {
        PrActionResult { status, comment }
    }
}

/// Reads the reply to an action. Errors tell whether GitHub refused it (`ActionRefused`), or it may have been done anyway
/// (`OutcomeUnknown`).
fn parse_done<S: ItemStatus>(body: &str) -> Result<Done<S>, AppError> {
    /// Its fields are read separately, so that failing to read them isn't taken for a failed action.
    #[derive(Deserialize)]
    struct Payload {
        item: Option<serde_json::Value>,
        comment: Option<serde_json::Value>,
    }
    #[derive(Deserialize)]
    struct CommentEdge {
        node: Option<CommentNode>,
    }
    #[derive(Deserialize)]
    struct Data {
        done: Option<Payload>,
    }
    #[derive(Deserialize)]
    struct Response {
        data: Option<Data>,
        #[serde(default)]
        errors: Vec<GraphQlError>,
    }
    let response: Response = serde_json::from_str(body)
        .map_err(|e| AppError::OutcomeUnknown(format!("Cannot read the response: {e}")))?;
    // Checked before the errors, which may be only about reading the issue / PR afterwards.
    if let Some(done) = response.data.and_then(|data| data.done) {
        return Ok(Done {
            status: done
                .item
                .and_then(|item| serde_json::from_value::<S::Node>(item).ok())
                .map(Into::into),
            comment: done
                .comment
                .and_then(|edge| serde_json::from_value::<CommentEdge>(edge).ok()?.node)
                .map(Comment::from),
        });
    }
    Err(no_result_error(response.errors))
}

/// Why a reply has no result, given the errors in it.
pub fn no_result_error(errors: Vec<GraphQlError>) -> AppError {
    match errors.into_iter().next() {
        // Refusals have a type (e.g. `UNPROCESSABLE`). Failures inside GitHub, such as timeouts, don't.
        Some(error) if error.kind.is_some() => AppError::ActionRefused(error.message),
        Some(error) => AppError::OutcomeUnknown(error.message),
        None => AppError::OutcomeUnknown("The response has no result".into()),
    }
}

/// Why sending a change got no usable response: GitHub refused it or wasn't reached (`ActionRefused`), or it may have been
/// done anyway (`OutcomeUnknown`).
pub fn action_error(error: SendError) -> AppError {
    match error {
        SendError::NotSent(message) => {
            AppError::ActionRefused(format!("Cannot connect to GitHub ({message})"))
        }
        SendError::Interrupted(message) => AppError::OutcomeUnknown(message),
        SendError::Status(status, _) if status.is_server_error() => {
            AppError::OutcomeUnknown(format!("GitHub returned {status}"))
        }
        SendError::Status(status, text) => {
            AppError::ActionRefused(format!("GitHub returned {status}: {text}"))
        }
        // Not carried out, so it is safe to retry with another token.
        SendError::Unauthorized => error.into(),
    }
}

/// Runs an action on the issue / PR `id` (GraphQL node ID) and returns what it changed.
/// The action is sent only once. If the reply doesn't tell whether it was done, the state read afterwards decides; a
/// comment doesn't change the state, so that is reported as `MaybeCommented`. `Unchanged` if the state still hasn't changed.
pub async fn run<A, G, GFut, S, SFut, W, WFut>(
    id: &str,
    action: &A,
    get_token: G,
    invalidate_token: impl Fn() -> Result<(), AppError>,
    send: S,
    wait: W,
) -> Result<Done<A::Status>, AppError>
where
    A: Action,
    G: Fn() -> GFut,
    GFut: Future<Output = Result<String, AppError>>,
    S: Fn(String, serde_json::Value) -> SFut,
    SFut: Future<Output = Result<Reply, SendError>>,
    W: Fn(Duration) -> WFut,
    WFut: Future<Output = ()>,
{
    let request = action.mutation(id).request::<A::Status>();
    let done = auth::with_token(&get_token, &invalidate_token, |token| {
        let sending = send(token, request.clone());
        async move { parse_done(&sending.await.map_err(action_error)?.body) }
    })
    .await;

    let Some(wanted) = action.wanted_state() else {
        return done.map_err(|error| match error {
            AppError::OutcomeUnknown(message) => AppError::MaybeCommented(message),
            error => error,
        });
    };
    let reason = match done {
        Ok(done) if done.status.as_ref().is_some_and(|s| s.state() == wanted) => return Ok(done),
        Ok(_) => "The response doesn't show the change".to_string(),
        Err(AppError::OutcomeUnknown(message)) => message,
        Err(error) => return Err(error),
    };

    let mut state = None;
    for delay in CONFIRM_AFTER {
        wait(delay).await;
        let read = auth::with_token(&get_token, &invalidate_token, |token| {
            let sending = send(token, github::status_request::<A::Status>(id));
            async move { github::parse_status::<A::Status>(&sending.await?.body) }
        })
        .await;
        match read {
            Ok(status) if status.state() == wanted => {
                return Ok(Done {
                    status: Some(status),
                    comment: None,
                });
            }
            Ok(status) => state = Some(status.state().to_lowercase()),
            // Don't rely on what was read earlier.
            Err(_) => state = None,
        }
    }
    Err(match state {
        Some(state) => AppError::Unchanged(format!(
            "The {} is still {state}. ({reason})",
            A::Status::NOUN
        )),
        None => AppError::OutcomeUnknown(reason),
    })
}

#[cfg(test)]
pub mod tests {
    use std::cell::{Cell, RefCell};

    use reqwest::StatusCode;
    use serde_json::json;

    use super::*;
    use crate::github::tests::{pr_node, pr_status_body};

    fn merge() -> PrAction {
        PrAction::Merge {
            method: MergeMethod::Squash,
            head_oid: "abc".into(),
        }
    }

    fn comment() -> PrAction {
        PrAction::Comment { body: "Hi".into() }
    }

    pub fn reply(body: impl Into<String>) -> Result<Reply, SendError> {
        Ok(Reply {
            body: body.into(),
            scopes: None,
        })
    }

    /// Reply to an action that was done, after which the PR has this state.
    fn done(state: &str) -> Result<Reply, SendError> {
        let pr = pr_node(json!({ "state": state }));
        reply(json!({ "data": { "done": { "item": pr } } }).to_string())
    }

    /// Reply to reading the PR again.
    fn read(state: &str) -> Result<Reply, SendError> {
        reply(pr_status_body(json!({ "state": state })))
    }

    pub fn interrupted() -> Result<Reply, SendError> {
        Err(SendError::Interrupted("timed out".into()))
    }

    pub struct Run<S> {
        pub result: Result<Done<S>, AppError>,
        /// Token and body of each request.
        pub sent: Vec<(String, serde_json::Value)>,
    }

    impl<S: ItemStatus> Run<S> {
        /// What each request does and the token it used.
        pub fn steps(&self) -> Vec<(&str, &str)> {
            self.sent
                .iter()
                .map(|(token, body)| {
                    let acts = body["query"].as_str().unwrap().starts_with("mutation");
                    (if acts { "act" } else { "read" }, token.as_str())
                })
                .collect()
        }

        pub fn state(&self) -> &str {
            let done = self.result.as_ref().ok().unwrap();
            done.status.as_ref().unwrap().state()
        }
    }

    /// Runs an action, answering the requests with `replies` in order. Tokens are `t0`, then `t1` once discarded, and so on.
    pub fn run_with<A: Action>(
        action: &A,
        replies: Vec<Result<Reply, SendError>>,
    ) -> Run<A::Status> {
        let generation = Cell::new(0);
        let replies = RefCell::new(replies.into_iter());
        let sent = RefCell::new(Vec::new());
        let result = futures::executor::block_on(run(
            "ID",
            action,
            || std::future::ready(Ok(format!("t{}", generation.get()))),
            || {
                generation.set(generation.get() + 1);
                Ok(())
            },
            |token, body| {
                sent.borrow_mut().push((token, body));
                std::future::ready(replies.borrow_mut().next().expect("unexpected request"))
            },
            |_| std::future::ready(()),
        ));
        assert!(replies.borrow_mut().next().is_none(), "a reply is left");
        Run {
            result,
            sent: sent.into_inner(),
        }
    }

    #[test]
    fn sends_each_action() {
        let cases = [
            (
                comment(),
                "addComment",
                "OPEN",
                json!({ "subjectId": "ID", "body": "Hi" }),
            ),
            (
                merge(),
                "mergePullRequest",
                "MERGED",
                // The commit that was shown, so that one pushed later is not merged.
                json!({ "pullRequestId": "ID", "mergeMethod": "SQUASH", "expectedHeadOid": "abc" }),
            ),
            (
                PrAction::Close,
                "closePullRequest",
                "CLOSED",
                json!({ "pullRequestId": "ID" }),
            ),
            (
                PrAction::Reopen,
                "reopenPullRequest",
                "OPEN",
                json!({ "pullRequestId": "ID" }),
            ),
        ];
        for (action, mutation, state, input) in cases {
            let run = run_with(&action, vec![done(state)]);
            assert_eq!(run.state(), state);
            assert_eq!(run.steps(), [("act", "t0")]);
            let (_, body) = &run.sent[0];
            assert!(body["query"].as_str().unwrap().contains(mutation));
            assert_eq!(body["variables"]["input"], input);
        }
    }

    #[test]
    fn an_expired_token_is_replaced() {
        let run = run_with(&merge(), vec![Err(SendError::Unauthorized), done("MERGED")]);
        assert_eq!(run.state(), "MERGED");
        assert_eq!(run.steps(), [("act", "t0"), ("act", "t1")]);
    }

    #[test]
    fn reports_why_it_was_refused() {
        let refused = || {
            reply(
                r#"{"data":{"done":null},"errors":[{"type":"UNPROCESSABLE","message":"Head branch was modified"}]}"#,
            )
        };
        for action in [comment(), merge(), PrAction::Close, PrAction::Reopen] {
            let run = run_with(&action, vec![refused()]);
            assert_eq!(
                run.result,
                Err(AppError::ActionRefused("Head branch was modified".into()))
            );
            assert!(!run.result.unwrap_err().may_have_changed_item());
        }
        for reply in [
            Err(SendError::NotSent("offline".into())),
            Err(SendError::Status(StatusCode::FORBIDDEN, "limit".into())),
        ] {
            let error = run_with(&merge(), vec![reply]).result.unwrap_err();
            assert!(matches!(error, AppError::ActionRefused(_)), "{error:?}");
        }
    }

    #[test]
    fn a_comment_with_an_unknown_outcome_is_not_sent_again() {
        let unknown = [
            interrupted(),
            Err(SendError::Status(StatusCode::BAD_GATEWAY, String::new())),
            reply("<html>"),
            reply(r#"{"data":null,"errors":[{"message":"Something went wrong"}]}"#),
        ];
        for reply in unknown {
            let run = run_with(&comment(), vec![reply]);
            let error = run.result.as_ref().unwrap_err();
            assert!(matches!(error, AppError::MaybeCommented(_)), "{error:?}");
            assert!(error.may_have_changed_item());
            assert_eq!(run.steps(), [("act", "t0")]);
        }
    }

    #[test]
    fn a_posted_comment_succeeds_even_if_the_pr_cannot_be_read() {
        let body =
            r#"{"data":{"done":{"item":null}},"errors":[{"type":"FORBIDDEN","message":"No"}]}"#;
        assert_eq!(
            run_with(&comment(), vec![reply(body)]).result,
            Ok(Done {
                status: None,
                comment: None
            })
        );
    }

    #[test]
    fn returns_the_posted_comment() {
        let node = json!({
            "author": { "login": "me", "avatarUrl": "https://a/me" },
            "bodyHTML": "<p>Hi</p>", "createdAt": "2026-12-02T00:00:00Z", "url": "c1",
        });
        let post = |edge: serde_json::Value| {
            let done = json!({ "item": pr_node(json!({})), "comment": edge });
            run_with(
                &comment(),
                vec![reply(json!({ "data": { "done": done } }).to_string())],
            )
        };
        let run = post(json!({ "node": node }));
        let query = run.sent[0].1["query"].as_str().unwrap();
        assert!(query.contains("commentEdge"), "{query}");
        let posted = run.result.unwrap().comment.unwrap();
        assert_eq!(
            (posted.body_html.as_str(), posted.url.as_str()),
            ("<p>Hi</p>", "c1")
        );

        // Posted all the same, even if it can't be read.
        for unreadable in [json!(null), json!({ "node": null }), json!({ "node": {} })] {
            let done = post(unreadable).result.unwrap();
            assert!(done.status.is_some() && done.comment.is_none());
        }
    }

    #[test]
    fn the_state_decides_when_the_outcome_is_unknown() {
        for (action, state) in [
            (merge(), "MERGED"),
            (PrAction::Close, "CLOSED"),
            (PrAction::Reopen, "OPEN"),
        ] {
            let run = run_with(&action, vec![interrupted(), read(state)]);
            assert_eq!(run.state(), state);
            assert_eq!(run.steps(), [("act", "t0"), ("read", "t0")]);
        }
        // GitHub may still be working on it, or may have replied before the change shows.
        let late = run_with(&merge(), vec![interrupted(), read("OPEN"), read("MERGED")]);
        assert_eq!(late.state(), "MERGED");
        let stale = run_with(&merge(), vec![done("OPEN"), read("MERGED")]);
        assert_eq!(stale.state(), "MERGED");

        let undone = run_with(&merge(), vec![interrupted(), read("OPEN"), read("OPEN")]);
        assert_eq!(
            undone.result,
            Err(AppError::Unchanged(
                "The PR is still open. (timed out)".into()
            ))
        );
        let unreadable = run_with(&merge(), vec![interrupted(), read("OPEN"), interrupted()]);
        assert_eq!(
            unreadable.result,
            Err(AppError::OutcomeUnknown("timed out".into()))
        );
        for run in [undone, unreadable] {
            assert!(run.result.unwrap_err().may_have_changed_item());
        }
    }
}
