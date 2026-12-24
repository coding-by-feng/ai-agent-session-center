//! Switched mode's WebSocket clients (`wsManager.ts`): the plainly local dashboards and, with LITEPLUS_AUTH=1, the
//! remote devices the gate let in; which device each one is, what they are told, and what their frames do. A remote
//! device sees only the sessions shared with it (the snapshot, the broadcasts, the presence's batons), subscribes and
//! types only there, types only under its own id, and a phone only while an agent runs. Rooms and alerts, which
//! Node cuts per device, are not sent to it yet (S5c).
use std::collections::BTreeSet;
use std::collections::{HashMap, HashSet};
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
    /// `isLocalRequest`.
    local: bool,
    /// The paired phone its token was issued to (`_deviceId`, also `_pairedId`: computers are left out).
    device: Option<String>,
    /// The sign-in its token belongs to.
    lineage: Option<String>,
    address: Units,
}

struct Client {
    seq: u64,
    client: Units,
    cli: bool,
    tx: UnboundedSender<String>,
    /// The terminals it asked for (`_terminalIds`): one that ended meanwhile is still among them.
    terms: BTreeSet<String>,
    local: bool,
    device: Option<String>,
    lineage: Option<String>,
    /// `_lastDenyAt`: when it was last told why its keys went nowhere.
    told: HashMap<String, f64>,
}

/// Starts a message that ends a remote member's socket with this code and reason (`code reason`).
pub const CLOSE: &str = "\u{0}close:";
/// `CONTROL_DENY_NOTICE_MS`.
const NOTICE_MS: f64 = 3000.0;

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
        local: true,
        ..Identity::default()
    }
}

/// A remote device's socket: its token's phone and sign-in, and its id unless that is this Mac's device's or
/// another sign-in's (then it connects anonymously: it watches but never types).
pub fn remote_identity(
    headers: &HeaderMap,
    query: Option<&str>,
    token: Option<&str>,
    address: &str,
) -> Identity {
    let mut who = identity(headers, query);
    who.local = false;
    who.address = units(address);
    who.device = crate::signin::device_of(token);
    who.lineage = crate::signin::lineage_of(token);
    if !who.client.is_empty() {
        let local =
            presence(|p| p.device(&who.client).is_some_and(|d| d.is_local)).unwrap_or(false);
        let text = String::from_utf16_lossy(&who.client);
        if local || !crate::signin::bind_client(&text, token) {
            who.client = Units::new();
        }
    }
    who
}

/// The cards shared with remote devices (`canSeeSession(false, …)`), by id. Read before the hub is taken.
fn shared() -> HashSet<Units> {
    let all = STORE.lock().map(|s| s.all());
    let Ok(Json::Obj(all)) = all else {
        return HashSet::new();
    };
    all.iter()
        .filter(|(_, c)| matches!(c, Json::Obj(c) if c.get(&units("remoteVisible")) == Some(&Json::Bool(true))))
        .map(|(id, _)| id)
        .collect()
}

/// `presenceFor(isLocal)`, as a `presence_update`.
fn presence_text(p: &Presence, shared: Option<&HashSet<Units>>) -> String {
    let mut out = Object::default();
    out.set(units("type"), Json::Str(units("presence_update")));
    for (key, value) in p.snapshot(|_| true).iter() {
        let value = match (shared, value) {
            (Some(shared), Json::Arr(list)) if key == units("controllers") => Json::Arr(
                list.iter()
                    .filter(|c| match c {
                        Json::Obj(c) => matches!(c.get(&units("sessionId")), Some(Json::Str(s)) if shared.contains(s)),
                        _ => false,
                    })
                    .cloned()
                    .collect(),
            ),
            _ => value.clone(),
        };
        out.set(key.clone(), value);
    }
    String::from_utf16_lossy(&stringify(&Json::Obj(out)))
}

impl Hub {
    /// To every client; to a remote one only when `remote` says it may have it.
    fn send_all(&mut self, text: &str, remote: bool) {
        for c in self.clients.iter().filter(|c| c.local || remote) {
            let _ = c.tx.send(text.to_string());
        }
    }

    fn has_remote(&self) -> bool {
        self.clients.iter().any(|c| !c.local)
    }

