//! Rooms (`server/roomsRouter.ts`): the mirror lives in Rust. `GET /api/rooms` is answered here for a
//! plainly local request (a remote device's cut needs session visibility: the original answers it);
//! an accepted `PUT /api/rooms` is applied to the Rust mirror too. Room changes from other devices
//! (`POST /api/rooms/ops`) go to the workspace writer over the WebSocket, still the original's.
use std::sync::{LazyLock, Mutex};

use axum::body::{Body, to_bytes};
use axum::extract::{Request, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use liteplus_jsjson::{Json, Object, Units, parse, stringify, units};
use liteplus_server::rooms::{Mirror, local_view, parse_room_list};

use crate::native::{STORE, json};
use crate::original::{self, Original};

/// The mirror, seeded from `$LITEPLUS_DATA_DIR/workspace-snapshot.json` (no folder: no seed).
pub static MIRROR: LazyLock<Mutex<Mirror>> = LazyLock::new(|| {
    let seed = std::env::var_os("LITEPLUS_DATA_DIR")
        .map(|d| std::path::PathBuf::from(d).join("workspace-snapshot.json"));
    let mut mirror = Mirror::default();
    mirror.seed = seed;
    Mutex::new(mirror)
});

/// `roomsService.republish()`: a new revision (the original sends the new cuts).
pub fn republish() {
    if let Ok(mut m) = MIRROR.lock() {
        m.touch();
    }
}

/// The rooms as this machine sees them, with the revision.
pub fn current_local() -> (Vec<Json>, f64) {
    let (rooms, revision) = MIRROR.lock().map(|mut m| m.get()).unwrap_or_default();
    let store = STORE.lock();
    let current = |id: &Units| -> Option<Units> {
        let store = store.as_ref().ok()?;
        match store.get(id)?.get(&units("sessionId")) {
            Some(Json::Str(s)) => Some(s.clone()),
            _ => None,
        }
    };
    (local_view(&rooms, &current), revision)
}

pub async fn get_rooms(State(node): State<Original>, req: Request) -> Response {
    if !crate::local::is_plain_local(&req) {
        return original::proxy(State(node), req).await;
    }
    let (rooms, revision) = current_local();
    let mut o = Object::default();
    o.set(units("ok"), Json::Bool(true));
    o.set(units("rooms"), Json::Arr(rooms));
    o.set(units("revision"), Json::Num(revision));
    json(String::from_utf16_lossy(&stringify(&Json::Obj(o))))
}

pub async fn put_rooms(State(node): State<Original>, req: Request) -> Response {
    let (parts, body) = req.into_parts();
    let Ok(bytes) = to_bytes(body, 51 * 1024 * 1024).await else {
        return (StatusCode::PAYLOAD_TOO_LARGE, "payload too large").into_response();
    };
    let res = original::proxy(
        State(node),
        Request::from_parts(parts, Body::from(bytes.clone())),
    )
    .await;
    if !res.status().is_success() {
        return res;
    }
    let rooms = std::str::from_utf8(&bytes)
        .ok()
        .and_then(|t| parse(&units(t)))
        .and_then(|b| parse_room_list(&b));
    if let (Some(rooms), Ok(mut m)) = (rooms, MIRROR.lock()) {
        m.set(rooms);
    }
    res
}
