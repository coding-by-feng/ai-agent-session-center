//! The per-session setters (`PUT /api/sessions/:id/<title|remark|…>`, `POST /api/sessions/share-all`,
//! `PUT /api/pinned-order`): the original still validates, answers and broadcasts the change (it owns
//! the WebSocket); a change it accepted is applied to the Rust store too, so `/api/sessions` stays
//! the same. Any other action under `/api/sessions/:id/` is only proxied.
use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use liteplus_jsjson::{Json, Object, parse, units};
use liteplus_server::db::Val;
use liteplus_server::session_edits;

use crate::native::{DB, STORE};
use crate::original::{self, Original};

/// Above `express.json({ limit: '50mb' })`, so the original answers an oversized body itself.
const MAX_BODY: usize = 51 * 1024 * 1024;

/// The route's session id (decoded, as Express's `req.params.id`) and its action segment.
fn target(path: &str) -> Option<(String, String)> {
    let rest = path.strip_prefix("/api/")?;
    let parts: Vec<&str> = rest.split('/').collect();
    let decode = |s: &str| {
        percent_encoding::percent_decode_str(s)
            .decode_utf8()
            .ok()
            .map(|c| c.into_owned())
    };
    match parts.as_slice() {
        ["sessions", "share-all"] => Some((String::new(), "share-all".into())),
        ["sessions", "clear-all"] => Some((String::new(), "clear-all".into())),
        ["sessions", id] => Some((decode(id)?, "delete".into())),
        ["pinned-order"] => Some((String::new(), "pinned-order".into())),
        ["sessions", id, action] => Some((decode(id)?, (*action).to_string())),
        _ => None,
    }
}

/// `POST /api/sessions/clear-all`, Rust's own once switched.
pub async fn clear_all(state: State<Original>, req: Request) -> Response {
    match crate::closing::mine(&req) {
        true => crate::desk::clear_all(state, req).await,
        false => session_edit(state, req).await,
    }
}

pub async fn session_edit(State(node): State<Original>, req: Request) -> Response {
    let remote = !crate::local::is_plain_local(&req);
    // A remote client the gate let through: Rust's cards answer it here, with Node's remote rules.
    let gated = crate::local::is_gated_remote(&req);
    let is_delete = req.method() == axum::http::Method::DELETE;
    let path = req.uri().path().to_string();
    let (parts, body) = req.into_parts();
    let Ok(bytes) = crate::gate::read(body, MAX_BODY).await else {
        return (StatusCode::PAYLOAD_TOO_LARGE, "payload too large").into_response();
    };
    // The original's own checks come first in what it refuses; the Rust cards it does not have are set here.
    if (!remote || gated)
        && !is_delete
        && let Some((id, action)) = target(&path)
        && let Some(res) =
            crate::setters::apply(&node, &parts.headers, &id, &action, &bytes, gated).await
    {
        return res;
    }
    let node_copy = node.clone();
    let res = original::proxy(
        State(node),
        Request::from_parts(parts, Body::from(bytes.clone())),
    )
    .await;
    if !res.status().is_success() {
        return res;
    }
    let Some((id, action)) = target(&path) else {
        return res;
    };
    let body = match std::str::from_utf8(&bytes)
        .ok()
        .and_then(|t| parse(&units(t)))
    {
        Some(Json::Obj(o)) => o,
        _ => Object::default(),
    };
    // `deleteSessionFromMemory` / `clearAllSessions`: Node closed the terminals; Rust has none yet.
    if action == "clear-all" || (action == "delete" && is_delete) {
        if let Ok(mut store) = STORE.lock() {
            if action == "clear-all" {
                store.clear();
            } else {
                store.delete_session(&units(&id), crate::native::now_ms());
            }
        }
        crate::hub::drop_control(&units(&id));
        if is_delete {
            crate::broadcast::removed(&units(&id));
        }
        return res;
    }
    if action == "muted" || action == "alerted" {
        follow_alert_level(&node_copy, &id).await;
        return res;
    }
    let Some(edit) = session_edits::from_route(&action, &body, remote) else {
        return res;
    };
    let mut republish = action == "remote-visible";
    let write = match STORE.lock() {
        Ok(mut store) => {
            if action == "share-all" {
                republish = session_edits::unshared_open(&store) > 0;
            }
            session_edits::apply(&mut store, &units(&id), &edit)
        }
        Err(_) => None,
    };
    // Rooms name their sessions, so sharing re-cuts every device's copy under a new revision.
    if republish {
        crate::rooms::republish();
    }
    save(&id, write);
    res
}

/// The SQLite half of a setter.
pub fn save(id: &str, write: Option<(&'static str, liteplus_jsjson::Units)>) {
    if let (Some((column, value)), Some(db)) = (write, DB.as_ref())
        && let Ok(db) = db.lock()
    {
        let value = String::from_utf16_lossy(&value);
        // `updateSessionTitle`: `title || ''`; `updateSessionRemark`: `remark || null`.
        let (sql, v) = match (column, value.is_empty()) {
            ("title", _) => (
                "UPDATE sessions SET title = ? WHERE id = ?",
                Val::Text(value),
            ),
            (_, true) => ("UPDATE sessions SET remark = ? WHERE id = ?", Val::Null),
            (_, false) => (
                "UPDATE sessions SET remark = ? WHERE id = ?",
                Val::Text(value),
            ),
        };
        let _ = db.run(sql, &[v, Val::Text(id.into())]);
    }
}

/// The Mute and Alert switches pick a level from the session's room and the alert-level table, both
/// still the original's: the level it chose is read back and applied the way `setSessionAlertLevel`
/// does, when it differs from the Rust card's (an unchanged switch sets nothing).
async fn follow_alert_level(node: &Original, id: &str) {
    let Some(text) = node.get_text("/api/sessions").await else {
        return;
    };
    let Some(Json::Obj(all)) = parse(&units(&text)) else {
        return;
    };
    let Some(Json::Obj(theirs)) = all.get(&units(id)) else {
        return;
    };
    let keys = ["alertLevel", "muted", "alerted"];
    let Ok(mut store) = STORE.lock() else { return };
    let Some(ours) = store.get(&units(id)) else {
        return;
    };
    if keys
        .iter()
        .all(|k| ours.get(&units(k)) == theirs.get(&units(k)))
    {
        return;
    }
    let level = match theirs.get(&units("alertLevel")) {
        Some(Json::Str(l)) => Some(l.clone()),
        _ => None,
    };
    session_edits::apply(
        &mut store,
        &units(id),
        &session_edits::Edit::AlertLevel(level),
    );
}
