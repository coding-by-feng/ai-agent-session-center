//! Switched mode's kill, delete and terminal routes for Rust-owned cards and terminals, for plainly
//! local requests; any other card, terminal or body is still Node's (which answers 404 for one it
//! does not have). A kill signals only processes of the card's own PTY: unlike Node it never looks
//! for a process by folder and never signals a pid a hook merely reported.
use axum::body::Body;
use axum::extract::{Request, State};
use axum::response::{IntoResponse, Response};
use base64::Engine;
use liteplus_jsjson::{Json, Object, Units, parse, stringify, units};
use liteplus_server::db::Val;
use liteplus_server::session_edits::{self, Edit};

use crate::native::{ALIASES, DB, STORE, json, now_ms};
use crate::original::{self, Original};
use crate::terminals;

/// Above `express.json({ limit: '50mb' })`.
const MAX_BODY: usize = 51 * 1024 * 1024;
/// The write route's own cap, in UTF-16 units.
const MAX_WRITE: usize = 50 * 1024 * 1024;

/// The path's id (decoded) after `/api/sessions/` or `/api/terminals/`.
pub fn path_id(req: &Request) -> Option<String> {
    let id = req.uri().path().split('/').nth(3)?;
    let id = percent_encoding::percent_decode_str(id)
        .decode_utf8()
        .ok()?;
    Some(id.into_owned())
}
/// `express.json({ limit: '50mb' })`.
const EXPRESS_JSON: usize = 50 * 1024 * 1024;

/// The body as `express.json()` takes it: `None` for a body that was not sent as JSON (a web form can
/// send `text/plain`), so no route acts on one.
pub fn json_text<'a>(headers: &axum::http::HeaderMap, bytes: &'a [u8]) -> Option<&'a str> {
    use axum::http::header::CONTENT_TYPE;
    if bytes.len() > EXPRESS_JSON {
        return None;
    }
    let kind = headers.get(CONTENT_TYPE)?.to_str().ok()?;
    let kind = kind.split(';').next()?.trim();
    kind.eq_ignore_ascii_case("application/json")
        .then(|| std::str::from_utf8(bytes).ok())?
}
pub fn mine(req: &Request) -> bool {
    *terminals::SWITCHED && crate::local::is_plain_local(req)
}

/// `mine`, or (`LITEPLUS_AUTH=1`) a remote client the gate let through: for routes whose Node handler treats both
/// alike (the visibility gates ran in `crate::visibility`).
pub fn served(req: &Request) -> bool {
    *terminals::SWITCHED && crate::local::is_served(req)
}
pub fn text(o: &Object, key: &str) -> Option<String> {
    match o.get(&units(key)) {
        Some(Json::Str(t)) if !t.is_empty() => Some(String::from_utf16_lossy(t)),
        _ => None,
    }
}
pub fn error(status: u16, body: &str) -> Response {
    let status = axum::http::StatusCode::from_u16(status).unwrap_or_default();
    (status, json(body.into())).into_response()
}

/// `resolveSessionId`.
pub fn resolve(id: &str) -> Option<String> {
    let aliases = ALIASES.lock().ok()?.clone();
    let store = STORE.lock().ok()?;
    liteplus_server::session_alias::follow(
        id,
        |k| store.get(&units(k)).is_some(),
        |k| aliases.get(k).cloned(),
    )
}
pub fn card(id: &str) -> Option<Object> {
    STORE.lock().ok()?.get(&units(id)).cloned()
}

