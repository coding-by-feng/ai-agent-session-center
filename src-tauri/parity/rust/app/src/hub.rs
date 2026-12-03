//! Switched mode's WebSocket clients (`wsManager.ts`): the plainly local dashboards, which device each one is, what
//! they are told, and what their frames do. A remote device's socket is still the original's.
use std::collections::BTreeSet;
use std::sync::{LazyLock, Mutex, MutexGuard};

use axum::http::HeaderMap;
use liteplus_jsjson::{Json, Object, Units, stringify, units};
use liteplus_server::dialog_close::strip_replies;
use liteplus_server::frames::{self, Frame};
use liteplus_server::presence::{self, Presence};
use tokio::sync::mpsc::UnboundedSender;

use crate::native::{STORE, now_ms};
use crate::terminals;

/// `MAX_WS_CONNECTIONS`.
const MAX_CLIENTS: usize = 50;
const MAX_CLIENT_ID: usize = 128;
const MAX_LABEL: usize = 200;

/// Which device a socket says it is.
#[derive(Default)]
pub struct Identity {
    client: Units,
    label: Units,
    cli: bool,
}

struct Client {
    seq: u64,
    client: Units,
    cli: bool,
    tx: UnboundedSender<String>,
    /// The terminals it asked for (`_terminalIds`): one that ended meanwhile is still among them.
    terms: BTreeSet<String>,
}

#[derive(Default)]
struct Hub {
    clients: Vec<Client>,
    presence: Presence,
    next: u64,
}

/// Taken last: nothing else is locked while it is held.
static HUB: LazyLock<Mutex<Hub>> = LazyLock::new(Default::default);

/// How many events there were (`eventSeq`). Node also keeps the last 500 of them for a `replay`, and sends them
/// with no `type`, so no client reads them: here none are kept.
static EVENTS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

pub fn event() {
    EVENTS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
}

/// `eventSeq`, for the saved snapshot.
pub fn events() -> u64 {
    EVENTS.load(std::sync::atomic::Ordering::SeqCst)
}

/// A restart continues the saved `eventSeq`.
pub fn set_events(n: u64) {
    EVENTS.store(n, std::sync::atomic::Ordering::SeqCst);
}

fn hub() -> Option<MutexGuard<'static, Hub>> {
    HUB.lock().ok()
}

/// What a header says, as Node reads it: each byte a character.
fn header(headers: &HeaderMap, name: &str) -> Units {
    let bytes = headers.get(name).map_or(&[][..], |v| v.as_bytes());
    bytes.iter().map(|b| u16::from(*b)).collect()
}

fn first(mut t: Units, max: usize) -> Units {
    t.truncate(max);
    t
}

/// `clientIdFromRequest`, for this computer.
pub fn client_id(headers: &HeaderMap) -> Units {
    first(header(headers, "x-aasc-client-id"), MAX_CLIENT_ID)
}

/// `clientIdFromRequest` for a remote client: its id, unless it is this Mac's device's or another sign-in's ('').
pub fn remote_client_id(headers: &HeaderMap, url: &str) -> Units {
    let client = client_id(headers);
    if client.is_empty() {
        return client;
    }
    let local = presence(|p| p.device(&client).is_some_and(|d| d.is_local)).unwrap_or(false);
    let token = crate::signin::request_token(headers, url);
    let text = String::from_utf16_lossy(&client);
    match !local && crate::signin::bind_client(&text, token.as_deref()) {
        true => client,
        false => Units::new(),
    }
}

/// `clientLabelFromRequest`.
pub fn client_label(headers: &HeaderMap) -> Units {
    presence::label(&header(headers, "x-aasc-client-label"))
}

/// `clientRoleOf`: a terminal client is never the workspace writer.
pub fn is_cli(headers: &HeaderMap, query: Option<&str>) -> bool {
    let said = header(headers, "x-aasc-role");
    let said = String::from_utf16_lossy(&said).trim().to_lowercase();
    let asked = || query.and_then(|q| param(q, "role"));
    said == "cli" || asked().as_deref() == Some("cli")
}

fn param(query: &str, name: &str) -> Option<String> {
    let mut all = form_urlencoded::parse(query.as_bytes());
    all.find(|(k, _)| k == name).map(|(_, v)| v.into_owned())
}

pub fn identity(headers: &HeaderMap, query: Option<&str>) -> Identity {
    let get = |name| query.and_then(|q| param(q, name)).unwrap_or_default();
    Identity {
        client: first(units(&get("clientId")), MAX_CLIENT_ID),
        label: first(units(&get("label")), MAX_LABEL),
        cli: is_cli(headers, query),
    }
}

