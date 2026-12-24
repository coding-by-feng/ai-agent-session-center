//! Which devices are connected, who may restore and save the workspace, and who drove each session last
//! (`server/presenceManager.ts`).
use liteplus_jsjson::{Json, Object, Units};

use crate::text16::{is_space, object, put, text, trim};

/// `CLAIM_GRACE_MS`.
const CLAIM_GRACE_MS: f64 = 60_000.0;
/// `MAX_LABEL_LENGTH`.
const MAX_LABEL: usize = 60;

pub struct Device {
    pub client: Units,
    pub label: Units,
    pub address: Units,
    pub is_local: bool,
    pub cli: bool,
    connections: u32,
    cli_connections: u32,
    connected_at: f64,
    last_seen_at: f64,
}

struct Holder {
    session: Units,
    client: Units,
    label: Units,
    since: f64,
    last_activity_at: f64,
    last_input_at: Option<f64>,
}

pub struct Claim {
    pub client: Units,
    pub label: Units,
    at: f64,
}

/// Both lists are in the order JS Maps keep: a key set again stays where it was.
#[derive(Default)]
pub struct Presence {
    devices: Vec<Device>,
    holders: Vec<Holder>,
    claim: Option<Claim>,
}

/// `sanitizeDeviceLabel`.
pub fn label(raw: &[u16]) -> Units {
    let is_control = |u: u16| u < 0x20 || (0x7f..=0x9f).contains(&u);
    let mut out = Units::new();
    for u in raw {
        match is_control(*u) || is_space(*u) {
            true if out.last() == Some(&0x20) => {}
            true => out.push(0x20),
            false => out.push(*u),
        }
    }
    let cleaned = trim(&out);
    let cleaned = &cleaned[..cleaned.len().min(MAX_LABEL)];
    match cleaned.is_empty() {
        true => "Unknown device".encode_utf16().collect(),
        false => cleaned.to_vec(),
    }
}

fn t(v: &Units) -> Json {
    Json::Str(v.clone())
}

impl Device {
    fn json(&self) -> Json {
        Json::Obj(object([
            ("clientId", t(&self.client)),
            ("label", t(&self.label)),
            ("address", t(&self.address)),
            ("isLocal", Json::Bool(self.is_local)),
            ("cli", Json::Bool(self.cli)),
            ("connections", Json::Num(self.connections.into())),
            ("cliConnections", Json::Num(self.cli_connections.into())),
            ("connectedAt", Json::Num(self.connected_at)),
            ("lastSeenAt", Json::Num(self.last_seen_at)),
        ]))
    }
}

impl Presence {
    pub fn device(&self, client: &[u16]) -> Option<&Device> {
        self.devices.iter().find(|d| d.client == client)
    }

    pub fn register(
        &mut self,
        client: &Units,
        raw_label: &[u16],
        address: &Units,
        is_local: bool,
        cli: bool,
        now: f64,
    ) {
        let label = label(raw_label);
        let found = self.devices.iter_mut().find(|d| d.client == *client);
        let Some(d) = found else {
            self.devices.push(Device {
                client: client.clone(),
                label,
                address: address.clone(),
                is_local,
                cli,
                connections: 1,
                cli_connections: cli.into(),
                connected_at: now,
                last_seen_at: now,
            });
            return;
        };
        (d.label, d.address) = (label, address.clone());
        (d.is_local, d.last_seen_at) = (is_local, now);
        d.connections += 1;
        d.cli_connections += u32::from(cli);
        d.cli = d.cli_connections == d.connections;
    }

    pub fn unregister(&mut self, client: &[u16], cli: bool, now: f64) {
        let Some(at) = self.devices.iter().position(|d| d.client == client) else {
            return;
        };
        let d = &mut self.devices[at];
        d.connections = d.connections.saturating_sub(1);
        if d.connections == 0 {
            self.devices.remove(at);
            return;
        }
        let left = d.cli_connections.saturating_sub(cli.into());
        d.cli_connections = left.min(d.connections);
        d.cli = d.cli_connections == d.connections;
        d.last_seen_at = now;
    }

    fn listed(&self) -> Vec<&Device> {
        let mut all: Vec<&Device> = self.devices.iter().collect();
        all.sort_by(|a, b| a.connected_at.total_cmp(&b.connected_at));
        all
    }

    fn label_for(&self, client: &[u16], fallback: &[u16]) -> Units {
        let known = self.device(client).map(|d| &d.label[..]);
        known.unwrap_or(fallback).to_vec()
    }

    /// `claimWorkspaceRestore`.
    pub fn claim_restore(
        &mut self,
        client: &Units,
        raw_label: &[u16],
        live: usize,
        now: f64,
    ) -> Object {
        if self.device(client).is_some_and(|d| d.cli) {
            return object([("granted", Json::Bool(false))]);
        }
        if let Some(c) = &self.claim {
            let free = now - c.at >= CLAIM_GRACE_MS && self.device(&c.client).is_none();
            if !free || live != 0 {
                return object([
                    ("granted", Json::Bool(false)),
                    ("reason", text("already-restored")),
                    ("by", Json::Str(self.label_for(&c.client, &c.label))),
                    ("claimedAt", Json::Num(c.at)),
                ]);
            }
        }
        self.claim = Some(Claim {
            client: client.clone(),
            label: label(raw_label),
            at: now,
        });
        object([("granted", Json::Bool(true)), ("claimedAt", Json::Num(now))])
    }

