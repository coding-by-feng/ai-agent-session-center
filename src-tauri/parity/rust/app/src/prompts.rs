//! `POST /api/sessions/:id/prompt` and `GET …/prompt/:key` (`server/promptRouter.ts`): a prompt for a session's
//! agent, typed by `prompt_send`, answered 202 at once under the caller's request key, whose state is read later.
//! A card whose agent is starting, or can be started, holds the prompt until it is ready (at most two a card). A
//! remote device prompts only under its own id and drives the session from then on. A central's prompt (an `mcp:`
//! client) is still the original's.
use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

use axum::extract::{Request, State};
use axum::response::Response;
use liteplus_jsjson::{Json, Object, Units, stringify, units};
use liteplus_server::prompt_rules::{self as rules, KeyCache, Mode, PromptBody};

use crate::closing::{error, path_id, resolve};
use crate::native::{STORE, now_ms};
use crate::original::{self, Original};
use crate::prompt_send::{self as send, Ask, MayDrive, Outcome, Sent};
use crate::terminals;

/// `KeyRecord`.
struct Record {
    digest: String,
    asked: String,
    session: String,
    state: Option<Outcome>,
    send: u64,
    retryable: bool,
    held: bool,
    content: String,
}

#[derive(Default)]
struct Book {
    answered: KeyCache<Record>,
    held: HashMap<String, usize>,
    sends: u64,
}

static BOOK: LazyLock<Mutex<Book>> = LazyLock::new(Default::default);

fn book() -> std::sync::MutexGuard<'static, Book> {
    BOOK.lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

const MCP: &str = "mcp:";

fn central(req: &Request) -> bool {
    crate::hub::client_id(req.headers()).starts_with(&units(MCP))
}

fn answer(status: u16, body: &Json) -> Response {
    error(status, &String::from_utf16_lossy(&stringify(body)))
}

fn refuse(status: u16, code: &str, why: &str) -> Response {
    answer(status, &rules::refusal(code, why))
}

fn accepted(key: &[u16]) -> Response {
    let key = String::from_utf16_lossy(&stringify(&Json::Str(key.to_vec())));
    error(
        202,
        &format!("{{\"success\":true,\"data\":{{\"accepted\":true,\"key\":{key}}}}}"),
    )
}

/// The card fields the route reads.
struct Card {
    id: String,
    terminal: Option<String>,
    status: String,
    start_heard: Option<bool>,
    can_start: bool,
}

fn card_of(asked: &str) -> Option<Card> {
    let id = resolve(asked)?;
    let store = STORE.lock().ok()?;
    let o = store.get(&units(&id))?;
    let text = |k: &str| match o.get(&units(k)) {
        Some(Json::Str(t)) if !t.is_empty() => Some(String::from_utf16_lossy(t)),
        _ => None,
    };
    Some(Card {
        terminal: text("terminalId"),
        status: text("status").unwrap_or_default(),
        start_heard: match o.get(&units("startHeard")) {
            Some(Json::Bool(b)) => Some(*b),
            _ => None,
        },
        can_start: text("source").as_deref() == Some("ssh") || text("startupCommand").is_some(),
        id,
    })
}

fn heard(terminal: &str) -> bool {
    STORE.lock().is_ok_and(|s| s.is_heard(&units(terminal)))
}

/// `belongsTo`: the key was given for this session, under any of its names.
fn belongs(record: &Record, asked: &str) -> bool {
    if record.asked == asked || record.session == asked {
        return true;
    }
    matches!((resolve(asked), resolve(&record.asked)), (Some(a), Some(b)) if a == b)
}

/// `remoteAccess(req)`: the caller's sign-in is alive and the session still shared.
fn reachable(token: Option<String>) -> MayDrive {
    let lineage = crate::signin::lineage_of(token.as_deref());
    Arc::new(move |session: &str| {
        lineage.as_deref().is_some_and(crate::signin::lineage_alive)
            && crate::visibility::can_see(session)
    })
}