impl Hub {
    fn send_all(&mut self, text: &str) {
        for c in &self.clients {
            let _ = c.tx.send(text.to_string());
        }
    }

    fn tell_presence(&mut self) {
        let mut out = Object::default();
        out.set(units("type"), Json::Str(units("presence_update")));
        for (key, value) in self.presence.snapshot(|_| true).iter() {
            out.set(key.clone(), value.clone());
        }
        let text = String::from_utf16_lossy(&stringify(&Json::Obj(out)));
        self.send_all(&text);
    }
}

/// `handleConnection`: the snapshot, then who is here. None when there are too many.
pub fn join(who: Identity, tx: UnboundedSender<String>) -> Option<u64> {
    // From here to its first message nothing is sent that the snapshot does not have.
    let _sending = crate::broadcast::sending();
    let (sessions, teams) = match STORE.lock() {
        Ok(mut store) => (store.all(), store.teams.all(now_ms())),
        Err(_) => return None,
    };
    let mut snapshot = Object::default();
    let seq = EVENTS.load(std::sync::atomic::Ordering::SeqCst);
    for (key, value) in [
        ("type", Json::Str(units("snapshot"))),
        ("sessions", sessions),
        ("teams", Json::Obj(teams)),
        ("seq", Json::Num(seq as f64)),
        ("hiddenCount", Json::Num(0.0)),
    ] {
        snapshot.set(units(key), value);
    }
    let snapshot = String::from_utf16_lossy(&stringify(&Json::Obj(snapshot)));
    let mut hub = hub()?;
    if hub.clients.len() >= MAX_CLIENTS {
        return None;
    }
    if !who.client.is_empty() {
        let label = presence::label(&who.label);
        let address = units("127.0.0.1");
        hub.presence
            .register(&who.client, &label, &address, true, who.cli, now_ms());
    }
    hub.next += 1;
    let seq = hub.next;
    let _ = tx.send(snapshot);
    hub.clients.push(Client {
        seq,
        client: who.client,
        cli: who.cli,
        tx,
        terms: BTreeSet::new(),
    });
    hub.tell_presence();
    Some(seq)
}

/// `detachClient`.
pub fn leave(seq: u64) {
    let Some(mut hub) = hub() else { return };
    let Some(at) = hub.clients.iter().position(|c| c.seq == seq) else {
        return;
    };
    let gone = hub.clients.remove(at);
    if !gone.client.is_empty() {
        hub.presence.unregister(&gone.client, gone.cli, now_ms());
    }
    hub.tell_presence();
    drop(hub);
    for t in gone.terms {
        terminals::unsubscribe(&t, &gone.tx);
    }
}

pub fn send_all(text: &str) {
    if let Some(mut hub) = hub() {
        hub.send_all(text);
    }
}

/// `sendToClientId`: how many of the device's sockets got it.
pub fn send_to(client: &[u16], text: &str) -> usize {
    let Some(hub) = hub().filter(|_| !client.is_empty()) else {
        return 0;
    };
    let theirs = hub.clients.iter().filter(|c| c.client == client);
    theirs
        .filter(|c| c.tx.send(text.to_string()).is_ok())
        .count()
}

/// To the sockets that asked for the terminal.
fn send_watching(terminal: &str, text: &str) {
    let Some(hub) = hub() else { return };
    for c in hub.clients.iter().filter(|c| c.terms.contains(terminal)) {
        let _ = c.tx.send(text.to_string());
    }
}

/// `broadcastPresence`.
pub fn tell_presence() {
    if let Some(mut hub) = hub() {
        hub.tell_presence();
    }
}

/// The devices, their claims and who drove what.
pub fn presence<T>(f: impl FnOnce(&mut Presence) -> T) -> Option<T> {
    hub().map(|mut hub| f(&mut hub.presence))
}

/// `noteControlActivity`, for a device that said which it is.
pub fn note(session: &Units, client: &Units, drives: bool) {
    if !client.is_empty() {
        presence(|p| p.note(session, client, drives, now_ms()));
    }
}

pub fn migrate(old: &[u16], new: &Units) {
    presence(|p| p.migrate(old, new));
}

pub fn drop_control(session: &[u16]) {
    presence(|p| p.drop_control(session));
}

/// `sessionIdForTerminal`.
fn session_of(terminal: &Units) -> Option<Units> {
    let store = STORE.lock().ok()?;
    let linked = store.matching.linked.get(terminal).cloned();
    linked.or_else(|| store.on_terminal(terminal))
}

