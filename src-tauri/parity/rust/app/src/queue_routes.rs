//! Switched mode's queue and saved-prompt writes, for plainly local requests: Rust keeps both, and tells the
//! windows itself. A remote device's are the original's, in the original's own copy, until it has its own socket.
use std::collections::HashSet;
use std::sync::{LazyLock, Mutex};

use axum::extract::{Request, State};
use axum::http::Method;
use axum::response::{IntoResponse, Response};
use liteplus_jsjson::{Json, Units, stringify, units};
use liteplus_server::db::{Db, Error};
use liteplus_server::queue_write::{self, Done};
use liteplus_server::snippets::{self, Revision};

use crate::desk::taken_if;
use crate::native::{ALIASES, DB, STORE, json, now_ms};
use crate::original::Original;

static REVISION: LazyLock<Mutex<Revision>> = LazyLock::new(Default::default);

/// Rust answers it: switched, with a database, plainly local or a remote client the gate let through.
pub fn ours(req: &Request) -> bool {
    DB.is_some() && crate::closing::served(req)
}

/// `GET` and `POST …/queue/sent`.
pub async fn sent(state: State<Original>, req: Request) -> Response {
    match ours(&req) {
        true => queue(state, req).await,
        false => crate::original::proxy(state, req).await,
    }
}

fn said(j: &Json) -> String {
    String::from_utf16_lossy(&stringify(j))
}

/// The change, then what the windows hear of it, in the order the changes were made.
fn answer(change: impl FnOnce(&Db) -> Result<Done, Error>) -> Response {
    let failed = || crate::closing::error(500, "{\"error\":\"Internal server error\"}");
    let Some(db) = DB.as_ref().and_then(|db| db.lock().ok()) else {
        return failed();
    };
    let Ok((status, body, told)) = change(&db) else {
        return failed();
    };
    if let Some(told) = told {
        crate::hub::send_all(&said(&told));
    }
    drop(db);
    match status {
        200 => json(said(&body)),
        _ => crate::closing::error(status, &said(&body)),
    }
}

fn given(body: &Json) -> Option<&Json> {
    Some(body).filter(|b| **b != Json::Null)
}

fn part(path: &str, at: usize) -> Option<String> {
    path.split('/').nth(at).and_then(crate::notes::decode)
}

/// The id a session goes by now, or itself; looked up before the database is held, which a hook takes after the cards.
fn now_called() -> impl Fn(&str) -> String {
    let aliases = ALIASES.lock().map(|a| a.clone()).unwrap_or_default();
    let cards = STORE.lock().map(|s| s.ids()).unwrap_or_default();
    let cards: HashSet<Units> = cards.into_iter().collect();
    move |id| {
        let is_card = |k: &str| cards.contains(&units(k));
        liteplus_server::session_alias::follow(id, is_card, |k| aliases.get(k).cloned())
            .unwrap_or_else(|| id.into())
    }
}

/// `PUT …/queue`, `POST …/queue/items`, `GET` and `POST …/queue/sent`.
pub async fn queue(State(node): State<Original>, req: Request) -> Response {
    let (parts, _, body) = match taken_if(node, req, true).await {
        Ok(taken) => taken,
        Err(answer) => return *answer,
    };
    let path = parts.uri.path().to_string();
    let Some(id) = part(&path, 3) else {
        return crate::closing::error(400, "{\"error\":\"Bad Request\"}");
    };
    let is_read = parts.method == Method::GET || parts.method == Method::HEAD;
    let last = path.trim_end_matches('/').rsplit('/').next();
    let last = last.unwrap_or_default().to_string();
    let work = move || {
        let body = given(&body);
        match last.as_str() {
            "items" => answer(|db| queue_write::append(db, &units(&id), body, now_ms())),
            "sent" => {
                let called = now_called();
                match is_read {
                    true => answer(|db| queue_write::sent(db, &called(&id), &called)),
                    false => answer(|db| queue_write::add_sent(db, &called(&id), body, now_ms())),
                }
            }
            _ => answer(|db| queue_write::put(db, &units(&id), body, now_ms())),
        }
    };
    blocking(work).await
}

async fn blocking(work: impl FnOnce() -> Response + Send + 'static) -> Response {
    match tokio::task::spawn_blocking(work).await {
        Ok(answer) => answer,
        Err(_) => axum::http::StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

/// The saved prompts: `GET` and `POST /api/snippets`, `PATCH` and `DELETE …/:id`, `POST …/:id/use`, `…/import`.
pub async fn saved(State(node): State<Original>, req: Request) -> Response {
    let (parts, _, body) = match taken_if(node, req, true).await {
        Ok(taken) => taken,
        Err(answer) => return *answer,
    };
    let path = parts.uri.path().to_string();
    let Some(id) =
        part(&path, 3).or_else(|| (path.matches('/').count() < 3).then_some(String::new()))
    else {
        return crate::closing::error(400, "{\"error\":\"Bad Request\"}");
    };
    let use_it = path.split('/').nth(4).is_some();
    blocking(move || {
        let Ok(mut rev) = REVISION.lock() else {
            return axum::http::StatusCode::INTERNAL_SERVER_ERROR.into_response();
        };
        let (rev, body, now) = (&mut *rev, given(&body), now_ms());
        match (&parts.method, id.as_str()) {
            (&Method::POST, "") => answer(|db| snippets::add(db, rev, body, now)),
            (&Method::POST, "import") if !use_it => {
                answer(|db| snippets::import(db, rev, body, now))
            }
            (&Method::POST, id) => answer(|db| snippets::used(db, rev, id, now)),
            (&Method::PATCH, id) => answer(|db| snippets::rename(db, rev, id, body, now)),
            (&Method::DELETE, id) => answer(|db| snippets::remove(db, rev, id, now)),
            _ => answer(|db| snippets::list(db, rev, now)),
        }
    })
    .await
}