/// The 423 a remote device gets when it is not recognised.
pub fn not_recognised(session: &str) -> Response {
    let holder = crate::hub::presence(|p| p.controller(&units(session))).flatten();
    let driver = match holder {
        Some(h) => {
            let mut d = Object::default();
            for k in ["label", "online"] {
                d.set(units(k), h.get(&units(k)).cloned().unwrap_or(Json::Null));
            }
            Json::Obj(d)
        }
        None => Json::Null,
    };
    let mut o = Object::default();
    o.set(units("success"), Json::Bool(false));
    o.set(
        units("error"),
        Json::Str(units(
            "This device was not recognised. Reload it and try again.",
        )),
    );
    o.set(units("code"), Json::Str(units("control_held")));
    o.set(units("driver"), driver);
    answer(423, &Json::Obj(o))
}

/// `settle`: the send's result, if the key still names this send.
fn settle(key: &[u16], send: u64, sent: Sent) {
    let mut b = book();
    let Some(r) = b.answered.get(key, now_ms()).filter(|r| r.send == send) else {
        return;
    };
    r.retryable = !sent.typed && matches!(sent.outcome, Outcome::Stopped | Outcome::Failed);
    r.state = Some(sent.outcome);
}

/// `resolveQueueImage`.
fn image_path(id: &[u16]) -> Option<String> {
    let id = String::from_utf16_lossy(id);
    let shaped = {
        let mut parts = id.splitn(3, '-');
        let (a, b) = (parts.next(), parts.next());
        let rest = parts.next().unwrap_or("");
        let (n, tail) = rest.split_once('-').unwrap_or(("", ""));
        let (word, ext) = tail.split_once('.').unwrap_or(("", ""));
        a == Some("queue")
            && b == Some("img")
            && (1..=16).contains(&n.len())
            && n.bytes().all(|c| c.is_ascii_digit())
            && (1..=12).contains(&word.len())
            && word
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
            && (1..=10).contains(&ext.len())
            && ext.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
    };
    let path = crate::uploads::images_dir().join(&id);
    (shaped && std::fs::metadata(&path).is_ok_and(|m| m.is_file()))
        .then(|| path.to_string_lossy().into_owned())
}

/// `GET /api/sessions/:id/prompt/:key`.
pub async fn state(State(node): State<Original>, req: Request) -> Response {
    if !*terminals::SWITCHED || !crate::local::is_served(&req) {
        return original::proxy(State(node), req).await;
    }
    let path = req.uri().path().to_string();
    let parts: Vec<&str> = path.split('/').collect();
    let asked = parts
        .get(3)
        .map(|s| liteplus_server::remote_guard::decode(s));
    let key = parts
        .get(5)
        .map(|s| liteplus_server::remote_guard::decode(s));
    let (Some(asked), Some(key)) = (asked, key) else {
        return original::proxy(State(node), req).await;
    };
    let key = units(&key);
    let mut b = book();
    let found = match rules::is_key(&key) {
        true => b.answered.get(&key, now_ms()),
        false => None,
    };
    let Some(r) = found.filter(|r| belongs(r, &asked)) else {
        return error(
            404,
            "{\"success\":false,\"error\":\"No prompt with that key for this session\"}",
        );
    };
    let state = r.state.map_or("pending", Outcome::name);
    let key = String::from_utf16_lossy(&stringify(&Json::Str(key.clone())));
    crate::native::json(format!(
        "{{\"success\":true,\"data\":{{\"key\":{key},\"state\":\"{state}\"}}}}"
    ))
}

/// What the route answers before anything is typed, or the prompt to send.
enum Plan {
    Answer(Response),
    Hold { card: Card, start: bool },
    Send { card: Card, terminal: String },
}

async fn plan(card: Card, body: &PromptBody) -> Plan {
    let no_terminal = card
        .terminal
        .as_deref()
        .is_none_or(|t| !terminals::exists(t));
    let can_start = no_terminal && card.status != "ended" && card.can_start;
    if card.status == "connecting" || can_start {
        return Plan::Hold {
            card,
            start: can_start,
        };
    }
    let terminal = card.terminal.clone().unwrap_or_default();
    let running = !terminal.is_empty()
        && card.status != "ended"
        && terminals::exists(&terminal)
        && send::agent_in_front(&terminal).await;
    if !running {
        let why = "The agent is not running in this session\u{2019}s terminal";
        return Plan::Answer(refuse(409, "AGENT_NOT_RUNNING", why));
    }
    if card.start_heard == Some(false) {
        let why = "Agent startup was not confirmed. Open Terminal to recover the session";
        return Plan::Answer(refuse(409, "agent_not_ready", why));
    }
    let status = card.status.as_str();
    if matches!(status, "approval" | "input") {
        if body.mode == Mode::Now {
            let why = "The agent is waiting for an answer; answer it or interrupt";
            return Plan::Answer(refuse(409, "awaiting_answer", why));
        }
    } else if !matches!(status, "waiting" | "idle" | "prompting" | "working") {
        let why = "The agent can\u{2019}t take a prompt right now";
        return Plan::Answer(refuse(409, "agent_not_ready", why));
    }
    if !send::has_room(&terminal) {
        let why = "Another prompt is already waiting to be typed here; try again in a moment";
        return Plan::Answer(refuse(409, "busy", why));
    }
    Plan::Send { card, terminal }
}

