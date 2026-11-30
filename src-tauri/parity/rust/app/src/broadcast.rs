//! Switched mode's `session_update`s for Rust-owned cards, sent on the relayed sockets of plainly
//! local dashboards only (a remote socket gets none from Rust: session visibility is not ported,
//! so it fails closed). A hook's update is held 250 ms per session and merged, keeping the
//! one-shot `replacesId` (`scheduleBroadcast` + `coalesceSessionUpdate`).
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

use liteplus_jsjson::{Json, Units, stringify, units};
use tokio::sync::mpsc::UnboundedSender;

use crate::native::STORE;

const THROTTLE: std::time::Duration = std::time::Duration::from_millis(250);

static CLIENTS: LazyLock<Mutex<Vec<UnboundedSender<String>>>> = LazyLock::new(Default::default);
/// Sessions with an update waiting out its 250 ms, and the `replacesId` it carries.
static PENDING: LazyLock<Mutex<HashMap<Units, Option<Units>>>> = LazyLock::new(Default::default);

/// A plainly local dashboard socket's outgoing queue.
pub fn register(tx: UnboundedSender<String>) {
    if let Ok(mut c) = CLIENTS.lock() {
        c.push(tx);
    }
}

fn send_all(text: &str) {
    if let Ok(mut c) = CLIENTS.lock() {
        c.retain(|tx| tx.send(text.to_string()).is_ok());
    }
}

/// `{type:'session_update', session}` with the session as it is now.
fn message(id: &[u16], replaces: Option<&Units>) -> Option<String> {
    let store = STORE.lock().ok()?;
    let mut session = store.get(id)?.clone();
    drop(store);
    if let Some(r) = replaces {
        session.set(units("replacesId"), Json::Str(r.clone()));
    }
    let body = String::from_utf16_lossy(&stringify(&Json::Obj(session)));
    Some(format!(
        "{{\"type\":\"session_update\",\"session\":{body}}}"
    ))
}

/// Now (a new card: `broadcastAsync`).
pub fn now(id: &[u16]) {
    if let Some(m) = message(id, None) {
        send_all(&m);
    }
}

/// After 250 ms, merged with any other update for the session meanwhile.
pub fn schedule(id: Units, replaces: Option<Units>) {
    let Ok(mut pending) = PENDING.lock() else {
        return;
    };
    if let Some(held) = pending.get_mut(&id) {
        if held.is_none() {
            *held = replaces;
        }
        return;
    }
    pending.insert(id.clone(), replaces);
    drop(pending);
    tokio::spawn(async move {
        tokio::time::sleep(THROTTLE).await;
        let held = PENDING.lock().ok().and_then(|mut p| p.remove(&id));
        if let Some(replaces) = held
            && let Some(m) = message(&id, replaces.as_ref())
        {
            send_all(&m);
        }
    });
}
