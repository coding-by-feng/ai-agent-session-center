//! Switched mode's workspace restore, device presence and clear-all routes (`apiRouter.ts`), for plainly local
//! requests: who may restore, who may save, who drives which session. A remote device's are the original's.
use axum::body::{Body, Bytes};
use axum::extract::{Request, State};
use axum::http::request::Parts;
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use liteplus_jsjson::{Json, Object, Units, parse, stringify, units};
use liteplus_server::workspace::{self, Refused};

use crate::closing::{error, mine, text};
use crate::hub;
use crate::native::{ALIASES, STORE, json, now_ms};
use crate::original::{self, Original};
use crate::terminals;

/// Above `express.json({ limit: '50mb' })`, so the original answers an oversized body itself.
const MAX_BODY: usize = 51 * 1024 * 1024;
const EXPRESS_JSON: usize = 50 * 1024 * 1024;
const MAX_SESSION_ID: usize = 200;
const MAX_CLIENT_ID: usize = 128;

/// `req.body`: null for a body not sent as JSON. `Err`: one Express refuses before any route.
pub fn parsed(parts: &Parts, bytes: &[u8]) -> Result<Json, ()> {
    let kind = parts.headers.get(header::CONTENT_TYPE);
    let kind = kind.and_then(|v| v.to_str().ok()).unwrap_or_default();
    let is_json = kind.split(';').next().unwrap_or_default().trim();
    if parts.headers.contains_key(header::CONTENT_ENCODING) || bytes.len() > EXPRESS_JSON {
        return Err(());
    }
    if !is_json.eq_ignore_ascii_case("application/json") {
        return Ok(Json::Null);
    }
    if bytes.is_empty() {
        let sent = [header::CONTENT_LENGTH, header::TRANSFER_ENCODING];
        let sent = sent.iter().any(|h| parts.headers.contains_key(h));
        return Ok(if sent {
            Json::Obj(Object::default())
        } else {
            Json::Null
        });
    }
    let body = std::str::from_utf8(bytes).map_err(|_| ())?;
    match parse(&units(body)) {
        Some(body @ (Json::Obj(_) | Json::Arr(_))) => Ok(body),
        _ => Err(()),
    }
}

/// A body this large is not parsed on a thread that serves others.
const LARGE: usize = 256 * 1024;

/// A request that is ours, with its body; or the answer it gets instead.
pub async fn taken(node: Original, req: Request) -> Result<(Parts, Bytes, Json), Box<Response>> {
    let ours = mine(&req);
    taken_if(node, req, ours).await
}

/// `taken`, for a route that decided itself whether the request is its own.
pub async fn taken_if(
    node: Original,
    req: Request,
    ours: bool,
) -> Result<(Parts, Bytes, Json), Box<Response>> {
    if !ours {
        return Err(original::proxy(State(node), req).await.into());
    }
    let (parts, body) = req.into_parts();
    let Ok(bytes) = crate::gate::read(body, MAX_BODY).await else {
        return Err(StatusCode::PAYLOAD_TOO_LARGE.into_response().into());
    };
    let body = match bytes.len() < LARGE {
        true => parsed(&parts, &bytes),
        false => {
            let (headers, copy) = (parts.clone(), bytes.clone());
            let read = tokio::task::spawn_blocking(move || parsed(&headers, &copy));
            read.await.unwrap_or(Err(()))
        }
    };
    match body {
        Ok(body) => Ok((parts, bytes, body)),
        Err(()) => {
            let req = Request::from_parts(parts, Body::from(bytes));
            Err(original::proxy(State(node), req).await.into())
        }
    }
}

pub fn answer(o: Object) -> Response {
    json(String::from_utf16_lossy(&stringify(&Json::Obj(o))))
}

fn with_status(status: u16, o: Object) -> Response {
    error(status, &String::from_utf16_lossy(&stringify(&Json::Obj(o))))
}

/// `liveSessionCount()`.
fn live() -> usize {
    STORE.lock().map_or(0, |s| s.ids().len())
}

fn count(n: usize) -> Json {
    Json::Num(n as f64)
}