/// `holdsControl`, for this computer: it always does, and drives the session from then on.
fn drive(client: &Units, terminal: &Units, drives: bool) {
    if client.is_empty() {
        return;
    }
    if let Some(session) = session_of(terminal) {
        note(&session, client, drives);
    }
}

/// Sends these in this order, when it is still connected.
fn answer(seq: u64, text: String) {
    if let Some(hub) = hub()
        && let Some(c) = hub.clients.iter().find(|c| c.seq == seq)
    {
        let _ = c.tx.send(text);
    }
}

/// The frame of one terminal, with the fields after its id.
fn about(kind: &str, terminal: &str, rest: &str) -> String {
    format!("{{\"type\":\"{kind}\",\"terminalId\":\"{terminal}\"{rest}}}")
}

fn geometry(terminal: &str) -> Option<String> {
    let (cols, rows) = terminals::geometry(terminal)?;
    let rest = format!(",\"cols\":{cols},\"rows\":{rows}");
    Some(about("terminal_geometry", terminal, &rest))
}

/// What a client sent. False: it is about what only the original has.
pub fn frame(seq: u64, text: &str) -> bool {
    let frame = frames::frame(&units(text));
    let me = hub().and_then(|hub| {
        let c = hub.clients.iter().find(|c| c.seq == seq)?;
        let asked_for = |t: &Units| c.terms.contains(&String::from_utf16_lossy(t));
        let watching = frame.terminal().is_some_and(asked_for);
        Some((c.client.clone(), c.tx.clone(), watching))
    });
    let Some((client, tx, watching)) = me else {
        return true;
    };
    if let Some(unit_id) = frame.terminal() {
        let id = String::from_utf16_lossy(unit_id);
        if !watching && !terminals::exists(&id) {
            return false;
        }
        on_terminal(seq, &client, &tx, watching, unit_id, &id, &frame);
        return true;
    }
    match frame {
        Frame::QueueCount { session, count } => {
            let known = STORE.lock().ok().and_then(|mut store| {
                let card = store.get_mut(&session)?;
                card.set(units("queueCount"), Json::Num(count));
                Some(())
            });
            if known.is_some() {
                crate::broadcast::now(&session);
            }
            true
        }
        Frame::Replay(_) => true,
        _ => false,
    }
}

fn on_terminal(
    seq: u64,
    client: &Units,
    tx: &UnboundedSender<String>,
    watching: bool,
    unit_id: &Units,
    id: &str,
    frame: &Frame,
) {
    match frame {
        Frame::Subscribe(_) => {
            if !terminals::subscribe(id, tx) {
                let gone = about("terminal_closed", id, ",\"reason\":\"unavailable\"");
                return answer(seq, gone);
            }
            if let Some(mut hub) = hub()
                && let Some(c) = hub.clients.iter_mut().find(|c| c.seq == seq)
            {
                c.terms.insert(id.into());
            }
            terminals::promote(id);
            if let Some(size) = geometry(id) {
                answer(seq, size);
            }
        }
        _ if !watching => {}
        Frame::Disconnect(_) => {
            terminals::unsubscribe(id, tx);
            if let Some(mut hub) = hub()
                && let Some(c) = hub.clients.iter_mut().find(|c| c.seq == seq)
            {
                c.terms.remove(id);
            }
        }
        Frame::Input { data, probe, .. } => {
            let data = String::from_utf16_lossy(data);
            let typed = strip_replies(&data);
            drive(client, unit_id, !typed.is_empty());
            if let Some(probe) = probe {
                terminals::probe(id, tx, *probe);
            }
            terminals::write_input(id, &data);
            crate::readers::typed(id, &data);
            crate::dialogs::note_input(id, &data);
        }
        Frame::Resize { cols, rows, .. } => {
            drive(client, unit_id, false);
            match terminals::resize(id, *cols, *rows) {
                Ok(()) => {
                    if let Some(size) = geometry(id) {
                        send_watching(id, &size);
                    }
                }
                Err(why) => {
                    let why = stringify(&Json::Str(units(&format!("Resize failed: {why}"))));
                    let rest = format!(",\"error\":{}", String::from_utf16_lossy(&why));
                    answer(seq, about("terminal_error", id, &rest));
                }
            }
        }
        Frame::Clear(_) => {
            drive(client, unit_id, false);
            terminals::clear(id, || send_watching(id, &about("terminal_cleared", id, "")));
        }
        _ => {}
    }
}
