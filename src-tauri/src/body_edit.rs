//! Editing the body of an issue or a PR.
//!
//! GitHub's API doesn't tell that someone else changed the body in the meantime, so it is read right before it is saved.

use std::time::Duration;

use serde::Deserialize;
use specta::Type;

use crate::auth;
use crate::error::AppError;
use crate::github::{GraphQlError, ItemBody, ItemKind, Reply, SendError};
use crate::pr_action::{CONFIRM_AFTER, action_error, no_result_error};

/// Fields that `ItemBody` reads.
const BODY_FIELDS: &str = "body bodyHTML updatedAt";

/// A new body, and the one it replaces.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BodyEdit {
    /// Markdown to save.
    pub body: String,
    /// The body when the user started editing, or the one the user chose to overwrite.
    pub base_body: String,
    /// `updatedAt` of the issue / PR as of `base_body`.
    pub base_updated_at: String,
    /// Bodies sent earlier during this edit without learning whether they were saved.
    pub sent_bodies: Vec<String>,
}

impl BodyEdit {
    /// Whether the body that was read is one the user means to replace: the one they started from, or one they sent
    /// themselves, which was saved after all.
    fn replaces(&self, read: &ItemBody) -> bool {
        is_same(&read.body, &self.base_body)
            || self
                .sent_bodies
                .iter()
                .any(|sent| is_same(&read.body, sent))
    }

    /// Whether what was read is from before the user started editing. GitHub may take a while to show a change, so this
    /// happens when the user saves again right after saving.
    fn is_outdated(&self, read: &ItemBody) -> bool {
        read.updated_at < self.base_updated_at
    }
}

/// Whether two bodies are the same, apart from line breaks (GitHub's own editor saves CRLF) and white space at the end.
fn is_same(a: &str, b: &str) -> bool {
    let normalize = |body: &str| {
        let body = body.replace("\r\n", "\n");
        body.trim_end().to_string()
    };
    normalize(a) == normalize(b)
}

fn read_request(id: &str) -> serde_json::Value {
    serde_json::json!({
        "query": format!(
            "query ($id: ID!) {{ node(id: $id) {{ \
             ... on Issue {{ {BODY_FIELDS} }} ... on PullRequest {{ {BODY_FIELDS} }} }} }}"
        ),
        "variables": { "id": id },
    })
}

fn save_request(id: &str, kind: ItemKind, body: &str) -> serde_json::Value {
    let (name, input_type, item, input) = match kind {
        ItemKind::Issues => (
            "updateIssue",
            "UpdateIssueInput",
            "issue",
            serde_json::json!({ "id": id, "body": body }),
        ),
        ItemKind::Prs => (
            "updatePullRequest",
            "UpdatePullRequestInput",
            "pullRequest",
            serde_json::json!({ "pullRequestId": id, "body": body }),
        ),
    };
    serde_json::json!({
        "query": format!(
            "mutation ($input: {input_type}!) {{ done: {name}(input: $input) {{ \
             item: {item} {{ {BODY_FIELDS} }} }} }}"
        ),
        "variables": { "input": input },
    })
}

#[derive(Deserialize)]
struct Response<T> {
    data: Option<T>,
    #[serde(default)]
    errors: Vec<GraphQlError>,
}

fn parse_read(body: &str) -> Result<ItemBody, AppError> {
    #[derive(Deserialize)]
    struct Data {
        node: Option<ItemBody>,
    }
    let response: Response<Data> = serde_json::from_str(body)
        .map_err(|e| AppError::Unexpected(format!("Cannot read the response: {e}")))?;
    response.data.and_then(|data| data.node).ok_or_else(|| {
        let error = response.errors.into_iter().next();
        AppError::Unexpected(error.map_or("The response has no result".into(), |e| e.message))
    })
}

