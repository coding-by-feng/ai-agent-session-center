//! Node's visibility gates for a remote client (`liteplus_server::remote_guard` says which one a request meets):
//! a session, terminal, note or upload reaches a phone or a signed-in browser elsewhere only through a session the
//! Mac shares (`remoteVisible`), and the Mac's own routes answer it like missing ones.
use axum::body::Body;
use axum::extract::Request;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use liteplus_jsjson::{Json, parse, units};
use liteplus_server::db::Val;
use liteplus_server::remote_guard::{Guard, guard};

use crate::native::{DB, STORE};

/// `canSeeSession(false, getSession(id))`: the session (aliases followed) is shared.
pub fn can_see(id: &str) -> bool {
    if id.is_empty() {
        return false;
    }
    let Some(resolved) = crate::closing::resolve(id) else {
        return false;
    };
    crate::closing::card(&resolved)
        .is_some_and(|c| matches!(c.get(&units("remoteVisible")), Some(Json::Bool(true))))
}

/// `sessionIdOfTerminal`: the session a terminal was opened for, else the card it is linked to.
pub fn session_of_terminal(terminal: &str) -> Option<String> {
    let store = STORE.lock().ok()?;
    let key = units(terminal);
    let owner = store
        .matching
        .linked
        .get(&key)
        .cloned()
        .or_else(|| store.on_terminal(&key))?;
    Some(String::from_utf16_lossy(&owner))
}

fn first_session(sql: &str, arg: Val) -> Option<String> {
    let db = DB.as_ref()?;
    let rows = db.lock().ok()?.all(sql, &[arg]).ok()?;
    let Some(Json::Obj(row)) = rows.first() else {
        return None;
    };
    match row.get(&units("session_id")) {
        Some(Json::Str(t)) if !t.is_empty() => Some(String::from_utf16_lossy(t)),
        _ => None,
    }
}

/// `db.getNoteSessionId(Number(id))` for an integer id.
fn note_owner(id: &str) -> Option<String> {
    let n = liteplus_server::notes::js_number(id);
    (n.fract() == 0.0 && n.is_finite())
        .then(|| first_session("SELECT session_id FROM notes WHERE id = ?", Val::Num(n)))
        .flatten()
}

fn media_owner(id: &str) -> Option<String> {
    first_session(
        "SELECT session_id FROM note_media WHERE id = ?",
        Val::Text(id.into()),
    )
}

fn refuse(status: StatusCode, body: &'static str) -> Response {
    (
        status,
        [(
            axum::http::header::CONTENT_TYPE,
            "application/json; charset=utf-8",
        )],
        body,
    )
        .into_response()
}

const HISTORY: &str = "{\"error\":\"Session history is only available on the host machine\",\"code\":\"HISTORY_HOST_ONLY\"}";

/// `requireVisibleFloatingOrigin` on the parsed body.
fn floating_ok(body: Option<&Json>) -> bool {
    let Some(Json::Obj(o)) = body else {
        return false;
    };
    let text = |k: &str| match o.get(&units(k)) {
        Some(Json::Str(t)) => Some(String::from_utf16_lossy(t)),
        _ => None,
    };
    let host_ok = match o.get(&units("spawnTerminalId")) {
        None => true,
        Some(Json::Str(_)) => text("spawnTerminalId")
            .and_then(|t| session_of_terminal(&t))
            .is_some_and(|s| can_see(&s)),
        Some(_) => false,
    };
    text("originSessionId").is_some_and(|s| can_see(&s)) && host_ok
}

/// The gate's answer for a remote request, or the request to go on with (its body read again when the floating
/// check needed it).
pub async fn check(req: Request) -> Result<Request, Box<Response>> {
    let path = req.uri().path();
    let rest = path.strip_prefix("/api").unwrap_or(path);
    let Some(g) = guard(req.method().as_str(), rest, req.uri().query()) else {
        return Ok(req);
    };
    let session_404 = "{\"error\":\"Session not found\"}";
    let refused = match g {
        Guard::ChatSession(id) => (!can_see(&id)).then(|| {
            refuse(
                StatusCode::NOT_FOUND,
                "{\"success\":false,\"error\":\"Session not found\"}",
            )
        }),
        Guard::Session(id) => (!can_see(&id)).then(|| refuse(StatusCode::NOT_FOUND, session_404)),
        Guard::LocalOnly => Some(refuse(StatusCode::NOT_FOUND, "{\"error\":\"Not found\"}")),
        Guard::DiskLocalOnly => Some(refuse(
            StatusCode::NOT_FOUND,
            "{\"ok\":false,\"error\":\"Not found\"}",
        )),
        Guard::Terminal(id) => (!session_of_terminal(&id).is_some_and(|s| can_see(&s)))
            .then(|| refuse(StatusCode::NOT_FOUND, "{\"error\":\"Terminal not found\"}")),
        Guard::SharedHistory(id) => (!can_see(&id)).then(|| refuse(StatusCode::FORBIDDEN, HISTORY)),
        Guard::HostHistory => Some(refuse(StatusCode::FORBIDDEN, HISTORY)),
        Guard::Note(id) => (!note_owner(&id).is_some_and(|s| can_see(&s)))
            .then(|| refuse(StatusCode::NOT_FOUND, "{\"error\":\"Note not found\"}")),
        Guard::Media(id) => (!media_owner(&id).is_some_and(|s| can_see(&s)))
            .then(|| refuse(StatusCode::NOT_FOUND, "{\"error\":\"Not found\"}")),
        Guard::Floating => {
            let (parts, body) = req.into_parts();
            let Ok(bytes) = crate::gate::read(body, 50 * 1024 * 1024).await else {
                return Err(Box::new(StatusCode::PAYLOAD_TOO_LARGE.into_response()));
            };
            // express.json read it first: a JSON body that doesn't parse is its 400, whatever the origin.
            let json = crate::local::is_json_kind(&parts.headers);
            let parsed = match json && !bytes.is_empty() {
                true => match std::str::from_utf8(&bytes)
                    .ok()
                    .and_then(|t| parse(&units(t)))
                {
                    Some(p) => Some(p),
                    None => return Ok(Request::from_parts(parts, Body::from(bytes))),
                },
                false => None,
            };
            if !floating_ok(parsed.as_ref()) {
                return Err(Box::new(refuse(StatusCode::NOT_FOUND, session_404)));
            }
            return Ok(Request::from_parts(parts, Body::from(bytes)));
        }
    };
    match refused {
        Some(r) => Err(Box::new(r)),
        None => Ok(req),
    }
}