    /// `broadcastPresence`: the batons of hidden sessions stay off remote devices.
    fn tell_presence(&mut self, shared: &HashSet<Units>) {
        let local = presence_text(&self.presence, None);
        let remote = self
            .has_remote()
            .then(|| presence_text(&self.presence, Some(shared)));
        for c in &self.clients {
            let text = match (&remote, c.local) {
                (Some(r), false) => r,
                _ => &local,
            };
            let _ = c.tx.send(text.clone());
        }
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
    let shared = shared();
    // `filterVisibleSessions`: a remote device's snapshot has the shared cards only, and how many it does not see.
    let (sessions, hidden) = match (who.local, sessions) {
        (false, Json::Obj(all)) => {
            let mut seen = Object::default();
            let mut hidden = 0.0;
            for (id, card) in all.iter() {
                match matches!(card, Json::Obj(c) if c.get(&units("remoteVisible")) == Some(&Json::Bool(true)))
                {
                    true => seen.set(id, card.clone()),
                    false => hidden += 1.0,
                }
            }
            (Json::Obj(seen), hidden)
        }
        (_, sessions) => (sessions, 0.0),
    };
    let mut snapshot = Object::default();
    let seq = EVENTS.load(std::sync::atomic::Ordering::SeqCst);
    for (key, value) in [
        ("type", Json::Str(units("snapshot"))),
        ("sessions", sessions),
        ("teams", Json::Obj(teams)),
        ("seq", Json::Num(seq as f64)),
        ("hiddenCount", Json::Num(hidden)),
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
        let address = match who.local {
            true => units("127.0.0.1"),
            false => who.address.clone(),
        };
        hub.presence
            .register(&who.client, &label, &address, who.local, who.cli, now_ms());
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
        local: who.local,
        device: who.device,
        lineage: who.lineage,
        told: HashMap::new(),
    });
    hub.tell_presence(&shared);
    Some(seq)
}

/// `detachClient`.
pub fn leave(seq: u64) {
    let shared = shared();
    let Some(mut hub) = hub() else { return };
    let Some(at) = hub.clients.iter().position(|c| c.seq == seq) else {
        return;
    };
    let gone = hub.clients.remove(at);
    if !gone.client.is_empty() {
        hub.presence.unregister(&gone.client, gone.cli, now_ms());
    }
    hub.tell_presence(&shared);
    drop(hub);
    for t in gone.terms {
        terminals::unsubscribe(&t, &gone.tx);
    }
}

pub fn send_all(text: &str) {
    let remote = hub().is_some_and(|h| h.has_remote()) && remote_may_have(text);
    if let Some(mut hub) = hub() {
        hub.send_all(text, remote);
    }
}

/// `broadcastSubject` + `canSeeSession(false, …)`: may a remote device have this broadcast? A queue's, a sent
/// prompt's and a busy chat's only for a shared session it names; a card's only when the card is shared. Rooms
/// are cut per device in Node: not sent yet.
fn remote_may_have(text: &str) -> bool {
    let Some(Json::Obj(o)) = liteplus_jsjson::parse(&units(text)) else {
        return true;
    };
    let kind = match o.get(&units("type")) {
        Some(Json::Str(t)) => String::from_utf16_lossy(t),
        _ => String::new(),
    };
    match kind.as_str() {
        "rooms_update" => false,
        "queue_update" | "queue_sent" | "chat_grew" => match o.get(&units("sessionId")) {
            Some(Json::Str(id)) => crate::visibility::can_see(&String::from_utf16_lossy(id)),
            _ => false,
        },
        _ => match o.get(&units("session")) {
            Some(Json::Obj(s)) => s.get(&units("remoteVisible")) == Some(&Json::Bool(true)),
            _ => true,
        },
    }
}

/// `revokeRemoteSessionAccess`: a session stopped being shared. Remote devices lose its terminals (`terminal_closed`,
/// reason `hidden`) and its card (`session_removed`), then everyone hears the presence.
pub fn revoke_session(session: &Units) {
    let theirs: Vec<(u64, Vec<String>)> = hub()
        .map(|h| {
            h.clients
                .iter()
                .filter(|c| !c.local)
                .map(|c| (c.seq, c.terms.iter().cloned().collect()))
                .collect()
        })
        .unwrap_or_default();
    let cut: Vec<(u64, Vec<String>)> = theirs
        .into_iter()
        .map(|(seq, terms)| {
            let on = terms
                .into_iter()
                .filter(|t| session_of(&units(t)).as_ref() == Some(session))
                .collect();
            (seq, on)
        })
        .collect();
    let removed = format!(
        "{{\"type\":\"session_removed\",\"sessionId\":{}}}",
        String::from_utf16_lossy(&stringify(&Json::Str(session.clone())))
    );
    let mut dropped = Vec::new();
    if let Some(mut hub) = hub() {
        for (seq, terms) in cut {
            let Some(c) = hub.clients.iter_mut().find(|c| c.seq == seq) else {
                continue;
            };
            for t in terms {
                c.terms.remove(&t);
                let _ =
                    c.tx.send(about("terminal_closed", &t, ",\"reason\":\"hidden\""));
                dropped.push((t, c.tx.clone()));
            }
            let _ = c.tx.send(removed.clone());
        }
    }
    for (t, tx) in dropped {
        terminals::unsubscribe(&t, &tx);
    }
    tell_presence();
}

