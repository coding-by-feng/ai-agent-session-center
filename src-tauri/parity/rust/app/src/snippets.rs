//! Saved prompts (`server/promptSnippets.ts`): `GET /api/snippets` answered by Rust for a plainly
//! local request, from a copy of Node's list. Node still makes every change and broadcasts the
//! whole list as `snippets_update`; the queue mirror's internal socket (`queues.rs`) seeds the copy
//! from `GET /api/snippets` and takes each newer revision. An accepted change's answer is held until
//! the copy has its revision.
use std::sync::Mutex;
use std::time::Duration;

use axum::body::Body;
use axum::extract::{Request, State};
use axum::response::Response;
use liteplus_jsjson::{Json, Object, Units, parse, stringify, units};

use crate::native::json;
use crate::original::{self, Original};

/// The list's revision and `GET /api/snippets`' answer for it.
static COPY: Mutex<Option<(f64, Units)>> = Mutex::new(None);

fn revision(o: &Object) -> Option<f64> {
    match o.get(&units("revision")) {
        Some(Json::Num(n)) => Some(*n),
        _ => None,
    }
}

/// `{ success: true, revision, snippets }` from a list (an answer or a broadcast), kept when its
/// revision is newer than the copy's (or `replace`, for the seed).
fn keep(o: &Object, replace: bool) -> bool {
    let (Some(rev), Some(snippets @ Json::Arr(_))) = (revision(o), o.get(&units("snippets")))
    else {
        return false;
    };
    let mut answer = Object::default();
    answer.set(units("success"), Json::Bool(true));
    answer.set(units("revision"), Json::Num(rev));
    answer.set(units("snippets"), snippets.clone());
    let Ok(mut copy) = COPY.lock() else {
        return false;
    };
    if replace || copy.as_ref().is_none_or(|(r, _)| rev > *r) {
        *copy = Some((rev, stringify(&Json::Obj(answer))));
    }
    true
}

/// The seed: Node's `GET /api/snippets` answer.
pub fn seed(text: &str) -> bool {
    matches!(parse(&units(text)), Some(Json::Obj(o)) if keep(&o, true))
}

/// A `snippets_update` broadcast; false when it can't be read (the copy is then out of step).
pub fn apply(msg: &Object) -> bool {
    keep(msg, false)
}

pub fn forget() {
    if let Ok(mut copy) = COPY.lock() {
        *copy = None;
    }
}

fn stored_revision() -> Option<f64> {
    COPY.lock().ok().and_then(|c| c.as_ref().map(|(r, _)| *r))
}

pub async fn read(State(node): State<Original>, req: Request) -> Response {
    if crate::queue_routes::ours(&req) {
        return crate::queue_routes::saved(State(node), req).await;
    }
    let answer = (crate::queues::live() && crate::local::is_plain_local(&req))
        .then(|| {
            COPY.lock()
                .ok()
                .and_then(|c| c.as_ref().map(|(_, a)| a.clone()))
        })
        .flatten();
    match answer {
        Some(a) => json(String::from_utf16_lossy(&a)),
        None => original::proxy(State(node), req).await,
    }
}

/// Any change (save, rename, use, delete, import): Node answers it, held until the copy has the
/// revision the answer names (at most a second).
pub async fn write(State(node): State<Original>, req: Request) -> Response {
    if crate::queue_routes::ours(&req) {
        return crate::queue_routes::saved(State(node), req).await;
    }
    let res = original::proxy(State(node), req).await;
    if !res.status().is_success() || !crate::queues::live() {
        return res;
    }
    let (head, body) = res.into_parts();
    let Ok(bytes) = crate::gate::read(body, 64 * 1024 * 1024).await else {
        return Response::from_parts(head, Body::empty());
    };
    let wanted = std::str::from_utf8(&bytes)
        .ok()
        .and_then(|t| match parse(&units(t)) {
            Some(Json::Obj(o)) => revision(&o),
            _ => None,
        });
    if let Some(wanted) = wanted {
        for _ in 0..500 {
            if stored_revision().is_some_and(|r| r >= wanted) || !crate::queues::live() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
    }
    Response::from_parts(head, Body::from(bytes))
}