fn ok(rest: impl IntoIterator<Item = (&'static str, Json)>) -> Object {
    let fields = std::iter::once(("ok", Json::Bool(true))).chain(rest);
    let mut o = Object::default();
    for (k, v) in fields {
        o.set(units(k), v);
    }
    o
}

const MISSING_ID: &str = "missing-client-id";

/// `POST /api/workspace/restore-claim`.
pub async fn restore_claim(State(node): State<Original>, req: Request) -> Response {
    let (parts, ..) = match taken(node, req).await {
        Ok(taken) => taken,
        Err(answer) => return *answer,
    };
    let client = hub::client_id(&parts.headers);
    let live = live();
    let mut o = Object::default();
    if hub::is_cli(&parts.headers, None) {
        o.set(units("granted"), Json::Bool(false));
    } else if client.is_empty() {
        o.set(units("granted"), Json::Bool(false));
        o.set(units("error"), Json::Str(units(MISSING_ID)));
        return with_status(400, o);
    } else {
        let label = hub::client_label(&parts.headers);
        let claimed = hub::presence(|p| p.claim_restore(&client, &label, live, now_ms()));
        o = claimed.unwrap_or_default();
    }
    o.set(units("liveSessions"), count(live));
    answer(o)
}

/// `POST /api/workspace/restore-claim/release`.
pub async fn restore_release(State(node): State<Original>, req: Request) -> Response {
    let (parts, ..) = match taken(node, req).await {
        Ok(taken) => taken,
        Err(answer) => return *answer,
    };
    let client = hub::client_id(&parts.headers);
    let released = hub::presence(|p| p.release_restore(&client)) == Some(true);
    answer(ok([("released", Json::Bool(released))]))
}

/// `GET /api/presence`.
pub async fn devices(State(node): State<Original>, req: Request) -> Response {
    if !(*crate::terminals::SWITCHED && crate::local::is_served(&req)) {
        return original::proxy(State(node), req).await;
    }
    // Remote clients don't learn hidden sessions' ids from the baton list (AASC-27).
    let remote = crate::local::is_gated_remote(&req);
    let now = hub::presence(|p| {
        p.snapshot(|id| !remote || crate::visibility::can_see(&String::from_utf16_lossy(id)))
    })
    .unwrap_or_default();
    answer(ok([("data", Json::Obj(now))]))
}

/// A string field of 1 to `max` units.
fn id(body: &Object, key: &str, max: usize) -> Option<Units> {
    match body.get(&units(key)) {
        Some(Json::Str(t)) if !t.is_empty() && t.len() <= max => Some(t.clone()),
        _ => None,
    }
}

/// `ControlActionSchema`: the session it is about.
fn session(body: &Json) -> Option<(Units, &Object)> {
    let Json::Obj(body) = body else { return None };
    let forced = matches!(body.get(&units("force")), None | Some(Json::Bool(_)));
    let session = id(body, "sessionId", MAX_SESSION_ID).filter(|_| forced)?;
    Some((session, body))
}

fn invalid() -> Response {
    error(400, "{\"ok\":false,\"error\":\"Invalid request\"}")
}

/// `POST /api/presence/control/<claim|release|release-all|request|grant>`.
pub async fn control(State(node): State<Original>, req: Request) -> Response {
    let action = req.uri().path().rsplit('/').next().unwrap_or_default();
    let action = action.to_string();
    if !["claim", "release", "release-all", "request", "grant"].contains(&action.as_str()) {
        return original::proxy(State(node), req).await;
    }
    let (parts, _, body) = match taken(node, req).await {
        Ok(taken) => taken,
        Err(answer) => return *answer,
    };
    let client = hub::client_id(&parts.headers);
    let label = hub::client_label(&parts.headers);
    if action == "release-all" {
        let released = hub::presence(|p| p.release_all(&client)).unwrap_or_default();
        hub::tell_presence();
        return answer(ok([("released", Json::Arr(released))]));
    }
    let Some((session, body)) = session(&body) else {
        return invalid();
    };
    let done = match action.as_str() {
        "claim" if client.is_empty() => {
            return error(400, "{\"ok\":false,\"error\":\"missing-client-id\"}");
        }
        "claim" => hub::presence(|p| p.claim_control(&session, &client, &label, now_ms())),
        "release" => {
            let released = hub::presence(|p| p.release_control(&session, &client));
            Some(ok([("released", Json::Bool(released == Some(true)))]))
        }
        "request" => return request(&session, client, label),
        _ => {
            let Some(to) = id(body, "toClientId", MAX_CLIENT_ID) else {
                return invalid();
            };
            hub::presence(|p| {
                if p.holder_of(&session).is_some_and(|h| *h != client) {
                    return None;
                }
                p.release_control(&session, &client);
                Some(p.claim_control(&session, &to, &[], now_ms()))
            })
            .flatten()
        }
    };
    let Some(done) = done else {
        return error(403, "{\"ok\":false,\"error\":\"not-holder\"}");
    };
    hub::tell_presence();
    answer(done)
}

/// Asks whoever drives the session to hand it over.
fn request(session: &Units, client: Units, label: Units) -> Response {
    let Some(holder) = hub::presence(|p| p.controller(session)).flatten() else {
        return json("{\"ok\":false,\"error\":\"session-is-free\"}".into());
    };
    let to = holder.get(&units("clientId")).cloned();
    let mut said = Object::default();
    for (k, v) in [
        ("type", Json::Str(units("control_requested"))),
        ("sessionId", Json::Str(session.clone())),
        ("fromClientId", Json::Str(client)),
        ("fromLabel", Json::Str(label)),
        ("toClientId", to.unwrap_or(Json::Null)),
    ] {
        said.set(units(k), v);
    }
    hub::send_all(&String::from_utf16_lossy(&stringify(&Json::Obj(said))));
    answer(ok([("holder", Json::Obj(holder))]))
}

/// `POST /api/sessions/clear-all`: ends every terminal and drops every card, for the device that restores.
pub async fn clear_all(State(node): State<Original>, req: Request) -> Response {
    let (parts, _, body) = match taken(node, req).await {
        Ok(taken) => taken,
        Err(answer) => return *answer,
    };
    let client = hub::client_id(&parts.headers);
    let quiet = matches!(&body, Json::Obj(b)
        if b.get(&units("suppressBroadcast")) == Some(&Json::Bool(true)));
    let work = tokio::task::spawn_blocking(move || clear_for(&client, quiet));
    work.await
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn clear_for(client: &Units, quiet: bool) -> Response {
    // No launch from the check on: its card would be dropped with its terminal left running.
    let _opening = terminals::opening();
    let live = live();
    let (holds, by) = hub::presence(|p| {
        let by = p.claim().map(|c| c.label.clone());
        (p.holds_claim(client), by)
    })
    .unwrap_or_default();
    if live > 0 && !holds {
        let mut o = Object::default();
        for (k, v) in [
            ("ok", Json::Bool(false)),
            ("error", Json::Str(units("workspace-in-use"))),
            ("liveSessions", count(live)),
            ("by", by.map_or(Json::Null, Json::Str)),
        ] {
            o.set(units(k), v);
        }
        return with_status(409, o);
    }
    let (removed, saved) = clear();
    if !quiet {
        hub::send_all("{\"type\":\"clearBrowserDb\"}");
    }
    answer(ok([
        ("removed", count(removed)),
        ("savedOutputs", Json::Arr(saved)),
    ]))
}

/// `clearAllSessions`: how many cards, and what was on their screens.
fn clear() -> (usize, Vec<Json>) {
    let cards: Vec<Object> = match STORE.lock() {
        Ok(mut store) => {
            let cards = store.list().map(|(_, o)| o.clone()).collect();
            store.clear();
            cards
        }
        Err(_) => return (0, Vec::new()),
    };
    let saved = cards.iter().filter_map(output).collect();
    for card in &cards {
        for key in ["terminalId", "opsTerminalId"] {
            if let Some(t) = text(card, key) {
                terminals::close(&t);
            }
        }
        if let Some(Json::Str(id)) = card.get(&units("sessionId")) {
            hub::drop_control(id);
        }
    }
    if let Ok(mut aliases) = ALIASES.lock() {
        aliases.clear();
    }
    (cards.len(), saved)
}

/// A card's screen, under what names it after a restore: its title and its folder as it was asked for.
fn output(card: &Object) -> Option<Json> {
    use base64::Engine;
    // After a restart a card has no terminal yet: its screen is the one saved at the last quit. Always taken: a
    // live ring is newer, and a saved one is never handed out twice.
    let saved = text(card, "sessionId").and_then(|id| crate::snapshot::take_screen(&id));
    let live = text(card, "terminalId").and_then(|t| terminals::snapshot(&t));
    let bytes = live.filter(|b| !b.is_empty()).or(saved)?;
    let dir = match card.get(&units("sshConfig")) {
        Some(Json::Obj(c)) => text(c, "workingDir"),
        _ => None,
    };
    let dir = dir
        .or_else(|| text(card, "projectPath"))
        .unwrap_or_default();
    let mut key = units(&text(card, "title").unwrap_or_default());
    key.push(0);
    key.extend(units(&dir));
    let data = base64::engine::general_purpose::STANDARD.encode(bytes);
    let mut o = Object::default();
    o.set(units("key"), Json::Str(key));
    o.set(
        units("sessionId"),
        card.get(&units("sessionId")).cloned().unwrap_or(Json::Null),
    );
    o.set(units("data"), Json::Str(units(&data)));
    Some(Json::Obj(o))
}

/// `WORKSPACE_SNAPSHOT_PATH`; none without a data folder.
fn file() -> Option<std::path::PathBuf> {
    let dir = std::env::var_os("LITEPLUS_DATA_DIR")?;
    Some(std::path::PathBuf::from(dir).join("workspace-snapshot.json"))
}

/// One save at a time, so an older list never lands on a newer one.
static SAVING: std::sync::Mutex<u64> = std::sync::Mutex::new(0);
static SAVES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

/// `POST /api/workspace/save`: only the device that writes the workspace.
pub async fn save(State(node): State<Original>, req: Request) -> Response {
    let Some(file) = file() else {
        return original::proxy(State(node), req).await;
    };
    let (parts, _, body) = match taken(node, req).await {
        Ok(taken) => taken,
        Err(answer) => return *answer,
    };
    let client = hub::client_id(&parts.headers);
    let writer = hub::presence(|p| p.can_write(&client)) == Some(true);
    if hub::is_cli(&parts.headers, None) || !writer {
        return error(409, "{\"ok\":false,\"error\":\"not-workspace-writer\"}");
    }
    let nth = SAVES.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let written = tokio::task::spawn_blocking(move || match workspace::to_save(&body) {
        Ok(text) => {
            let mut saved = SAVING.lock().unwrap_or_else(|e| e.into_inner());
            if *saved > nth {
                return Ok(());
            }
            *saved = nth;
            let text = String::from_utf16_lossy(&text);
            std::fs::write(file, text).map_err(|_| Refused::Broken)
        }
        Err(why) => Err(why),
    });
    match written.await {
        Ok(Ok(())) => json("{\"ok\":true}".into()),
        Ok(Err(Refused::Invalid)) => error(400, "{\"error\":\"Invalid workspace snapshot\"}"),
        _ => error(500, "{\"error\":\"Failed to save workspace snapshot\"}"),
    }
}

/// `GET /api/workspace/load`.
pub async fn load(State(node): State<Original>, req: Request) -> Response {
    let Some(file) = file().filter(|_| mine(&req)) else {
        return original::proxy(State(node), req).await;
    };
    let read = move || {
        let _saving = SAVING.lock();
        if !file.exists() {
            return Err((404, "{\"error\":\"No workspace snapshot found\"}"));
        }
        let bytes = std::fs::read(file).ok();
        let text = bytes.map(|b| String::from_utf8_lossy(&b).into_owned());
        let saved = text.and_then(|t| parse(&units(&t)));
        saved
            .map(|s| String::from_utf16_lossy(&stringify(&s)))
            .ok_or((500, "{\"error\":\"Failed to load workspace snapshot\"}"))
    };
    match tokio::task::spawn_blocking(read).await {
        Ok(Ok(body)) => json(body),
        Ok(Err((status, why))) => error(status, why),
        Err(_) => error(500, "{\"error\":\"Failed to load workspace snapshot\"}"),
    }
}