/// `POST /api/sessions/:id/prompt`.
pub async fn prompt(State(node): State<Original>, req: Request) -> Response {
    if !*terminals::SWITCHED || !crate::local::is_served(&req) || central(&req) {
        return original::proxy(State(node), req).await;
    }
    let remote = crate::local::is_gated_remote(&req);
    let Some(asked) = path_id(&req) else {
        return original::proxy(State(node), req).await;
    };
    let (parts, body) = req.into_parts();
    let Ok(bytes) = crate::gate::read(body, 50 * 1024 * 1024).await else {
        return axum::response::IntoResponse::into_response(
            axum::http::StatusCode::PAYLOAD_TOO_LARGE,
        );
    };
    let express = match crate::local::express_body(&parts.headers, &bytes) {
        Ok(b) => b,
        Err(page) => return *page,
    };
    let Some(card) = card_of(&asked) else {
        return error(404, "{\"success\":false,\"error\":\"Session not found\"}");
    };
    let body = match rules::parse_body(express.as_ref()) {
        Ok(b) => b,
        Err(why) => {
            let mut o = Object::default();
            o.set(units("success"), Json::Bool(false));
            o.set(units("error"), Json::Str(units(&why)));
            return answer(400, &Json::Obj(o));
        }
    };
    if rules::is_bare_picker(&body.text) {
        let why = "This command opens a picker; send it with its choice, like /model sonnet";
        return refuse(400, "needs_argument", why);
    }
    let digest = rules::request_digest(&units(card.terminal.as_deref().unwrap_or("")), &body);
    let content = rules::content_digest(&body);
    {
        let mut b = book();
        if let Some(first) = b.answered.get(&body.key, now_ms()) {
            let same_held = first.held && first.content == content && belongs(first, &asked);
            if first.digest != digest && !same_held {
                let why = "This request key was already used for another prompt";
                return refuse(409, "key_reused", why);
            }
            if !first.retryable {
                return accepted(&body.key);
            }
        }
    }
    let images: Vec<Option<String>> = body.images.iter().map(|i| image_path(i)).collect();
    if images.iter().any(Option::is_none) {
        let why = "An image is no longer on the Mac; attach it again";
        return refuse(400, "image_not_found", why);
    }
    let images: Vec<String> = images.into_iter().flatten().collect();
    let url = parts.uri.to_string();
    let client = match remote {
        true => crate::hub::remote_client_id(&parts.headers, &url),
        false => Units::new(),
    };
    let may_drive = remote.then(|| reachable(crate::signin::request_token(&parts.headers, &url)));
    let who = Who {
        remote,
        client,
        may_drive,
    };
    match plan(card, &body).await {
        Plan::Answer(res) => res,
        Plan::Hold { card, start } => hold(asked, card, body, images, digest, content, start, who),
        Plan::Send { card, terminal } => {
            if let Some(refused) = who.drive(&card.id) {
                return refused;
            }
            let send = record(&body.key, digest, &asked, &card.id, false, content);
            let ask = Ask {
                session: card.id,
                terminal,
                text: body.text,
                images,
                mode: body.mode,
                may_drive: who.may_drive,
            };
            let key = body.key.clone();
            tokio::spawn(async move { settle(&key, send, send::submit(ask).await) });
            accepted(&body.key)
        }
    }
}

/// Who asks: this Mac, or a remote device under its id.
struct Who {
    remote: bool,
    client: Units,
    may_drive: Option<MayDrive>,
}

impl Who {
    /// `noteControlActivity`, for a remote device; its 423 when it is not recognised.
    fn drive(&self, session: &str) -> Option<Response> {
        if !self.remote {
            return None;
        }
        if self.client.is_empty() {
            return Some(not_recognised(session));
        }
        crate::hub::note(&units(session), &self.client, true);
        None
    }
}

