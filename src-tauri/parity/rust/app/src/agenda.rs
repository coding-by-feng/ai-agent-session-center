//! `/api/agenda` routes from the Rust history (`LITEPLUS_DB`), else the original's.
use axum::body::Body;
use axum::extract::{Path, Request, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use liteplus_jsjson::{Json, parse, stringify, units};
use liteplus_server::agenda::{self, Answer};
use liteplus_server::db::Db;

use crate::local::is_plain_local;
use crate::native::{DB, json, now_ms};
use crate::original::{self, Original};

/// What `express.json()` leaves in `req.body`: the JSON value, `None` (no JSON content type:
/// `undefined`), or `Pass` when body-parser itself would answer (bad JSON, a top-level
/// scalar under strict mode): the original answers those, and they change nothing.
/// `express.json({ limit: '50mb' })` in server/index.ts.
const EXPRESS_JSON_LIMIT: usize = 50 * 1024 * 1024;

pub(crate) enum Parsed {
    Body(Option<Json>),
    Pass,
    /// It did not come in whole: there is nothing to pass on.
    TooLarge,
}

pub(crate) async fn body(req: Request) -> (Parsed, Request) {
    let (parts, raw) = req.into_parts();
    // The proxy reads up to 64 MB; express.json's limit is 50 MB (its 413 is the original's to give).
    let Ok(bytes) = crate::gate::read(raw, 64 * 1024 * 1024).await else {
        return (Parsed::TooLarge, Request::from_parts(parts, Body::empty()));
    };
    if bytes.len() > EXPRESS_JSON_LIMIT {
        return (Parsed::Pass, Request::from_parts(parts, Body::from(bytes)));
    }
    let is_json = parts
        .headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|t| {
            t.split(';')
                .next()
                .unwrap_or("")
                .trim()
                .eq_ignore_ascii_case("application/json")
        })
        .unwrap_or(false);
    let rebuilt = || Request::from_parts(parts.clone(), Body::from(bytes.clone()));
    if !is_json {
        return (Parsed::Body(None), rebuilt());
    }
    let text = String::from_utf8_lossy(&bytes);
    let trimmed = text.trim_start();
    if text.is_empty() {
        return (Parsed::Body(Some(Json::Obj(Default::default()))), rebuilt());
    }
    if !trimmed.starts_with('{') && !trimmed.starts_with('[') {
        return (Parsed::Pass, rebuilt());
    }
    match tokio::task::block_in_place(|| parse(&units(&text))) {
        Some(v) => (Parsed::Body(Some(v)), rebuilt()),
        None => (Parsed::Pass, rebuilt()),
    }
}

pub(crate) fn answer((status, body): Answer) -> Response {
    let res = json(String::from_utf16_lossy(&stringify(&body)));
    (
        StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
        res,
    )
        .into_response()
}

fn local(req: &Request) -> Option<()> {
    is_plain_local(req).then_some(())
}

fn with_db(f: impl FnOnce(&Db) -> Answer) -> Option<Response> {
    let db = DB.as_ref()?.lock().ok()?;
    Some(answer(f(&db)))
}

/// Runs `f` with the request's body, or lets the original answer.
async fn with_body(
    node: Original,
    req: Request,
    f: impl FnOnce(&Db, Option<&Json>) -> Answer,
) -> Response {
    if DB.is_none() || !is_plain_local(&req) {
        return original::proxy(State(node), req).await;
    }
    let (parsed, req) = body(req).await;
    let answered = match parsed {
        Parsed::Body(b) => with_db(|db| f(db, b.as_ref())),
        Parsed::Pass => None,
        Parsed::TooLarge => return StatusCode::PAYLOAD_TOO_LARGE.into_response(),
    };
    match answered {
        Some(res) => res,
        None => original::proxy(State(node), req).await,
    }
}

fn completed_param(req: &Request) -> Option<String> {
    let q = req.uri().query()?;
    form_urlencoded::parse(q.as_bytes())
        .find(|(k, _)| k == "completed")
        .map(|(_, v)| v.into_owned())
}

pub async fn list(State(node): State<Original>, req: Request) -> Response {
    let completed = completed_param(&req);
    let list = |db: &Db| agenda::list(db, completed.as_deref());
    match local(&req).and_then(|()| with_db(list)) {
        Some(res) => res,
        None => original::proxy(State(node), req).await,
    }
}

pub async fn create(State(node): State<Original>, req: Request) -> Response {
    let id = uuid::Uuid::new_v4().to_string();
    with_body(node, req, |db, b| agenda::create(db, b, id, now_ms())).await
}

pub async fn update(
    State(node): State<Original>,
    Path(id): Path<String>,
    req: Request,
) -> Response {
    with_body(node, req, |db, b| agenda::update(db, &id, b, now_ms())).await
}

pub async fn delete(
    State(node): State<Original>,
    Path(id): Path<String>,
    req: Request,
) -> Response {
    match local(&req).and_then(|()| with_db(|db| agenda::delete(db, &id))) {
        Some(res) => res,
        None => original::proxy(State(node), req).await,
    }
}

pub async fn toggle(
    State(node): State<Original>,
    Path(id): Path<String>,
    req: Request,
) -> Response {
    match local(&req).and_then(|()| with_db(|db| agenda::toggle(db, &id, now_ms()))) {
        Some(res) => res,
        None => original::proxy(State(node), req).await,
    }
}