/// Ends the remote members `pick` names, with this code and reason.
fn close_where(pick: impl Fn(&Client) -> bool, code: u16, reason: &str) -> usize {
    let Some(hub) = hub() else { return 0 };
    hub.clients
        .iter()
        .filter(|c| !c.local && pick(c))
        .filter(|c| c.tx.send(format!("{CLOSE}{code} {reason}")).is_ok())
        .count()
}

/// `disconnectDevice`: a revoked or signed-out phone's sockets end at once.
pub fn disconnect_device(device: &str) -> usize {
    close_where(|c| c.device.as_deref() == Some(device), 1006, "")
}

/// A password change ended these sign-ins: their sockets close with 4001 (`passwordSockets`).
pub fn close_sign_ins(lineages: &[String]) -> usize {
    let ended =
        |c: &Client| c.device.is_none() && c.lineage.as_ref().is_some_and(|l| lineages.contains(l));
    close_where(ended, 4001, "Password changed")
}

/// `isPhoneDeviceOnline`.
pub fn phone_online(device: &str) -> bool {
    hub().is_some_and(|h| {
        h.clients
            .iter()
            .any(|c| c.device.as_deref() == Some(device))
    })
}

/// `canSubscribeToTerminal` for a remote device: never a phone into an ops shell, and only a shared session's.
fn may_watch(phone: bool, terminal: &str) -> bool {
    if phone && terminals::is_ops(terminal) {
        return false;
    }
    let Some(session) = session_of(&units(terminal)) else {
        return false;
    };
    crate::visibility::can_see(&String::from_utf16_lossy(&session))
}

/// Tells a phone, at most every three seconds, why its keys went nowhere.
fn notice_not_running(seq: u64, terminal: &str) {
    let key = format!("agent:{terminal}");
    let now = now_ms();
    let Some(mut hub) = hub() else { return };
    let Some(c) = hub.clients.iter_mut().find(|c| c.seq == seq) else {
        return;
    };
    if now - c.told.get(&key).copied().unwrap_or(0.0) < NOTICE_MS {
        return;
    }
    c.told.insert(key, now);
    let rest = ",\"error\":\"A phone can type only while the agent is running\"";
    let _ = c.tx.send(about("terminal_error", terminal, rest));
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
    let shared = shared();
    if let Some(mut hub) = hub() {
        hub.tell_presence(&shared);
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
        let remote = (!c.local).then(|| (c.device.is_some(), c.client.is_empty()));
        Some((c.client.clone(), c.tx.clone(), watching, remote))
    });
    let Some((client, tx, watching, remote)) = me else {
        return true;
    };
    if let Some(unit_id) = frame.terminal() {
        let id = String::from_utf16_lossy(unit_id);
        if !watching && !terminals::exists(&id) {
            return remote.is_some();
        }
        if let Some((phone, anonymous)) = remote
            && !remote_may(seq, &frame, watching, phone, anonymous, &id)
        {
            return true;
        }
        on_terminal(seq, &client, &tx, watching, unit_id, &id, &frame);
        return true;
    }
    match frame {
        Frame::QueueCount { ref session, .. }
            if remote.is_some()
                && !crate::visibility::can_see(&String::from_utf16_lossy(session)) =>
        {
            true
        }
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

/// A remote device's frame about a terminal: subscribed only where it may watch; typed, resized and cleared only
/// under its own id, while it still may watch (`holdsControl`), and a phone types only into a running agent.
fn remote_may(
    seq: u64,
    frame: &Frame,
    watching: bool,
    phone: bool,
    anonymous: bool,
    id: &str,
) -> bool {
    match frame {
        Frame::Subscribe(_) => may_watch(phone, id),
        Frame::Input { .. } | Frame::Resize { .. } | Frame::Clear(_) if watching => {
            if anonymous || !may_watch(phone, id) {
                return false;
            }
            if phone && matches!(frame, Frame::Input { .. }) && !agent_in_front(id) {
                notice_not_running(seq, id);
                return false;
            }
            true
        }
        _ => true,
    }
}

/// `isAgentProcessName(getForegroundProcess(id))`.
fn agent_in_front(terminal: &str) -> bool {
    let home = crate::restart::home();
    terminals::foreground(terminal)
        .is_some_and(|n| liteplus_server::codex_ready::is_agent_process(&n, &home))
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