/// The key's record, pending; the send's number.
fn record(
    key: &[u16],
    digest: String,
    asked: &str,
    session: &str,
    held: bool,
    content: String,
) -> u64 {
    let mut b = book();
    b.sends += 1;
    let send = b.sends;
    let r = Record {
        digest,
        asked: asked.to_string(),
        session: session.to_string(),
        state: None,
        send,
        retryable: false,
        held,
        content,
    };
    b.answered.set(key, r, now_ms());
    send
}

/// `agentReady`.
async fn ready(session: &str) -> Option<(String, String)> {
    let card = card_of(session)?;
    let terminal = card.terminal.clone()?;
    let sendable = matches!(
        card.status.as_str(),
        "waiting" | "idle" | "prompting" | "working"
    );
    let ok = sendable
        && terminals::exists(&terminal)
        && send::agent_in_front(&terminal).await
        && heard(&terminal);
    ok.then_some((card.id, terminal))
}

/// `awaitAgent`: started first when asked, then ready within ninety seconds, or none.
async fn await_agent(session: String, start: bool) -> Option<(String, String)> {
    if start {
        let id = session.clone();
        let started = tokio::task::spawn_blocking(move || crate::restart::reconnect_now(&id));
        if !started.await.unwrap_or(false) {
            return None;
        }
    }
    let deadline = now_ms() + rules::AGENT_START_WAIT_MS;
    loop {
        let card = card_of(&session)?;
        if card.status == "ended" {
            return None;
        }
        if let Some(r) = ready(&session).await {
            return Some(r);
        }
        if now_ms() >= deadline {
            return None;
        }
        tokio::time::sleep(Duration::from_millis(rules::AGENT_START_POLL_MS)).await;
    }
}

/// `holdAndSend`.
#[allow(clippy::too_many_arguments)]
fn hold(
    asked: String,
    card: Card,
    body: PromptBody,
    images: Vec<String>,
    digest: String,
    content: String,
    start: bool,
    who: Who,
) -> Response {
    let id = card.id.clone();
    if book().held.get(&id).copied().unwrap_or(0) >= rules::MAX_HELD_PER_CARD {
        let why =
            "Another prompt is already waiting for this agent to start; try again in a moment";
        return refuse(409, "busy", why);
    }
    if let Some(refused) = who.drive(&id) {
        return refused;
    }
    let send = record(&body.key, digest, &asked, &id, true, content);
    *book().held.entry(id.clone()).or_default() += 1;
    let key = body.key.clone();
    tokio::spawn(async move {
        let sent = held_send(&id, body.text, images, start, who.may_drive).await;
        settle(&key, send, sent);
        let mut b = book();
        let left = b.held.get(&id).copied().unwrap_or(1).saturating_sub(1);
        match left {
            0 => b.held.remove(&id),
            n => b.held.insert(id, n),
        };
    });
    accepted(&body.key)
}

async fn held_send(
    session: &str,
    text: Units,
    images: Vec<String>,
    start: bool,
    may_drive: Option<MayDrive>,
) -> Sent {
    let stopped = Sent {
        outcome: Outcome::Stopped,
        typed: false,
    };
    let Some((id, terminal)) = await_agent(session.to_string(), start).await else {
        return Sent {
            outcome: Outcome::Failed,
            typed: false,
        };
    };
    if may_drive.as_ref().is_some_and(|f| !f(&id)) || !send::has_room(&terminal) {
        return stopped;
    }
    let ask = Ask {
        session: id,
        terminal,
        text,
        images,
        mode: Mode::Now,
        may_drive,
    };
    send::submit(ask).await
}

#[cfg(test)]
mod tests {
    use super::image_path;
    use liteplus_jsjson::units;

    #[test]
    fn only_queue_image_names_reach_the_disk() {
        for bad in [
            "../x.png",
            "queue-img-1-ABC.png",
            "queue-img--a.png",
            "queue-img-1-a.",
            "queue-img-12345678901234567-a.png",
            "queue-img-1-a.png/..",
            "queue-img-1-abcdefghijklm.png",
        ] {
            assert_eq!(image_path(&units(bad)), None, "{bad}");
        }
    }
}