/// Reads the reply to saving. `None` if it was saved but the body could not be read.
fn parse_saved(body: &str) -> Result<Option<ItemBody>, AppError> {
    /// The body is read separately, so that failing to read it isn't taken for a failure to save it.
    #[derive(Deserialize)]
    struct Payload {
        item: Option<serde_json::Value>,
    }
    #[derive(Deserialize)]
    struct Data {
        done: Option<Payload>,
    }
    let response: Response<Data> = serde_json::from_str(body)
        .map_err(|e| AppError::OutcomeUnknown(format!("Cannot read the response: {e}")))?;
    match response.data.and_then(|data| data.done) {
        Some(done) => Ok(done.item.and_then(|item| serde_json::from_value(item).ok())),
        None => Err(no_result_error(response.errors)),
    }
}

/// Error for failing to read the body before saving: nothing was sent.
fn not_sent(error: AppError) -> AppError {
    match error {
        AppError::GhNotFound | AppError::NotLoggedIn(_) => error,
        AppError::Unexpected(message) => AppError::ActionRefused(message),
        other => AppError::ActionRefused(other.to_string()),
    }
}

/// Saves the body of the issue / PR `id` (GraphQL node ID) and returns it as saved, or `None` if it was saved but could not
/// be read afterwards. Fails with `BodyChanged` if it was changed on GitHub since the user started editing. Sent only once:
/// if the reply doesn't tell whether it was saved, the body read afterwards decides.
pub async fn save<G, GFut, S, SFut, W, WFut>(
    id: &str,
    kind: ItemKind,
    edit: &BodyEdit,
    get_token: G,
    invalidate_token: impl Fn() -> Result<(), AppError>,
    send: S,
    wait: W,
) -> Result<Option<ItemBody>, AppError>
where
    G: Fn() -> GFut,
    GFut: Future<Output = Result<String, AppError>>,
    S: Fn(String, serde_json::Value) -> SFut,
    SFut: Future<Output = Result<Reply, SendError>>,
    W: Fn(Duration) -> WFut,
    WFut: Future<Output = ()>,
{
    let read = || {
        auth::with_token(&get_token, &invalidate_token, |token| {
            let sending = send(token, read_request(id));
            async move { parse_read(&sending.await?.body) }
        })
    };

    let current = read().await.map_err(not_sent)?;
    // An outdated read tells nothing about what the body is now.
    if !edit.is_outdated(&current) {
        if is_same(&current.body, &edit.body) {
            return Ok(Some(current));
        }
        if !edit.replaces(&current) {
            return Err(AppError::BodyChanged);
        }
    }

    let request = save_request(id, kind, &edit.body);
    let saved = auth::with_token(&get_token, &invalidate_token, |token| {
        let sending = send(token, request.clone());
        async move { parse_saved(&sending.await.map_err(action_error)?.body) }
    })
    .await;
    // Why it isn't known whether it was saved. `None` if it was, and only the body is missing.
    let unknown = match saved {
        Ok(Some(saved)) => return Ok(Some(saved)),
        Ok(None) => None,
        Err(AppError::OutcomeUnknown(message)) => Some(message),
        Err(error) => return Err(error),
    };

    let mut is_unchanged = false;
    for delay in CONFIRM_AFTER {
        wait(delay).await;
        // Don't rely on what was read earlier.
        is_unchanged = match read().await {
            Ok(read) if !edit.is_outdated(&read) => {
                if is_same(&read.body, &edit.body) {
                    return Ok(Some(read));
                }
                edit.replaces(&read)
            }
            _ => false,
        };
    }
    let Some(reason) = unknown else {
        return Ok(None);
    };
    Err(if is_unchanged {
        AppError::Unchanged(format!("The body is still the same. ({reason})"))
    } else {
        AppError::OutcomeUnknown(reason)
    })
}

#[cfg(test)]
mod tests {
    use std::cell::{Cell, RefCell};

    use reqwest::StatusCode;
    use serde_json::json;

    use super::*;
    use crate::pr_action::tests::{interrupted, reply};

    /// When the user started editing.
    const BASE: &str = "2026-12-02T00:00:00Z";
    const EARLIER: &str = "2026-12-01T00:00:00Z";
    const LATER: &str = "2026-12-03T00:00:00Z";

