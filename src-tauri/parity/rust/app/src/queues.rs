//! The shared prompt queue's reads (`GET /api/sessions/:id/queue`, `GET /api/queues`), answered
//! by Rust for a plainly local request from its copy of Node's `session_queues`. Node still writes
//! every queue (the PUT and append routes, MCP centrals) and broadcasts each write as
//! `queue_update`; one internal socket to Node (anonymous: no client id, so presence never counts
//! it) seeds the copy from `GET /api/queues` and applies each update. Until it is connected and
//! seeded, or once it drops, the reads go to Node. Switched, Rust keeps the queues (`queue_routes.rs`). Saved prompts ride the same socket (`snippets.rs`).
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use axum::extract::{Request, State};
use axum::response::Response;
use futures_util::StreamExt;
use liteplus_jsjson::{Json, Units, parse, stringify, units};
use liteplus_server::queue_mirror;
use tokio_tungstenite::tungstenite::Message;

use crate::native::{DB, json};
use crate::original::{self, Original};

/// The copy is in step with Node: connected, seeded, and no update failed to apply.
static LIVE: AtomicBool = AtomicBool::new(false);

fn seed(list: &str) -> bool {
    let Some(Json::Obj(o)) = parse(&units(list)) else {
        return false;
    };
    let Some(Json::Arr(queues)) = o.get(&units("queues")) else {
        return false;
    };
    DB.as_ref()
        .and_then(|db| db.lock().ok())
        .is_some_and(|db| queue_mirror::replace_all(&db, queues).is_ok())
}

fn on_message(text: &str) -> bool {
    let Some(Json::Obj(msg)) = parse(&units(text)) else {
        return true;
    };
    if msg.get(&units("type")) == Some(&Json::Str(units("snippets_update"))) {
        return crate::snippets::apply(&msg);
    }
    if msg.get(&units("type")) != Some(&Json::Str(units("queue_update"))) {
        return true;
    }
    DB.as_ref()
        .and_then(|db| db.lock().ok())
        .is_some_and(|db| queue_mirror::apply(&db, &msg).is_ok())
}

/// One connection's life: open, seed, follow; returns when it ends or falls out of step.
async fn follow(node: &Original) {
    let Ok((mut socket, _)) = tokio_tungstenite::connect_async(node.ws_url("/")).await else {
        return;
    };
    // Updates sent while the list is read wait in the socket and are applied after it, newer only.
    let Some(list) = node.get_text("/api/queues").await else {
        return;
    };
    if !seed(&list) {
        return;
    }
    // Saved prompts ride the same socket (snippets.rs).
    let Some(snippets) = node.get_text("/api/snippets").await else {
        return;
    };
    if !crate::snippets::seed(&snippets) {
        return;
    }
    LIVE.store(true, Ordering::SeqCst);
    while let Some(Ok(frame)) = socket.next().await {
        match frame {
            Message::Text(t) if !on_message(t.as_str()) => break,
            Message::Close(_) => break,
            _ => {}
        }
    }
    LIVE.store(false, Ordering::SeqCst);
    crate::snippets::forget();
}

/// Whether the copies (queues, saved prompts) are in step with Node.
pub fn live() -> bool {
    LIVE.load(Ordering::SeqCst)
}

/// Keeps the copy in step for the life of the front door (reconnecting every second after a drop).
pub fn start(node: Original) {
    // Switched, the queues and the saved prompts are Rust's own.
    if DB.is_none() || *crate::terminals::SWITCHED {
        return;
    }
    tokio::spawn(async move {
        loop {
            follow(&node).await;
            LIVE.store(false, Ordering::SeqCst);
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    });
}

fn answered(req: &Request) -> bool {
    let served = DB.is_some() && *crate::terminals::SWITCHED && crate::local::is_served(req);
    served || LIVE.load(Ordering::SeqCst) && crate::local::is_served(req)
}

/// A remote client sees only the queues of sessions shared with it.
fn visible_only(body: Units) -> Units {
    let Some(Json::Obj(mut o)) = parse(&body) else {
        return body;
    };
    if let Some(Json::Arr(rows)) = o.get(&units("queues")) {
        let kept = rows
            .iter()
            .filter(|r| match r {
                Json::Obj(r) => match r.get(&units("sessionId")) {
                    Some(Json::Str(id)) => {
                        crate::visibility::can_see(&String::from_utf16_lossy(id))
                    }
                    _ => false,
                },
                _ => false,
            })
            .cloned()
            .collect();
        o.set(units("queues"), Json::Arr(kept));
    }
    stringify(&Json::Obj(o))
}

pub async fn one(State(node): State<Original>, req: Request) -> Response {
    let id = req
        .uri()
        .path()
        .split('/')
        .nth(3)
        .and_then(crate::notes::decode);
    let body = match (answered(&req), id) {
        (true, Some(id)) => DB
            .as_ref()
            .and_then(|db| db.lock().ok())
            .and_then(|db| queue_mirror::get(&db, &id).ok()),
        _ => None,
    };
    match body {
        Some(b) => json(String::from_utf16_lossy(&b)),
        None => original::proxy(State(node), req).await,
    }
}

pub async fn list(State(node): State<Original>, req: Request) -> Response {
    let remote = crate::local::is_gated_remote(&req);
    let body = answered(&req)
        .then(|| {
            DB.as_ref()
                .and_then(|db| db.lock().ok())
                .and_then(|db| queue_mirror::all(&db).ok())
        })
        .flatten()
        .map(|b| if remote { visible_only(b) } else { b });
    match body {
        Some(b) => json(String::from_utf16_lossy(&b)),
        None => original::proxy(State(node), req).await,
    }
}

/// A save (`PUT /api/sessions/:id/queue`) or an append (`POST …/queue/items`): Node writes it, and
/// its answer is held until the copy has the version it names (at most a second), so a window that
/// reads right after its own save gets that save.
pub async fn write(State(node): State<Original>, req: Request) -> Response {
    if crate::queue_routes::ours(&req) {
        return crate::queue_routes::queue(State(node), req).await;
    }
    let id = req
        .uri()
        .path()
        .split('/')
        .nth(3)
        .and_then(crate::notes::decode);
    let res = original::proxy(State(node), req).await;
    let (Some(id), true) = (id, res.status().is_success() && LIVE.load(Ordering::SeqCst)) else {
        return res;
    };
    let (head, body) = res.into_parts();
    let Ok(bytes) = crate::gate::read(body, 64 * 1024 * 1024).await else {
        return Response::from_parts(head, axum::body::Body::empty());
    };
    let version = std::str::from_utf8(&bytes)
        .ok()
        .and_then(|t| match parse(&units(t)) {
            Some(Json::Obj(o)) => match o.get(&units("updatedAt")) {
                Some(Json::Num(n)) => Some(*n),
                _ => None,
            },
            _ => None,
        });
    if let Some(version) = version {
        let id = units(&id);
        for _ in 0..500 {
            let stored = DB
                .as_ref()
                .and_then(|db| db.lock().ok())
                .and_then(|db| queue_mirror::stored_version(&db, &id));
            if stored.is_some_and(|v| v >= version) || !LIVE.load(Ordering::SeqCst) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
    }
    Response::from_parts(head, axum::body::Body::from(bytes))
}
