//! Commenting on, closing and reopening an issue. Sent the same way as actions on a PR (`pr_action::run`).

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::github::{Comment, IssueStatus};
use crate::pr_action::{Action, Done, Mutation};

/// Why an issue is closed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CloseReason {
    Completed,
    NotPlanned,
    Duplicate {
        /// The issue it duplicates (GraphQL node ID).
        of: String,
    },
}

/// What to do with an issue.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum IssueAction {
    /// `body` is Markdown.
    Comment {
        body: String,
    },
    Close {
        reason: CloseReason,
    },
    Reopen,
}

/// What GitHub returned for an action that was done.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct IssueActionResult {
    /// The issue afterwards. `None` if it could not be read.
    pub status: Option<IssueStatus>,
    /// The comment that was posted. `None` for other actions, or if it could not be read.
    pub comment: Option<Comment>,
}

impl From<Done<IssueStatus>> for IssueActionResult {
    fn from(Done { status, comment }: Done<IssueStatus>) -> Self {
        IssueActionResult { status, comment }
    }
}

impl Action for IssueAction {
    type Status = IssueStatus;

    fn wanted_state(&self) -> Option<&'static str> {
        match self {
            IssueAction::Comment { .. } => None,
            IssueAction::Close { .. } => Some("CLOSED"),
            IssueAction::Reopen => Some("OPEN"),
        }
    }

    fn mutation(&self, id: &str) -> Mutation {
        let (name, input_type, input) = match self {
            IssueAction::Comment { body } => return Mutation::comment(id, body),
            IssueAction::Close { reason } => (
                "closeIssue",
                "CloseIssueInput",
                match reason {
                    CloseReason::Completed => {
                        serde_json::json!({ "issueId": id, "stateReason": "COMPLETED" })
                    }
                    CloseReason::NotPlanned => {
                        serde_json::json!({ "issueId": id, "stateReason": "NOT_PLANNED" })
                    }
                    CloseReason::Duplicate { of } => serde_json::json!({
                        "issueId": id, "stateReason": "DUPLICATE", "duplicateIssueId": of,
                    }),
                },
            ),
            IssueAction::Reopen => (
                "reopenIssue",
                "ReopenIssueInput",
                serde_json::json!({ "issueId": id }),
            ),
        };
        Mutation {
            name,
            input_type,
            item: "issue",
            returns_comment: false,
            input,
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::error::AppError;
    use crate::github::tests::issue_node;
    use crate::github::{Reply, SendError};
    use crate::pr_action::tests::{interrupted, reply, run_with};

    fn comment() -> IssueAction {
        IssueAction::Comment { body: "Hi".into() }
    }

    fn close(reason: CloseReason) -> IssueAction {
        IssueAction::Close { reason }
    }

    /// Reply to an action that was done, after which the issue is like this.
    fn done(state: &str, reason: Option<&str>) -> Result<Reply, SendError> {
        let issue = issue_node(json!({ "state": state, "stateReason": reason }));
        reply(json!({ "data": { "done": { "item": issue } } }).to_string())
    }

    /// Reply to reading the issue again.
    fn read(state: &str, reason: Option<&str>) -> Result<Reply, SendError> {
        let issue = issue_node(json!({ "state": state, "stateReason": reason }));
        reply(json!({ "data": { "node": issue } }).to_string())
    }

    #[test]
    fn sends_each_action() {
        let duplicate = CloseReason::Duplicate { of: "OTHER".into() };
        let cases = [
            (
                comment(),
                "addComment",
                "OPEN",
                json!({ "subjectId": "ID", "body": "Hi" }),
            ),
            (
                close(CloseReason::Completed),
                "closeIssue",
                "CLOSED",
                json!({ "issueId": "ID", "stateReason": "COMPLETED" }),
            ),
            (
                close(CloseReason::NotPlanned),
                "closeIssue",
                "CLOSED",
                json!({ "issueId": "ID", "stateReason": "NOT_PLANNED" }),
            ),
            (
                close(duplicate),
                "closeIssue",
                "CLOSED",
                json!({ "issueId": "ID", "stateReason": "DUPLICATE", "duplicateIssueId": "OTHER" }),
            ),
            (
                IssueAction::Reopen,
                "reopenIssue",
                "OPEN",
                json!({ "issueId": "ID" }),
            ),
        ];
        for (action, mutation, state, input) in cases {
            let run = run_with(&action, vec![done(state, None)]);
            assert_eq!(run.state(), state);
            assert_eq!(run.steps(), [("act", "t0")]);
            let (_, body) = &run.sent[0];
            let query = body["query"].as_str().unwrap();
            assert!(
                query.contains(mutation) && query.contains("... on Issue {"),
                "{query}"
            );
            assert_eq!(body["variables"]["input"], input);
        }
    }

    #[test]
    fn a_comment_with_an_unknown_outcome_is_not_sent_again() {
        let run = run_with(&comment(), vec![interrupted()]);
        assert_eq!(run.steps(), [("act", "t0")]);
        assert_eq!(
            run.result,
            Err(AppError::MaybeCommented("timed out".into()))
        );
    }

    #[test]
    fn the_state_decides_when_the_outcome_is_unknown() {
        // Closed is what counts. The reason is the actual one, even if someone else closed it.
        let run = run_with(
            &close(CloseReason::Completed),
            vec![interrupted(), read("CLOSED", Some("NOT_PLANNED"))],
        );
        assert_eq!(run.steps(), [("act", "t0"), ("read", "t0")]);
        let status = run.result.unwrap().status.unwrap();
        assert_eq!(status.state_reason.as_deref(), Some("NOT_PLANNED"));

        let reopened = run_with(
            &IssueAction::Reopen,
            vec![interrupted(), read("OPEN", Some("REOPENED"))],
        );
        assert_eq!(reopened.state(), "OPEN");

        let open = || read("OPEN", None);
        let undone = run_with(
            &close(CloseReason::Completed),
            vec![interrupted(), open(), open()],
        );
        assert_eq!(
            undone.result,
            Err(AppError::Unchanged(
                "The issue is still open. (timed out)".into()
            ))
        );
        let unreadable = run_with(
            &close(CloseReason::Completed),
            vec![interrupted(), interrupted(), interrupted()],
        );
        assert_eq!(
            unreadable.result,
            Err(AppError::OutcomeUnknown("timed out".into()))
        );
    }
}