    /// `releaseWorkspaceRestore`.
    pub fn release_restore(&mut self, client: &[u16]) -> bool {
        self.holds_claim(client) && self.claim.take().is_some()
    }

    pub fn holds_claim(&self, client: &[u16]) -> bool {
        self.claim.as_ref().is_some_and(|c| c.client == client)
    }

    pub fn claim(&self) -> Option<&Claim> {
        self.claim.as_ref()
    }

    fn view(&self, h: &Holder) -> Object {
        let mut o = object([
            ("sessionId", t(&h.session)),
            ("clientId", t(&h.client)),
            ("label", t(&h.label)),
            ("since", Json::Num(h.since)),
            ("lastActivityAt", Json::Num(h.last_activity_at)),
        ]);
        if let Some(at) = h.last_input_at {
            put(&mut o, "lastInputAt", Json::Num(at));
        }
        let online = self.device(&h.client).is_some();
        put(&mut o, "online", Json::Bool(online));
        o
    }

    fn held(&self, session: &[u16]) -> Option<&Holder> {
        self.holders.iter().find(|h| h.session == session)
    }

    /// `getController`: who drove the session last.
    pub fn controller(&self, session: &[u16]) -> Option<Object> {
        self.held(session).map(|h| self.view(h))
    }

    pub fn holder_of(&self, session: &[u16]) -> Option<&Units> {
        self.held(session).map(|h| &h.client)
    }

    fn set(&mut self, h: Holder) {
        match self.holders.iter_mut().find(|o| o.session == h.session) {
            Some(old) => *old = h,
            None => self.holders.push(h),
        }
    }

    /// `claimControl`.
    pub fn claim_control(
        &mut self,
        session: &Units,
        client: &Units,
        raw_label: &[u16],
        now: f64,
    ) -> Object {
        let before = self.held(session).filter(|h| h.client == *client);
        let next = Holder {
            session: session.clone(),
            client: client.clone(),
            label: self.label_for(client, &label(raw_label)),
            since: before.map_or(now, |h| h.since),
            last_activity_at: now,
            last_input_at: before.and_then(|h| h.last_input_at),
        };
        let view = self.view(&next);
        self.set(next);
        object([("ok", Json::Bool(true)), ("controller", Json::Obj(view))])
    }

    /// `noteControlActivity`: the device that acts drives; `drives` is false for what is not input.
    pub fn note(&mut self, session: &Units, client: &Units, drives: bool, now: f64) {
        let input = drives.then_some(now);
        if let Some(h) = self.holders.iter_mut().find(|h| h.session == *session) {
            if h.client == *client {
                h.last_activity_at = now;
                h.last_input_at = input.or(h.last_input_at);
                return;
            }
        }
        let unknown: Units = "Unknown device".encode_utf16().collect();
        self.set(Holder {
            session: session.clone(),
            client: client.clone(),
            label: self.label_for(client, &unknown),
            since: now,
            last_activity_at: now,
            last_input_at: input,
        });
    }

    pub fn release_control(&mut self, session: &[u16], client: &[u16]) -> bool {
        let before = self.holders.len();
        self.holders
            .retain(|h| h.session != session || h.client != client);
        self.holders.len() != before
    }

    /// `releaseAllControls`: the sessions it drove.
    pub fn release_all(&mut self, client: &[u16]) -> Vec<Json> {
        let mine = |h: &&Holder| h.client == client;
        let ids = self.holders.iter().filter(mine);
        let ids = ids.map(|h| t(&h.session)).collect();
        self.holders.retain(|h| h.client != client);
        ids
    }

    /// `migrateControl`.
    pub fn migrate(&mut self, old: &[u16], new: &Units) {
        let Some(at) = self.holders.iter().position(|h| h.session == old) else {
            return;
        };
        let mut moved = self.holders.remove(at);
        moved.session.clone_from(new);
        self.set(moved);
    }

    pub fn drop_control(&mut self, session: &[u16]) {
        self.holders.retain(|h| h.session != session);
    }

    /// `getWorkspaceWriter`.
    pub fn writer(&self) -> Option<&Units> {
        let dashboards: Vec<&Device> = self.listed().into_iter().filter(|d| !d.cli).collect();
        let local = dashboards.iter().find(|d| d.is_local);
        local.or(dashboards.first()).map(|d| &d.client)
    }

    /// `canWriteWorkspace`.
    pub fn can_write(&self, client: &[u16]) -> bool {
        if self.device(client).is_some_and(|d| d.cli) {
            return false;
        }
        self.writer().is_none_or(|w| w == client)
    }

    /// `presenceSnapshot`, with the sessions `seen` says this client may know of.
    pub fn snapshot(&self, seen: impl Fn(&Units) -> bool) -> Object {
        let devices = self.listed().into_iter().map(Device::json).collect();
        let holders = self.holders.iter().filter(|h| seen(&h.session));
        let holders = holders.map(|h| Json::Obj(self.view(h))).collect();
        let or_null = |u: Option<&Units>| u.map_or(Json::Null, t);
        object([
            ("devices", Json::Arr(devices)),
            ("controllers", Json::Arr(holders)),
            (
                "restoreOwner",
                or_null(self.claim.as_ref().map(|c| &c.client)),
            ),
            ("workspaceWriter", or_null(self.writer())),
        ])
    }
}