    fn node(body: &str, updated_at: &str) -> serde_json::Value {
        json!({ "body": body, "bodyHTML": format!("<p>{body}</p>"), "updatedAt": updated_at })
    }

    /// Reply to reading the body.
    fn read(body: &str, updated_at: &str) -> Result<Reply, SendError> {
        reply(json!({ "data": { "node": node(body, updated_at) } }).to_string())
    }

    /// Reply to saving the body.
    fn saved(body: &str) -> Result<Reply, SendError> {
        reply(json!({ "data": { "done": { "item": node(body, LATER) } } }).to_string())
    }

    struct Run {
        result: Result<Option<ItemBody>, AppError>,
        /// Token and body of each request.
        sent: Vec<(String, serde_json::Value)>,
        waits: Vec<Duration>,
    }

    impl Run {
        /// What each request does and the token it used.
        fn steps(&self) -> Vec<(&str, &str)> {
            self.sent
                .iter()
                .map(|(token, body)| {
                    let saves = body["query"].as_str().unwrap().starts_with("mutation");
                    (if saves { "save" } else { "read" }, token.as_str())
                })
                .collect()
        }

        fn body(&self) -> &str {
            &self.result.as_ref().unwrap().as_ref().unwrap().body
        }
    }

    /// Changes "Old" to `body`, answering the requests with `replies` in order. Tokens are `t0`, then `t1` once discarded.
    fn run_kind(kind: ItemKind, body: &str, replies: Vec<Result<Reply, SendError>>) -> Run {
        run_again(kind, &[], body, replies)
    }

    /// Like `run_kind`, after sending `sent_bodies` without learning whether they were saved.
    fn run_again(
        kind: ItemKind,
        sent_bodies: &[&str],
        body: &str,
        replies: Vec<Result<Reply, SendError>>,
    ) -> Run {
        let edit = BodyEdit {
            body: body.into(),
            base_body: "Old".into(),
            base_updated_at: BASE.into(),
            sent_bodies: sent_bodies.iter().map(ToString::to_string).collect(),
        };
        let generation = Cell::new(0);
        let replies = RefCell::new(replies.into_iter());
        let sent = RefCell::new(Vec::new());
        let waits = RefCell::new(Vec::new());
        let result = futures::executor::block_on(save(
            "ID",
            kind,
            &edit,
            || std::future::ready(Ok(format!("t{}", generation.get()))),
            || {
                generation.set(generation.get() + 1);
                Ok(())
            },
            |token, body| {
                sent.borrow_mut().push((token, body));
                std::future::ready(replies.borrow_mut().next().expect("unexpected request"))
            },
            |delay| {
                waits.borrow_mut().push(delay);
                std::future::ready(())
            },
        ));
        assert!(replies.borrow_mut().next().is_none(), "a reply is left");
        Run {
            result,
            sent: sent.into_inner(),
            waits: waits.into_inner(),
        }
    }

    fn run(body: &str, replies: Vec<Result<Reply, SendError>>) -> Run {
        run_kind(ItemKind::Issues, body, replies)
    }

    #[test]
    fn saves_only_the_body() {
        let cases = [
            (
                ItemKind::Issues,
                ["updateIssue(", "$input: UpdateIssueInput!", "item: issue {"],
                json!({ "id": "ID", "body": "New" }),
            ),
            (
                ItemKind::Prs,
                [
                    "updatePullRequest(",
                    "$input: UpdatePullRequestInput!",
                    "item: pullRequest {",
                ],
                json!({ "pullRequestId": "ID", "body": "New" }),
            ),
        ];
        for (kind, parts, input) in cases {
            let run = run_kind(kind, "New", vec![read("Old", BASE), saved("New")]);
            assert_eq!(
                run.result,
                Ok(Some(ItemBody {
                    body: "New".into(),
                    body_html: "<p>New</p>".into(),
                    updated_at: LATER.into(),
                }))
            );
            assert_eq!(run.steps(), [("read", "t0"), ("save", "t0")]);
            assert_eq!(run.sent[0].1["variables"], json!({ "id": "ID" }));
            let request = &run.sent[1].1;
            let query = request["query"].as_str().unwrap();
            for part in parts {
                assert!(query.contains(part), "{query}");
            }
            assert_eq!(request["variables"]["input"], input);
        }
    }

