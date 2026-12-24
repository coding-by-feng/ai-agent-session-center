//! Rooms (`server/roomsRouter.ts`): the mirror lives in Rust. `GET /api/rooms` is answered here for a
//! plainly local request (a remote device's cut needs session visibility: the original answers it).
//! Switched, a local `PUT /api/rooms` is Rust's, which tells the original too for the remote devices, and a local
//! change (`POST /api/rooms/ops`) goes to the workspace writer. Not switched, an accepted PUT is followed.
use std::sync::{LazyLock, Mutex};

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use liteplus_jsjson::{Json, Object, Units, parse, stringify, units};
use liteplus_server::rooms::{
    Budget, Mirror, Refusal, check_op, local_view, parse_room_list, parse_room_op,
};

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

/// `roomsService.republish()`: a new revision, told to everyone here (the original sends the remote cuts).
pub fn republish() {
    if let Ok(mut m) = MIRROR.lock() {
        m.touch();
    }
    publish();
}

/// `{type:'rooms_update', revision, rooms}`.
fn publish() {
    let (rooms, revision) = current_local();
    let mut o = Object::default();
    o.set(units("type"), Json::Str(units("rooms_update")));
    o.set(units("revision"), Json::Num(revision));
    o.set(units("rooms"), Json::Arr(rooms));
    crate::hub::send_all(&String::from_utf16_lossy(&stringify(&Json::Obj(o))));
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

/// The remote devices read the original's list: it is given each one, in the order they came.
static REMOTE: LazyLock<tokio::sync::mpsc::UnboundedSender<(Original, Request)>> =
    LazyLock::new(|| {
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<(Original, Request)>();
        tokio::spawn(async move {
            while let Some((node, req)) = rx.recv().await {
                let _ = original::proxy(State(node), req).await;
            }
        });
        tx
    });

/// A switched local `PUT /api/rooms`.
async fn set_rooms(node: Original, req: Request) -> Response {
    let (parts, bytes, body) = match crate::desk::taken(node.clone(), req).await {
        Ok(taken) => taken,
        Err(answer) => return *answer,
    };
    let client = crate::hub::client_id(&parts.headers);
    if crate::hub::presence(|p| p.can_write(&client)) != Some(true) {
        return crate::closing::error(409, "{\"ok\":false,\"error\":\"not-workspace-writer\"}");
    }
    let Some(rooms) = parse_room_list(&body) else {
        return crate::closing::error(400, "{\"ok\":false,\"error\":\"Invalid room list\"}");
    };
    let copy = Request::from_parts(parts, Body::from(bytes));
    let set = MIRROR.lock().map(|mut m| {
        let set = m.set(rooms);
        let _ = REMOTE.send((node, copy));
        set
    });
    let (changed, revision) = set.unwrap_or_default();
    if changed {
        publish();
    }
    let mut o = Object::default();
    o.set(units("ok"), Json::Bool(true));
    o.set(units("revision"), Json::Num(revision));
    crate::desk::answer(o)
}

static BUDGET: LazyLock<Mutex<Budget>> = LazyLock::new(Default::default);

/// `POST /api/rooms/ops`.
pub async fn ops(State(node): State<Original>, req: Request) -> Response {
    let (parts, _, body) = match crate::desk::taken(node, req).await {
        Ok(taken) => taken,
        Err(answer) => return *answer,
    };
    let refuse = |status, why: &str| {
        crate::closing::error(status, &format!("{{\"ok\":false,\"error\":\"{why}\"}}"))
    };
    let client = crate::hub::client_id(&parts.headers);
    let key = match client.is_empty() {
        true => "ip:".into(),
        false => String::from_utf16_lossy(&client),
    };
    let now = crate::native::now_ms();
    if BUDGET.lock().is_ok_and(|mut b| b.is_over(&key, now)) {
        return refuse(429, "Too many room changes; try again in a moment");
    }
    let Some(op) = parse_room_op(&body) else {
        return refuse(400, "Invalid room change");
    };
    let rooms = MIRROR.lock().map(|mut m| m.get().0).unwrap_or_default();
    let lookup = |id: &Units| {
        let id = crate::closing::resolve(&String::from_utf16_lossy(id))?;
        match crate::closing::card(&id)?.get(&units("sessionId")) {
            Some(Json::Str(id)) => Some((id.clone(), true)),
            _ => None,
        }
    };
    let op = match check_op(&op, &rooms, true, &lookup) {
        Ok(op) => op,
        Err(Refusal::Session) => return refuse(404, "Session not found"),
        Err(Refusal::Room) => return refuse(404, "Room not found"),
        Err(Refusal::Hidden) => return refuse(409, "room-has-hidden-sessions"),
    };
    let id = uuid::Uuid::new_v4().to_string();
    let mut said = Object::default();
    said.set(units("type"), Json::Str(units("room_op")));
    said.set(units("opId"), Json::Str(units(&id)));
    said.set(units("op"), Json::Obj(op));
    let said = String::from_utf16_lossy(&stringify(&Json::Obj(said)));
    let writer = crate::hub::presence(|p| p.writer().cloned()).flatten();
    if writer.is_none_or(|w| crate::hub::send_to(&w, &said) == 0) {
        return refuse(409, "no-writer");
    }
    (
        StatusCode::ACCEPTED,
        json(format!("{{\"ok\":true,\"opId\":\"{id}\"}}")),
    )
        .into_response()
}

pub async fn put_rooms(State(node): State<Original>, req: Request) -> Response {
    if crate::closing::mine(&req) {
        return set_rooms(node, req).await;
    }
    let (parts, body) = req.into_parts();
    let Ok(bytes) = crate::gate::read(body, 51 * 1024 * 1024).await else {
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
