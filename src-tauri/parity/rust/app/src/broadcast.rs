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
/// The `replacesId` and the team a held update carries.
type Held = (Option<Units>, Option<Json>);
/// Sessions with an update waiting out its 250 ms.
static PENDING: LazyLock<Mutex<HashMap<Units, Held>>> = LazyLock::new(Default::default);

/// Held from reading a card to sending it, so what is sent last is what was true last. Taken before STORE.
static SENDING: Mutex<()> = Mutex::new(());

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
fn message(id: &[u16], replaces: Option<&Units>, team: Option<&str>) -> Option<String> {
    let store = STORE.lock().ok()?;
    let mut session = store.get(id)?.clone();
    drop(store);
    if let Some(r) = replaces {
        session.set(units("replacesId"), Json::Str(r.clone()));
    }
    let body = String::from_utf16_lossy(&stringify(&Json::Obj(session)));
    let team = team.map(|t| format!(",\"team\":{t}")).unwrap_or_default();
    Some(format!(
        "{{\"type\":\"session_update\",\"session\":{body}{team}}}"
    ))
}

/// Now (a new card: `broadcastAsync`).
pub fn now(id: &[u16]) {
    now_replacing(id, None);
}

/// Now, naming the old id the card was asked for by.
pub fn now_replacing(id: &[u16], replaces: Option<&Units>) {
    let _sending = SENDING.lock();
    if let Some(m) = message(id, replaces, None) {
        send_all(&m);
    }
}

/// This card, as given.
pub fn card(session: liteplus_jsjson::Object) {
    let _sending = SENDING.lock();
    let body = String::from_utf16_lossy(&stringify(&Json::Obj(session)));
    send_all(&format!(
        "{{\"type\":\"session_update\",\"session\":{body}}}"
    ));
}

/// `{type:'session_removed', sessionId}`.
pub fn removed(id: &[u16]) {
    let _sending = SENDING.lock();
    let id = String::from_utf16_lossy(&stringify(&Json::Str(id.to_vec())));
    send_all(&format!(
        "{{\"type\":\"session_removed\",\"sessionId\":{id}}}"
    ));
}

/// `{type:'chat_grew', sessionId}`.
pub fn chat_grew(id: &[u16]) {
    let id = String::from_utf16_lossy(&stringify(&Json::Str(id.to_vec())));
    send_all(&format!("{{\"type\":\"chat_grew\",\"sessionId\":{id}}}"));
}

/// After 250 ms, merged with any other update for the session meanwhile.
pub fn schedule(id: Units, replaces: Option<Units>, team: Option<Json>) {
    let Ok(mut pending) = PENDING.lock() else {
        return;
    };
    if let Some(held) = pending.get_mut(&id) {
        if held.0.is_none() {
            held.0 = replaces;
        }
        if team.is_some() {
            held.1 = team;
        }
        return;
    }
    pending.insert(id.clone(), (replaces, team));
    drop(pending);
    tokio::spawn(async move {
        tokio::time::sleep(THROTTLE).await;
        let held = PENDING.lock().ok().and_then(|mut p| p.remove(&id));
        let Some((replaces, team)) = held else { return };
        let team = team.map(|t| String::from_utf16_lossy(&stringify(&t)));
        let _sending = SENDING.lock();
        if let Some(m) = message(&id, replaces.as_ref(), team.as_deref()) {
            send_all(&m);
        }
        if let Some(t) = team {
            send_all(&format!("{{\"type\":\"team_update\",\"team\":{t}}}"));
        }
    });
}