    #[test]
    fn the_body_can_be_emptied() {
        let run = run("", vec![read("Old", BASE), saved("")]);
        assert_eq!(run.body(), "");
        assert_eq!(run.sent[1].1["variables"]["input"]["body"], "");
    }

    #[test]
    fn does_not_overwrite_a_body_changed_on_github() {
        for at in [BASE, LATER] {
            let run = run("New", vec![read("Theirs", at)]);
            assert_eq!(run.result, Err(AppError::BodyChanged));
            assert_eq!(run.steps(), [("read", "t0")]);
            assert!(!run.result.unwrap_err().may_have_changed_item());
        }
    }

    #[test]
    fn other_updates_are_no_conflict() {
        // A comment or a label changes only the time.
        let run = run("New", vec![read("Old", LATER), saved("New")]);
        assert_eq!(run.body(), "New");
    }

    #[test]
    fn line_breaks_and_trailing_space_are_no_change() {
        assert!(is_same("a\r\nb\r\n", "a\nb"));
        assert!(is_same("", " \n"));
        // Two spaces at the end of a line are a line break in Markdown.
        assert!(!is_same("a  \nb", "a\nb"));
        assert!(!is_same(" a", "a"));
        let run = run("New", vec![read("Old\r\n", LATER), saved("New")]);
        assert_eq!(run.body(), "New");
    }

    #[test]
    fn sends_nothing_if_already_saved() {
        let run = run("New", vec![read("New\r\n", LATER)]);
        assert_eq!(run.body(), "New\r\n");
        assert_eq!(run.steps(), [("read", "t0")]);
    }

    #[test]
    fn an_outdated_read_does_not_keep_it_from_being_saved() {
        // Right after saving "Old" in place of "Older", GitHub still returns "Older".
        let again = run("New", vec![read("Older", EARLIER), saved("New")]);
        assert_eq!(again.body(), "New");
        // Changing it back has to be sent too, though it looks as if it was saved already.
        let back = run("Older", vec![read("Older", EARLIER), saved("Older")]);
        assert_eq!(back.steps(), [("read", "t0"), ("save", "t0")]);
        assert_eq!(back.result.unwrap().unwrap().updated_at, LATER);
    }