/// `POST /api/sessions/:id/kill`.
pub async fn kill(State(node): State<Original>, req: Request) -> Response {
    let central = req
        .headers()
        .get("x-aasc-client-id")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.starts_with("mcp:"));
    let found = path_id(&req).filter(|_| served(&req) && !central);
    let found = found.and_then(|asked| Some((resolve(&asked)?, asked)));
    let remote = crate::local::is_gated_remote(&req);
    let (parts, body) = req.into_parts();
    let Ok(bytes) = crate::gate::read(body, MAX_BODY).await else {
        return axum::http::StatusCode::PAYLOAD_TOO_LARGE.into_response();
    };
    let parsed = json_text(&parts.headers, &bytes).and_then(|t| parse(&units(t)));
    // A remote client's body is judged here (the gate read it as Express does); the original refuses it.
    if remote {
        let express = match crate::local::express_body(&parts.headers, &bytes) {
            Ok(body) => body,
            Err(page) => return *page,
        };
        if let Some((status, refusal)) = session_edits::body_refusal("kill", express.as_ref()) {
            return error(status, &String::from_utf16_lossy(&stringify(&refusal)));
        }
    }
    // Not a central's: the terminal it names changes nothing (Node reads it for a central only).
    let confirmed = matches!(&parsed, Some(Json::Obj(o))
        if o.get(&units("confirm")) == Some(&Json::Bool(true))
            && (remote || o.get(&units("expectTerminalId")).is_none()));
    let outside = found.as_ref().map(|(id, _)| id.clone());
    let outside = outside.filter(|id| {
        id.starts_with("external-") && card(id).is_some_and(|c| text(&c, "terminalId").is_none())
    });
    let live = found.and_then(|(id, asked)| {
        let mem = card(&id)?;
        let terminal = text(&mem, "terminalId");
        // A card of a process AASC did not start has no terminal to close: not ours to signal.
        let cached = matches!(mem.get(&units("cachedPid")), Some(Json::Num(p)) if *p > 0.0);
        let owned = terminal.as_deref().is_some_and(terminals::exists);
        (owned || !cached).then_some((id, asked, mem, terminal))
    });
    let Some((id, asked, mem, terminal)) = live.filter(|_| confirmed) else {
        let res = original::proxy(State(node), Request::from_parts(parts, Body::from(bytes))).await;
        // An outside agent's card: Node found the same process and ended it.
        if let Some(id) = outside.filter(|_| confirmed && res.status().is_success()) {
            if let Ok(mut store) = STORE.lock() {
                store.kill_session(&units(&id), now_ms());
            }
            crate::broadcast::now(&units(&id));
        }
        return res;
    };
    if let Some(busy) = crate::restart::refuse_while_restarting(&id) {
        return busy;
    }
    // A restart that arrives while this waits must not re-link the card it is closing.
    let _closing = crate::restart::hold_closing(&id);
    // Unpinned before anything dies, so no client respawns it.
    if matches!(mem.get(&units("pinned")), Some(Json::Bool(true)))
        && let Ok(mut store) = STORE.lock()
    {
        session_edits::apply(&mut store, &units(&id), &Edit::Pinned(false));
    }
    let cached = match mem.get(&units("cachedPid")) {
        Some(Json::Num(p)) if *p > 1.0 => Some(*p as u32),
        _ => None,
    };
    let mut pid = None;
    let mut survived = false;
    if let Some(t) = terminal.clone() {
        // The terminal first: its shell must not go on to `|| claude` when the agent is stopped. The
        // agent is then ended by itself when the close did not reach it.
        let ended = tokio::task::spawn_blocking(move || {
            let own = cached.filter(|p| terminals::owns_process(&t, *p));
            terminals::close_and_wait(&t);
            let gone = own.is_none_or(liteplus_server::pty::terminate_tree);
            (own, gone)
        });
        let (own, gone) = ended.await.unwrap_or((None, false));
        (pid, survived) = (own, !gone);
    }
    if survived {
        let p = pid.unwrap_or_default();
        return error(
            500,
            &format!(
                "{{\"ok\":false,\"error\":\"Process {p} could not be terminated\",\"stillAlivePid\":{p}}}"
            ),
        );
    }
    let ops = STORE
        .lock()
        .ok()
        .and_then(|mut s| s.kill_session(&units(&id), now_ms()));
    if let Some(ops) = ops {
        terminals::close(&String::from_utf16_lossy(&ops));
    }
    if let Some(Ok(db)) = DB.as_ref().map(|d| d.lock()) {
        let args = [Val::Num(1.0), Val::Text(id.clone())];
        let _ = db.run("UPDATE sessions SET archived = ? WHERE id = ?", &args);
    }
    let renamed: Option<Units> = (asked != id).then(|| units(&asked));
    crate::broadcast::now_replacing(&units(&id), renamed.as_ref());
    let pid = pid.map_or(Json::Null, |p| Json::Num(f64::from(p)));
    let source = text(&mem, "source").unwrap_or_else(|| "ssh".into());
    let mut out = Object::default();
    for (k, v) in [
        ("ok", Json::Bool(true)),
        ("pid", pid.clone()),
        ("killedPid", pid),
        ("source", Json::Str(units(&source))),
        ("sessionId", Json::Str(units(&id))),
        (
            "terminalId",
            terminal.map_or(Json::Null, |t| Json::Str(units(&t))),
        ),
        ("processShared", Json::Bool(false)),
        ("sharedProcessPid", Json::Null),
    ] {
        out.set(units(k), v);
    }
    json(String::from_utf16_lossy(&stringify(&Json::Obj(out))))
}

