//! SQLite read routes (`server/apiRouter.ts`): `/sessions/history`, `/db/sessions`, `/db/projects`.
//! They answer from the Rust history only when `LITEPLUS_DB` is set, else the original does.
use axum::extract::{Request, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use liteplus_jsjson::{Json, stringify};
use liteplus_server::db::SessionSearch;

use crate::local::is_plain_local;
use crate::native::{DB, json};
use crate::original::{self, Original};

/// Express's query parser (`querystring`): the first value of a key, `str()` in the router.
fn first(req: &Request, key: &str) -> Option<String> {
    let q = req.uri().query()?;
    form_urlencoded::parse(q.as_bytes())
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.into_owned())
}

/// `parseInt(text, 10)`: optional spaces and sign, then the leading digits; NaN without any.
fn parse_int(text: &str) -> f64 {
    let t = text.trim_start();
    let (sign, rest) = match t.as_bytes().first() {
        Some(b'-') => (-1.0, &t[1..]),
        Some(b'+') => (1.0, &t[1..]),
        _ => (1.0, t),
    };
    let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
    digits.parse::<f64>().map_or(f64::NAN, |n| sign * n)
}

/// `page ? parseInt(String(page), 10) || fallback : fallback`, clamped.
fn int(v: Option<String>, fallback: f64, max: f64) -> f64 {
    let n = v
        .filter(|v| !v.is_empty())
        .map_or(fallback, |v| parse_int(&v));
    let n = if n == 0.0 || n.is_nan() { fallback } else { n };
    n.clamp(1.0, max)
}

/// JS `Number(text)` for a non-empty query value (decimal only: no recorded hex or binary case).
fn number(text: &str) -> f64 {
    let t = text.trim();
    match t {
        "" => 0.0,
        "Infinity" | "+Infinity" => f64::INFINITY,
        "-Infinity" => f64::NEG_INFINITY,
        _ if t.chars().all(|c| c.is_ascii_digit() || "+-.eE".contains(c)) => {
            t.parse().unwrap_or(f64::NAN)
        }
        _ => f64::NAN,
    }
}

fn rows(result: Result<Vec<Json>, liteplus_server::db::Error>) -> Response {
    match result {
        Ok(rows) => json(String::from_utf16_lossy(&stringify(&Json::Arr(rows)))),
        Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, "Internal Server Error").into_response(),
    }
}

/// Runs `f` on the Rust history, or `None` when it is off or the request is not plainly local
/// (Node's `requireSharedHistory` / `requireLocalForHistory` decide those).
fn with_db(local: bool, f: impl FnOnce(&liteplus_server::db::Db) -> Response) -> Option<Response> {
    if !local {
        return None;
    }
    let db = DB.as_ref()?.lock().ok()?;
    Some(f(&db))
}

pub async fn sessions_history(State(node): State<Original>, req: Request) -> Response {
    // Node's `/sessions/:id` gate runs first for a remote client (`history` as the id).
    if DB.is_none() || !is_plain_local(&req) {
        return original::proxy(State(node), req).await;
    }
    let path = first(&req, "projectPath").filter(|p| !p.is_empty());
    if path
        .as_ref()
        .is_some_and(|p| p.encode_utf16().count() > 1024)
    {
        let body = r#"{"error":"Invalid projectPath"}"#.to_string();
        return (StatusCode::BAD_REQUEST, json(body)).into_response();
    }
    match with_db(is_plain_local(&req), |db| rows(db.history(path.as_deref()))) {
        Some(res) => res,
        None => original::proxy(State(node), req).await,
    }
}

pub async fn db_projects(State(node): State<Original>, req: Request) -> Response {
    match with_db(is_plain_local(&req), |db| rows(db.distinct_projects())) {
        Some(res) => res,
        None => original::proxy(State(node), req).await,
    }
}

/// The route's `searchSessions` parameters (kept out of the async fn: `Request` is not `Sync`).
fn session_search(req: &Request) -> SessionSearch {
    let some = |k: &str| first(req, k).filter(|v| !v.is_empty());
    SessionSearch {
        query: some("query"),
        project: some("project"),
        status: some("status"),
        date_from: some("dateFrom").map(|v| number(&v)),
        date_to: some("dateTo").map(|v| number(&v)),
        archived: some("archived"),
        sort_by: some("sortBy").unwrap_or_else(|| "started_at".into()),
        sort_dir: some("sortDir").unwrap_or_else(|| "desc".into()),
        page: int(first(req, "page"), 1.0, 1000.0),
        page_size: int(first(req, "pageSize"), 50.0, 200.0),
    }
}

pub async fn db_sessions(State(node): State<Original>, req: Request) -> Response {
    let search = session_search(&req);
    let answer = with_db(is_plain_local(&req), |db| {
        match db.search_sessions(&search) {
            Ok(result) => json(String::from_utf16_lossy(&stringify(&result))),
            Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, "Internal Server Error").into_response(),
        }
    });
    match answer {
        Some(res) => res,
        None => original::proxy(State(node), req).await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ints_as_js() {
        assert_eq!(parse_int(" 12abc"), 12.0);
        assert!(parse_int("abc").is_nan());
        assert_eq!(int(Some("0".into()), 50.0, 200.0), 50.0);
        assert_eq!(int(Some("-3".into()), 50.0, 200.0), 1.0);
        assert_eq!(int(Some("999".into()), 50.0, 200.0), 200.0);
        assert_eq!(int(None, 1.0, 1000.0), 1.0);
    }
}