    #[test]
    fn the_body_decides_when_the_outcome_is_unknown() {
        let unknown = || {
            [
                interrupted(),
                Err(SendError::Status(StatusCode::BAD_GATEWAY, String::new())),
                reply("<html>"),
                reply(r#"{"data":null,"errors":[{"message":"Something went wrong"}]}"#),
            ]
        };
        for outcome in unknown() {
            let run = run("New", vec![read("Old", BASE), outcome, read("New", LATER)]);
            assert_eq!(run.body(), "New");
            assert_eq!(run.waits, CONFIRM_AFTER[..1]);
        }
        for outcome in unknown() {
            let run = run(
                "New",
                vec![
                    read("Old", BASE),
                    outcome,
                    read("Old", BASE),
                    read("Old", BASE),
                ],
            );
            let error = run.result.as_ref().unwrap_err();
            assert!(matches!(error, AppError::Unchanged(_)), "{error:?}");
            assert!(error.may_have_changed_item());
            assert_eq!(run.waits, CONFIRM_AFTER);
            // Sent only once.
            let saves = run
                .steps()
                .iter()
                .filter(|(step, _)| *step == "save")
                .count();
            assert_eq!(saves, 1);
        }

        // GitHub may still be working on it.
        let late = run(
            "New",
            vec![
                read("Old", BASE),
                interrupted(),
                read("Old", BASE),
                read("New", LATER),
            ],
        );
        assert_eq!(late.body(), "New");
    }

    #[test]
    fn the_outcome_stays_unknown_if_the_body_does_not_tell() {
        for (first, second) in [
            (read("Old", BASE), interrupted()),
            (interrupted(), interrupted()),
            (read("Old", BASE), read("Theirs", LATER)),
            // From before the user started editing.
            (read("Old", EARLIER), read("Old", EARLIER)),
            (read("New", EARLIER), read("New", EARLIER)),
        ] {
            let run = run("New", vec![read("Old", BASE), interrupted(), first, second]);
            assert_eq!(
                run.result,
                Err(AppError::OutcomeUnknown("timed out".into()))
            );
        }
    }

    #[test]
    fn is_saved_even_if_the_body_cannot_be_read_afterwards() {
        let unread = || {
            reply(
                r#"{"data":{"done":{"item":null}},"errors":[{"type":"FORBIDDEN","message":"No"}]}"#,
            )
        };
        let shown = run("New", vec![read("Old", BASE), unread(), read("New", LATER)]);
        assert_eq!(shown.body(), "New");
        assert_eq!(shown.waits, CONFIRM_AFTER[..1]);
        for (first, second) in [
            // GitHub may take a while to show it.
            (read("Old", BASE), read("Old", BASE)),
            (interrupted(), interrupted()),
            // Changed by someone else right after.
            (read("Old", BASE), read("Theirs", LATER)),
        ] {
            let run = run("New", vec![read("Old", BASE), unread(), first, second]);
            assert_eq!(run.result, Ok(None));
            assert_eq!(run.waits, CONFIRM_AFTER);
        }
    }

    #[test]
    fn a_body_sent_earlier_is_no_conflict() {
        let again = |replies| run_again(ItemKind::Issues, &["First", "Second"], "New", replies);
        // Whichever of them was saved after all.
        for body in ["Old", "First\r\n", "Second"] {
            let run = again(vec![read(body, LATER), saved("New")]);
            assert_eq!(run.body(), "New");
            assert_eq!(run.steps(), [("read", "t0"), ("save", "t0")]);
        }
        let theirs = again(vec![read("Theirs", LATER)]);
        assert_eq!(theirs.result, Err(AppError::BodyChanged));

        let unchanged = again(vec![
            read("First", LATER),
            interrupted(),
            read("First", LATER),
            read("First", LATER),
        ]);
        let error = unchanged.result.unwrap_err();
        assert!(matches!(error, AppError::Unchanged(_)), "{error:?}");
    }

    #[test]
    fn reports_why_it_was_refused() {
        let refused = reply(
            r#"{"data":{"done":null},"errors":[{"type":"FORBIDDEN","message":"No access"}]}"#,
        );
        let error = run("New", vec![read("Old", BASE), refused]).result;
        assert_eq!(error, Err(AppError::ActionRefused("No access".into())));
        let offline = Err(SendError::NotSent("offline".into()));
        let error = run("New", vec![read("Old", BASE), offline]).result;
        assert!(matches!(error, Err(AppError::ActionRefused(_))));
    }

    #[test]
    fn nothing_is_sent_if_the_body_cannot_be_read_first() {
        for failure in [
            interrupted(),
            Err(SendError::Status(StatusCode::BAD_GATEWAY, String::new())),
            reply("<html>"),
            reply(r#"{"data":{"node":null},"errors":[{"type":"NOT_FOUND","message":"Gone"}]}"#),
        ] {
            let run = run("New", vec![failure]);
            assert_eq!(run.steps(), [("read", "t0")]);
            // Not `OutcomeUnknown`, nor `Network`, whose message promises to try again.
            let error = run.result.unwrap_err();
            assert!(matches!(error, AppError::ActionRefused(_)), "{error:?}");
        }
    }

    #[test]
    fn an_expired_token_is_replaced() {
        let expired = || Err(SendError::Unauthorized);
        let run = run(
            "New",
            vec![expired(), read("Old", BASE), expired(), saved("New")],
        );
        assert_eq!(run.body(), "New");
        assert_eq!(
            run.steps(),
            [
                ("read", "t0"),
                ("read", "t1"),
                ("save", "t1"),
                ("save", "t2")
            ]
        );
    }
}