/// `DELETE /api/sessions/:id`.
pub async fn delete(State(node): State<Original>, req: Request) -> Response {
    let found = path_id(&req).filter(|_| served(&req));
    let Some((id, asked)) = found.and_then(|asked| Some((resolve(&asked)?, asked))) else {
        return crate::edits::session_edit(State(node), req).await;
    };
    if let Some(busy) = crate::restart::refuse_while_restarting(&id) {
        return busy;
    }
    if let Some(mem) = card(&id) {
        for key in ["terminalId", "opsTerminalId"] {
            if let Some(t) = text(&mem, key) {
                terminals::close(&t);
            }
        }
    }
    let removed = match STORE.lock() {
        Ok(mut store) => store.delete_session(&units(&id), now_ms()),
        Err(_) => false,
    };
    // A closed card's screen saved at the last quit must not outlive it.
    crate::snapshot::forget_screen(&id);
    if let Ok(mut aliases) = ALIASES.lock() {
        let all = aliases.clone();
        aliases.retain(|alias, _| {
            let end =
                liteplus_server::session_alias::follow(alias, |k| k == id, |k| all.get(k).cloned());
            end.is_none()
        });
    }
    crate::hub::drop_control(&units(&id));
    crate::broadcast::removed(&units(&id));
    if asked != id {
        crate::broadcast::removed(&units(&asked));
    }
    json(format!("{{\"ok\":true,\"removed\":{removed}}}"))
}

/// `DELETE /api/terminals/:id`.
pub async fn close_terminal(State(node): State<Original>, req: Request) -> Response {
    match path_id(&req).filter(|id| served(&req) && terminals::exists(id)) {
        Some(id) => {
            terminals::close(&id);
            json("{\"ok\":true}".into())
        }
        None => original::proxy(State(node), req).await,
    }
}

/// `GET /api/terminals/:id/output`.
pub async fn output(State(node): State<Original>, req: Request) -> Response {
    let id = path_id(&req).filter(|id| served(&req) && terminals::exists(id));
    let Some(bytes) = id.and_then(|id| terminals::snapshot(&id)) else {
        return original::proxy(State(node), req).await;
    };
    if bytes.is_empty() {
        return error(404, "{\"error\":\"Terminal not found\"}");
    }
    let data = base64::engine::general_purpose::STANDARD.encode(bytes);
    json(format!("{{\"ok\":true,\"output\":\"{data}\"}}"))
}

/// `POST /api/terminals/:id/write` and `/prefill-output`: a non-empty `data` string.
pub async fn input(State(node): State<Original>, req: Request) -> Response {
    let prefill = req.uri().path().ends_with("/prefill-output");
    let remote = crate::local::is_gated_remote(&req) && !prefill;
    let id = path_id(&req).filter(|id| (mine(&req) || remote) && terminals::exists(id));
    let (parts, body) = req.into_parts();
    let Ok(bytes) = crate::gate::read(body, MAX_BODY).await else {
        return axum::http::StatusCode::PAYLOAD_TOO_LARGE.into_response();
    };
    let Some(id) = id else {
        return original::proxy(State(node), Request::from_parts(parts, Body::from(bytes))).await;
    };
    // `mayTypeInto`: a remote device types only as itself, and drives the session from then on.
    if remote {
        let client = crate::hub::remote_client_id(&parts.headers, &parts.uri.to_string());
        let session = crate::visibility::session_of_terminal(&id);
        let Some(session) = session.filter(|_| !client.is_empty()) else {
            return error(
                409,
                "{\"error\":\"This device was not recognised. Reload it and try again.\",\"code\":\"CONTROL_HELD\"}",
            );
        };
        crate::hub::note(&units(&session), &client, true);
    }
    let parsed = json_text(&parts.headers, &bytes);
    let data = match parsed.and_then(|t| parse(&units(t))) {
        Some(Json::Obj(o)) => match o.get(&units("data")) {
            Some(Json::Str(t)) if !t.is_empty() => Some(t.clone()),
            _ => None,
        },
        _ => None,
    };
    let Some(data) = data else {
        let what = if prefill { " (base64)" } else { "" };
        return error(
            400,
            &format!("{{\"error\":\"Missing or invalid \\\"data\\\" field{what}\"}}"),
        );
    };
    let text = String::from_utf16_lossy(&data);
    if prefill {
        terminals::prefill(&id, &text);
    } else if data.len() > MAX_WRITE {
        return error(400, "{\"error\":\"Data too large (max 50MB)\"}");
    } else {
        crate::readers::sent(&id, &text);
        terminals::write_input(&id, &text);
    }
    json("{\"ok\":true}".into())
}
