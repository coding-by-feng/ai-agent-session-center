//! Pairing phones and computers with this Mac (`server/mobile/deviceAuth.ts`, `deviceProofs.ts`,
//! `pairingOffer.ts`, the pure parts of `lanAdvertiser.ts` and `mobileRouter.ts`). The rules over a store and a clock
//! given by the caller: one-time pairing codes (in memory, ten minutes), pending devices that need Allow, sign-in by
//! challenge and HMAC proof (the token never travels again), and the proofs this Mac gives a phone. What Node does
//! through callbacks (onRevoked, onSignedOut, onRemovedByOwner) is recorded as [`Event`]s for the caller to act on.
//! Account enroll (plan 17/18) and hosted identities are left out of Lite Plus (plan Q2); account rows another build
//! left in the table are still swept and approved as Node does.
use indexmap::IndexMap;
use liteplus_jsjson::{units, Json, Object};
use sha2::{Digest, Sha256};

use crate::launch_line::{is_js_space, js_trim};

/// A pairing link or QR works for ten minutes, once.
pub const PAIRING_CODE_TTL_MS: f64 = 10.0 * 60.0 * 1000.0;
pub const MAX_OUTSTANDING_CODES: usize = 3;
/// A phone nobody approves within this window is revoked.
pub const PENDING_TTL_MS: f64 = 10.0 * 60.0 * 1000.0;
/// A sign-in challenge is answered within this window, once.
pub const CHALLENGE_TTL_MS: f64 = 60.0 * 1000.0;
const MAX_CHALLENGES_PER_DEVICE: usize = 5;
/// Base32 without I, O, 0 and 1, which read alike. 10 characters ≈ 50 bits.
const CODE_ALPHABET: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH: usize = 10;
const MAX_LABEL: usize = 80;
/// An `account` row is provisional until its first sign-in; one not signed in within this window is deleted.
pub const PROVISIONAL_ACCOUNT_TTL_MS: f64 = 2.0 * 60.0 * 1000.0;
/// What a phone may do here (phoneProfile.ts `PHONE_ACCESS`).
pub const PHONE_ACCESS: &str = "sessions-only";

pub const WHO_TAG_PREFIX: &str = "aasc-who:";
pub const MAC_PROOF_PREFIX: &str = "aasc-mac:";
pub const PATHS_PROOF_PREFIX: &str = "aasc-paths:";
pub const TLS_PROOF_PREFIX: &str = "aasc-tls:";
/// Where the QR sends the phone. The code rides in the fragment, which browsers never send to a server.
pub const PAIRING_LINK_BASE: &str = "https://aasc.work/pair";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Pending,
    Active,
    Revoked,
}

impl Status {
    pub fn as_str(self) -> &'static str {
        match self {
            Status::Pending => "pending",
            Status::Active => "active",
            Status::Revoked => "revoked",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "pending" => Some(Status::Pending),
            "active" => Some(Status::Active),
            "revoked" => Some(Status::Revoked),
            _ => None,
        }
    }
}

/// One row of `mobile_devices`, the columns Node's MobileDeviceRow has (hosted_identity aside).
#[derive(Clone, Debug, PartialEq)]
pub struct Record {
    pub id: String,
    pub label: String,
    /// `ios`, `android` or `desktop`.
    pub platform: String,
    pub token_hash: String,
    pub status: Status,
    pub confirm_code: String,
    pub be_code_ref: Option<String>,
    pub be_code_ref_mac_bound: bool,
    pub credential_epoch: Option<String>,
    /// `code` or `account`.
    pub origin: String,
    pub account_email: Option<String>,
    pub account_phone_id: Option<String>,
    pub created_at: f64,
    pub approved_at: Option<f64>,
    pub last_seen_at: Option<f64>,
    pub revoked_at: Option<f64>,
}

/// The columns an update may change (`MobileDeviceStore.update`).
#[derive(Clone, Debug, Default)]
pub struct Patch {
    pub label: Option<String>,
    pub status: Option<Status>,
    pub approved_at: Option<f64>,
    pub last_seen_at: Option<f64>,
    pub revoked_at: Option<f64>,
    pub be_code_ref: Option<String>,
    pub be_code_ref_mac_bound: Option<bool>,
}

impl Patch {
    pub fn apply(&self, rec: &mut Record) {
        if let Some(v) = &self.label {
            rec.label = v.clone();
        }
        if let Some(v) = self.status {
            rec.status = v;
        }
        if let Some(v) = self.approved_at {
            rec.approved_at = Some(v);
        }
        if let Some(v) = self.last_seen_at {
            rec.last_seen_at = Some(v);
        }
        if let Some(v) = self.revoked_at {
            rec.revoked_at = Some(v);
        }
        if let Some(v) = &self.be_code_ref {
            rec.be_code_ref = Some(v.clone());
        }
        if let Some(v) = self.be_code_ref_mac_bound {
            rec.be_code_ref_mac_bound = v;
        }
    }
}

/// `MobileDeviceStore`: SQLite in the front door, a list in tests.
pub trait Store {
    fn insert(&mut self, rec: &Record);
    fn get(&self, id: &str) -> Option<Record>;
    fn update(&mut self, id: &str, patch: &Patch);
    /// Pending and active devices, oldest first (`ORDER BY created_at`).
    fn list_live(&self) -> Vec<Record>;
    fn remove(&mut self, id: &str);
}

/// The store as a list, in insertion order (tests and the offline compare).
#[derive(Default)]
pub struct MemoryStore {
    pub rows: Vec<Record>,
}

impl Store for MemoryStore {
    fn insert(&mut self, rec: &Record) {
        self.rows.push(rec.clone());
    }
    fn get(&self, id: &str) -> Option<Record> {
        self.rows.iter().find(|r| r.id == id).cloned()
    }
    fn update(&mut self, id: &str, patch: &Patch) {
        if let Some(r) = self.rows.iter_mut().find(|r| r.id == id) {
            patch.apply(r);
        }
    }
    fn list_live(&self) -> Vec<Record> {
        let mut live: Vec<Record> = self
            .rows
            .iter()
            .filter(|r| r.status != Status::Revoked)
            .cloned()
            .collect();
        live.sort_by(|a, b| a.created_at.total_cmp(&b.created_at));
        live
    }
    fn remove(&mut self, id: &str) {
        self.rows.retain(|r| r.id != id);
    }
}

/// What Node's callbacks would have been told.
#[derive(Clone, Debug, PartialEq)]
pub enum Event {
    /// The device stopped being usable (deny, revoke, unpair, pending expiry, password change): cut its sessions.
    Revoked(Record),
    /// The desktop signed an approved device out: its sessions end, its pairing stays.
    SignedOut(Record),
    /// The owner removed it on purpose (`revoke` or `unpair`), after `Revoked`.
    RemovedByOwner(Record, &'static str),
}

#[derive(Debug, PartialEq)]
pub enum Refusal {
    Invalid,
    Pending,
    Revoked,
    Unknown,
}

impl Refusal {
    pub fn as_str(&self) -> &'static str {
        match self {
            Refusal::Invalid => "invalid",
            Refusal::Pending => "pending",
            Refusal::Revoked => "revoked",
            Refusal::Unknown => "unknown",
        }
    }
}

/// A view the desktop may see: never a hash or a token (`toView`).
pub fn view_json(r: &Record) -> Json {
    let s = |t: &str| Json::Str(units(t));
    let os = |t: &Option<String>| t.as_deref().map_or(Json::Null, s);
    let on = |n: Option<f64>| n.map_or(Json::Null, Json::Num);
    let confirm = match r.status {
        Status::Pending => s(&r.confirm_code),
        _ => Json::Null,
    };
    object(vec![
        ("id", s(&r.id)),
        ("label", s(&r.label)),
        ("platform", s(&r.platform)),
        ("status", s(r.status.as_str())),
        ("confirmCode", confirm),
        ("origin", s(&r.origin)),
        ("accountEmail", os(&r.account_email)),
        ("createdAt", Json::Num(r.created_at)),
        ("approvedAt", on(r.approved_at)),
        ("lastSeenAt", on(r.last_seen_at)),
        ("access", s(PHONE_ACCESS)),
    ])
}

/// A pairing target as Node sends it: `publicAddress` and `tlsFingerprint` only when there is one.
pub fn target_json(t: &Target) -> Json {
    let s = |v: &str| Json::Str(units(v));
    let os = |v: &Option<String>| v.as_deref().map_or(Json::Null, s);
    let mut pairs = vec![
        ("name", s(&t.name)),
        ("port", Json::Num(f64::from(t.port))),
        ("lan", os(&t.lan)),
        ("tailnet", os(&t.tailnet)),
    ];
    if let Some(p) = &t.public_address {
        pairs.push(("publicAddress", s(p)));
    }
    if let Some(f) = &t.tls_fingerprint {
        pairs.push(("tlsFingerprint", s(f)));
    }
    object(pairs)
}

fn object(pairs: Vec<(&str, Json)>) -> Json {
    let mut o = Object::default();
    for (k, v) in pairs {
        o.set(units(k), v);
    }
    Json::Obj(o)
}

struct CodeEntry {
    expires_at: f64,
    code_ref: String,
    platform: Option<&'static str>,
    auto_approve: bool,
}

/// `createDeviceAuth`, without the account and hosted parts.
pub struct DeviceAuth<S: Store> {
    pub store: S,
    /// Open pairing codes by their hash, oldest first.
    codes: IndexMap<String, CodeEntry>,
    /// Open sign-in challenges by nonce, oldest first.
    challenges: IndexMap<String, (String, f64)>,
    decoy_key: [u8; 32],
    /// Fingerprint of the dashboard password in force (`credentialEpoch()`); none while no password is set.
    pub epoch: Option<String>,
    events: Vec<Event>,
}

/// Random bytes from the system.
pub fn random_bytes(n: usize) -> Vec<u8> {
    let mut out = vec![0u8; n];
    getrandom::fill(&mut out).expect("the system's random source");
    out
}

/// `crypto.randomInt(0, max)`: uniform, by rejection.
fn random_below(max: u32) -> u32 {
    let limit = u32::MAX - u32::MAX % max;
    loop {
        let b = random_bytes(4);
        let v = u32::from_le_bytes([b[0], b[1], b[2], b[3]]);
        if v < limit {
            return v % max;
        }
    }
}

fn base64url(bytes: &[u8]) -> String {
    use base64::Engine as _;
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

/// `hashSecret`: SHA-256 of the UTF-8 text, lowercase hex.
pub fn hash_secret(secret: &str) -> String {
    hex::encode(Sha256::digest(secret.as_bytes()))
}

/// Node's `Buffer.from(text, 'hex')`: pairs of hex digits up to the first pair that isn't one.
fn node_hex(text: &str) -> Vec<u8> {
    let digit = |c: u8| (c as char).to_digit(16);
    text.as_bytes()
        .as_chunks::<2>()
        .0
        .iter()
        .map_while(|[hi, lo]| Some((digit(*hi)? * 16 + digit(*lo)?) as u8))
        .collect()
}

/// HMAC-SHA256 (RFC 2104).
pub fn hmac_sha256(key: &[u8], message: &[u8]) -> [u8; 32] {
    const BLOCK: usize = 64;
    let mut k = [0u8; BLOCK];
    if key.len() > BLOCK {
        k[..32].copy_from_slice(&Sha256::digest(key));
    } else {
        k[..key.len()].copy_from_slice(key);
    }
    let pad = |byte: u8| k.map(|b| b ^ byte);
    let inner = Sha256::new()
        .chain_update(pad(0x36))
        .chain_update(message)
        .finalize();
    Sha256::new()
        .chain_update(pad(0x5c))
        .chain_update(inner)
        .finalize()
        .into()
}

/// `challengeProof`: HMAC-SHA256 keyed with the SHA-256 of the device token (its stored hash), over the message, hex.
pub fn challenge_proof(token_hash_hex: &str, message: &str) -> String {
    hex::encode(hmac_sha256(&node_hex(token_hash_hex), message.as_bytes()))
}

/// `proofForToken`: what the phone sends, holding the token itself.
pub fn proof_for_token(device_token: &str, message: &str) -> String {
    challenge_proof(&hash_secret(device_token), message)
}

/// `sameHash`, in constant time. Node throws for hex of different decoded lengths; the routes check the shape first.
pub fn same_hash(a: &str, b: &str) -> bool {
    use subtle::ConstantTimeEq as _;
    if a.len() != b.len() {
        return false;
    }
    let (x, y) = (node_hex(a), node_hex(b));
    x.len() == y.len() && bool::from(x.ct_eq(&y))
}

/// `normalizePairingCode`: upper case, no JS whitespace and no dashes.
pub fn normalize_pairing_code(raw: &str) -> String {
    raw.to_uppercase()
        .chars()
        .filter(|&c| c != '-' && !is_js_space(c))
        .collect()
}

/// The first `units` UTF-16 units of `s`; half a surrogate pair at the cut becomes U+FFFD, as SQLite stores it.
fn cut_utf16(s: &str, units: usize) -> String {
    let mut out = String::new();
    let mut used = 0;
    for c in s.chars() {
        let w = c.len_utf16();
        if used + w > units {
            if used < units {
                out.push('\u{FFFD}');
            }
            break;
        }
        out.push(c);
        used += w;
    }
    out
}

/// `cleanLabel`: control characters out, whitespace collapsed, at most 80 UTF-16 units; "" when nothing is left.
pub fn clean_label(raw: &str) -> String {
    let control = |c: char| matches!(c as u32, 0x00..=0x1F | 0x7F..=0x9F);
    let mut spaced = String::new();
    let mut in_space = false;
    for c in raw.chars() {
        if control(c) || is_js_space(c) {
            if !in_space {
                spaced.push(' ');
            }
            in_space = true;
        } else {
            spaced.push(c);
            in_space = false;
        }
    }
    cut_utf16(js_trim(&spaced), MAX_LABEL)
}

/// `sanitizeDeviceLabel`.
pub fn sanitize_device_label(raw: &str) -> String {
    let label = clean_label(raw);
    if label.is_empty() {
        "Phone".into()
    } else {
        label
    }
}

/// `isPhonePairingOffered`: `AASC_PHONE_PAIRING` wins over the file's `phonePairing`; on by default.
pub fn pairing_offered(config_phone_pairing: Option<bool>, env: Option<&str>) -> bool {
    match js_trim(env.unwrap_or("")).to_lowercase().as_str() {
        "1" | "true" => true,
        "0" | "false" => false,
        _ => config_phone_pairing != Some(false),
    }
}

/// `shouldAdvertise`: only while a phone could use it.
pub fn should_advertise(
    password_enabled: bool,
    pairing_offered: bool,
    active_phones: usize,
) -> bool {
    password_enabled && (pairing_offered || active_phones > 0)
}

pub const AASC_SERVICE_TYPE: &str = "_aasc._tcp";

/// `serviceInstanceName`: control characters out, at most one DNS label (63 bytes) of UTF-8, never empty.
pub fn service_instance_name(raw: &str) -> String {
    let control = |c: char| matches!(c as u32, 0x00..=0x1F | 0x7F..=0x9F);
    let mut spaced = String::new();
    let mut in_space = false;
    for c in raw.chars() {
        if control(c) || is_js_space(c) {
            if !in_space {
                spaced.push(' ');
            }
            in_space = true;
        } else {
            spaced.push(c);
            in_space = false;
        }
    }
    let mut out = String::new();
    for c in js_trim(&spaced).chars() {
        if out.len() + c.len_utf8() > 63 {
            break;
        }
        out.push(c);
    }
    let out = js_trim(&out);
    if out.is_empty() {
        "AASC".into()
    } else {
        out.to_string()
    }
}

/// Where phones find this Mac: the QR's addresses (`PairingTarget`).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Target {
    pub name: String,
    pub port: u16,
    pub lan: Option<String>,
    pub tailnet: Option<String>,
    pub public_address: Option<String>,
    pub tls_fingerprint: Option<String>,
}

/// `chosenTarget`: only the chosen address kinds left in it.
pub fn chosen_target(target: &Target, include: &[&str]) -> Target {
    Target {
        name: target.name.clone(),
        port: target.port,
        lan: target.lan.clone().filter(|_| include.contains(&"lan")),
        tailnet: target
            .tailnet
            .clone()
            .filter(|_| include.contains(&"tailnet")),
        public_address: target
            .public_address
            .clone()
            .filter(|a| include.contains(&"public") && !a.is_empty()),
        tls_fingerprint: target.tls_fingerprint.clone().filter(|f| !f.is_empty()),
    }
}

/// `URLSearchParams` serialization (application/x-www-form-urlencoded, spaces as `+`).
fn form(pairs: &[(&str, &str)]) -> String {
    form_urlencoded::Serializer::new(String::new())
        .extend_pairs(pairs)
        .finish()
}

/// `buildPairingLink`: the Mac's name, addresses, port and one-time code, in the fragment.
pub fn pairing_link(target: &Target, mac_code: &str) -> String {
    let port = target.port.to_string();
    let mut pairs: Vec<(&str, &str)> = vec![("v", "2"), ("name", &target.name)];
    fn filled(o: &Option<String>) -> Option<&str> {
        o.as_deref().filter(|s| !s.is_empty())
    }
    if let Some(v) = filled(&target.lan) {
        pairs.push(("lan", v));
    }
    if let Some(v) = filled(&target.tailnet) {
        pairs.push(("ts", v));
    }
    if let Some(v) = filled(&target.public_address) {
        pairs.push(("pub", v));
    }
    if let Some(v) = filled(&target.tls_fingerprint) {
        pairs.push(("fp", v));
    }
    pairs.push(("p", &port));
    pairs.push(("mc", mac_code));
    format!("{PAIRING_LINK_BASE}#{}", form(&pairs))
}

/// A new pairing code (`createPairingCode`).
pub struct NewCode {
    pub code: String,
    pub expires_at: f64,
    pub code_ref: String,
}

/// A redeemed code: the pending (or auto-approved) device and its token, shown this once.
pub struct Redeemed {
    pub device: Record,
    pub device_token: String,
}

/// `machineProver`: whom a /identify question names, and the answer over an address.
pub struct Prover {
    pub vouched: bool,
    token_hash: Option<String>,
    decoy_key: [u8; 32],
    tag: String,
    phone_nonce: String,
}

impl Prover {
    pub fn over(&self, address: &str) -> String {
        match &self.token_hash {
            Some(h) => challenge_proof(
                h,
                &format!("{MAC_PROOF_PREFIX}{}:{address}", self.phone_nonce),
            ),
            None => hex::encode(hmac_sha256(
                &self.decoy_key,
                format!("{}:{}:{address}", self.tag, self.phone_nonce).as_bytes(),
            )),
        }
    }
}

impl<S: Store> DeviceAuth<S> {
    pub fn new(store: S, epoch: Option<String>) -> Self {
        let mut decoy_key = [0u8; 32];
        decoy_key.copy_from_slice(&random_bytes(32));
        Self {
            store,
            codes: IndexMap::new(),
            challenges: IndexMap::new(),
            decoy_key,
            epoch,
            events: Vec::new(),
        }
    }

    /// What happened since the last call, for the caller to act on (cut sessions, close sockets).
    pub fn take_events(&mut self) -> Vec<Event> {
        std::mem::take(&mut self.events)
    }

    fn prune_challenges(&mut self, now: f64) {
        self.challenges.retain(|_, (_, expires)| *expires > now);
    }

    fn prune_codes(&mut self, now: f64) {
        self.codes.retain(|_, e| e.expires_at > now);
    }

    fn revoke_record(&mut self, rec: &Record, now: f64) {
        if rec.status == Status::Revoked {
            return;
        }
        self.store.update(
            &rec.id,
            &Patch {
                status: Some(Status::Revoked),
                revoked_at: Some(now),
                ..Patch::default()
            },
        );
        self.events.push(Event::Revoked(Record {
            status: Status::Revoked,
            revoked_at: Some(now),
            ..rec.clone()
        }));
    }

    fn drop_record(&mut self, rec: &Record, now: f64) {
        self.store.remove(&rec.id);
        self.events.push(Event::Revoked(Record {
            status: Status::Revoked,
            revoked_at: Some(now),
            ..rec.clone()
        }));
    }

    fn expire_pending(&mut self, now: f64) {
        let cutoff = now - PENDING_TTL_MS;
        for rec in self.store.list_live() {
            if rec.status == Status::Pending && rec.created_at <= cutoff {
                self.revoke_record(&rec, now);
            }
        }
    }

    fn is_provisional(rec: &Record) -> bool {
        rec.origin == "account"
            && rec.status == Status::Active
            && rec.last_seen_at.is_none()
            && rec.approved_at == Some(rec.created_at)
    }

    fn sweep_provisional(&mut self, now: f64) {
        let cutoff = now - PROVISIONAL_ACCOUNT_TTL_MS;
        for rec in self.store.list_live() {
            if Self::is_provisional(&rec) && rec.created_at <= cutoff {
                self.drop_record(&rec, now);
            }
        }
    }

    /// Consume a challenge and check the proof against the device's stored token hash.
    fn verify_proof(
        &mut self,
        device_id: &str,
        nonce: &str,
        proof: &str,
        now: f64,
    ) -> Option<Record> {
        self.prune_challenges(now);
        let (owner, _) = self.challenges.get(nonce)?;
        if owner != device_id {
            return None;
        }
        self.challenges.shift_remove(nonce); // single use, right or wrong
        let rec = self.store.get(device_id)?;
        let well_formed = proof.len() == 64
            && proof
                .bytes()
                .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
        (well_formed && same_hash(&challenge_proof(&rec.token_hash, nonce), proof)).then_some(rec)
    }

    pub fn has_pairing_code(&mut self, code: &str, now: f64) -> bool {
        self.prune_codes(now);
        self.codes
            .contains_key(&hash_secret(&normalize_pairing_code(code)))
    }

    pub fn invalidate_pairing_code(&mut self, code: &str) {
        self.codes
            .shift_remove(&hash_secret(&normalize_pairing_code(code)));
    }

    pub fn clear_pairing_codes(&mut self) {
        self.codes.clear();
    }

    /// A new pairing code, or none when three are open already. `platform`: `phone` or `desktop` only.
    pub fn create_pairing_code(
        &mut self,
        platform: Option<&'static str>,
        auto_approve: bool,
        now: f64,
    ) -> Option<NewCode> {
        self.prune_codes(now);
        if self.codes.len() >= MAX_OUTSTANDING_CODES {
            return None;
        }
        let code: String = random_bytes(CODE_LENGTH)
            .iter()
            .map(|b| CODE_ALPHABET[(b & 31) as usize] as char)
            .collect();
        let expires_at = now + PAIRING_CODE_TTL_MS;
        let code_ref = hex::encode(random_bytes(16));
        self.codes.insert(
            hash_secret(&code),
            CodeEntry {
                expires_at,
                code_ref: code_ref.clone(),
                platform,
                auto_approve: platform == Some("desktop") && auto_approve,
            },
        );
        Some(NewCode {
            code,
            expires_at,
            code_ref,
        })
    }

    /// Withdraw an unused code by its reference. False when it was used, expired or never made.
    pub fn cancel_pairing_code(&mut self, code_ref: &str, now: f64) -> bool {
        self.prune_codes(now);
        match self.codes.iter().position(|(_, e)| e.code_ref == code_ref) {
            Some(i) => {
                self.codes.shift_remove_index(i);
                true
            }
            None => false,
        }
    }

    pub fn open_code_count(&mut self, now: f64) -> usize {
        self.prune_codes(now);
        self.codes.len()
    }

    /// Redeem a pairing code: the device comes back pending, with its token shown this once.
    pub fn redeem(
        &mut self,
        code: &str,
        label: &str,
        platform: &str,
        now: f64,
    ) -> Option<Redeemed> {
        self.prune_codes(now);
        let hash = hash_secret(&normalize_pairing_code(code));
        let entry = self.codes.get(&hash)?;
        let kind = if platform == "desktop" {
            "desktop"
        } else {
            "phone"
        };
        if entry.platform.is_some_and(|p| p != kind) {
            return None;
        }
        let auto = entry.auto_approve;
        self.codes.shift_remove(&hash); // single use, even if the rest fails
        let device_token = base64url(&random_bytes(32));
        let cleaned = clean_label(label);
        let device = Record {
            id: uuid::Uuid::new_v4().to_string(),
            label: if !cleaned.is_empty() {
                cleaned
            } else if platform == "desktop" {
                "Computer".into()
            } else {
                "Phone".into()
            },
            platform: platform.to_string(),
            token_hash: hash_secret(&device_token),
            status: if auto {
                Status::Active
            } else {
                Status::Pending
            },
            confirm_code: format!("{:06}", random_below(1_000_000)),
            be_code_ref: None,
            be_code_ref_mac_bound: false,
            credential_epoch: self.epoch.clone(),
            origin: "code".into(),
            account_email: None,
            account_phone_id: None,
            created_at: now,
            approved_at: auto.then_some(now),
            last_seen_at: None,
            revoked_at: None,
        };
        self.store.insert(&device);
        Some(Redeemed {
            device,
            device_token,
        })
    }

    /// A single-use nonce for the next sign-in or unpair, issued for any id (the answer says nothing of which exist).
    pub fn create_challenge(&mut self, device_id: &str, now: f64) -> (String, f64) {
        self.prune_challenges(now);
        let mine: Vec<String> = self
            .challenges
            .iter()
            .filter(|(_, (d, _))| d == device_id)
            .map(|(n, _)| n.clone())
            .collect();
        let excess = (mine.len() + 1).saturating_sub(MAX_CHALLENGES_PER_DEVICE);
        for nonce in mine.iter().take(excess) {
            self.challenges.shift_remove(nonce);
        }
        let nonce = base64url(&random_bytes(24));
        let expires_at = now + CHALLENGE_TTL_MS;
        self.challenges
            .insert(nonce.clone(), (device_id.to_string(), expires_at));
        (nonce, expires_at)
    }

    /// Prove the device token (challenge + HMAC) for permission to open a session.
    pub fn exchange(
        &mut self,
        device_id: &str,
        nonce: &str,
        proof: &str,
        now: f64,
    ) -> Result<Record, Refusal> {
        self.expire_pending(now);
        self.sweep_provisional(now);
        let rec = self
            .verify_proof(device_id, nonce, proof, now)
            .ok_or(Refusal::Invalid)?;
        if rec.status == Status::Revoked {
            return Err(Refusal::Revoked);
        }
        if rec.credential_epoch != self.epoch {
            self.revoke_record(&rec, now); // the dashboard password changed since this phone paired
            return Err(Refusal::Revoked);
        }
        if rec.status == Status::Pending {
            return Err(Refusal::Pending);
        }
        self.store.update(
            &rec.id,
            &Patch {
                last_seen_at: Some(now),
                ..Patch::default()
            },
        );
        Ok(Record {
            last_seen_at: Some(now),
            ..rec
        })
    }

    pub fn approve(&mut self, id: &str, now: f64) -> Option<Record> {
        self.expire_pending(now);
        let rec = self.store.get(id).filter(|r| r.status == Status::Pending)?;
        let approved_at = if rec.origin == "account" {
            now.max(rec.created_at + 1.0)
        } else {
            now
        };
        self.store.update(
            id,
            &Patch {
                status: Some(Status::Active),
                approved_at: Some(approved_at),
                ..Patch::default()
            },
        );
        let backend = rec.account_phone_id.as_deref().filter(|b| !b.is_empty());
        if let Some(backend) =
            backend.filter(|_| rec.origin == "account" && rec.platform == "desktop")
        {
            let siblings: Vec<Record> = self
                .store
                .list_live()
                .into_iter()
                .filter(|r| {
                    r.id != rec.id
                        && r.origin == "account"
                        && r.platform == "desktop"
                        && r.account_phone_id.as_deref() == Some(backend)
                })
                .collect();
            for s in siblings {
                self.drop_record(&s, now);
            }
        }
        Some(Record {
            status: Status::Active,
            approved_at: Some(approved_at),
            ..rec
        })
    }

    /// The desktop allowed `id` and named older pairings of the same phone to revoke: only active rows with the same
    /// platform and name (case and outer spaces aside) go.
    pub fn replace_twins(
        &mut self,
        id: &str,
        ids: &[String],
        now: f64,
    ) -> (Vec<String>, Vec<String>) {
        let fresh = self.store.get(id);
        let same_name = |a: &str, b: &str| js_trim(a).to_lowercase() == js_trim(b).to_lowercase();
        let (mut replaced, mut skipped) = (Vec::new(), Vec::new());
        for old in ids {
            let rec = if old == id { None } else { self.store.get(old) };
            let twin = match (&fresh, &rec) {
                (Some(f), Some(r)) => {
                    f.status == Status::Active
                        && r.status == Status::Active
                        && r.platform == f.platform
                        && same_name(&r.label, &f.label)
                }
                _ => false,
            };
            match rec {
                Some(r) if twin => {
                    self.revoke_record(&r, now);
                    replaced.push(old.clone());
                }
                _ => skipped.push(old.clone()),
            }
        }
        (replaced, skipped)
    }

    /// Refuse a pending phone. Its row is deleted; it never had access.
    pub fn deny(&mut self, id: &str, now: f64) -> bool {
        let Some(rec) = self.store.get(id).filter(|r| r.status == Status::Pending) else {
            return false;
        };
        self.drop_record(&rec, now);
        true
    }

    pub fn revoke(&mut self, id: &str, now: f64) -> bool {
        let Some(rec) = self.store.get(id).filter(|r| r.status != Status::Revoked) else {
            return false;
        };
        self.revoke_record(&rec, now);
        let gone = Record {
            status: Status::Revoked,
            revoked_at: Some(now),
            ..rec
        };
        self.events.push(Event::RemovedByOwner(gone, "revoke"));
        true
    }

    /// The desktop names a pending or approved phone. None for an unknown or revoked one, or a name that cleans to "".
    pub fn rename(&mut self, id: &str, label: &str) -> Option<Record> {
        let rec = self.store.get(id)?;
        let cleaned = clean_label(label);
        if rec.status == Status::Revoked || cleaned.is_empty() {
            return None;
        }
        self.store.update(
            id,
            &Patch {
                label: Some(cleaned.clone()),
                ..Patch::default()
            },
        );
        Some(Record {
            label: cleaned,
            ..rec
        })
    }

    /// End an approved phone's sessions and sockets without revoking it.
    pub fn sign_out(&mut self, id: &str) -> Option<Record> {
        let rec = self.store.get(id).filter(|r| r.status == Status::Active)?;
        self.events.push(Event::SignedOut(rec.clone()));
        Some(rec)
    }

    /// The phone removes itself, proving its token as at sign-in.
    pub fn unpair(&mut self, device_id: &str, nonce: &str, proof: &str, now: f64) -> bool {
        let Some(rec) = self
            .verify_proof(device_id, nonce, proof, now)
            .filter(|r| r.status != Status::Revoked)
        else {
            return false;
        };
        self.revoke_record(&rec, now);
        let gone = Record {
            status: Status::Revoked,
            revoked_at: Some(now),
            ..rec
        };
        self.events.push(Event::RemovedByOwner(gone, "unpair"));
        true
    }

    pub fn list(&mut self, now: f64) -> Vec<Record> {
        self.expire_pending(now);
        self.sweep_provisional(now);
        self.store.list_live()
    }

    /// Who asks /identify: the approved record, under the current password, whose key made `tag`; else the decoy.
    pub fn mac_prover(&self, tag: &str, phone_nonce: &str) -> Prover {
        let message = format!("{WHO_TAG_PREFIX}{phone_nonce}");
        let rec = self.store.list_live().into_iter().find(|r| {
            r.status == Status::Active
                && r.credential_epoch == self.epoch
                && same_hash(&challenge_proof(&r.token_hash, &message), tag)
        });
        Prover {
            vouched: rec.is_some(),
            token_hash: rec.map(|r| r.token_hash),
            decoy_key: self.decoy_key,
            tag: tag.to_string(),
            phone_nonce: phone_nonce.to_string(),
        }
    }

    fn proving(&self, id: &str) -> Option<Record> {
        self.store
            .get(id)
            .filter(|r| r.status == Status::Active && r.credential_epoch == self.epoch)
    }

    /// The Tailscale address (`-` for none) and port this Mac tells the phone, proved with its key.
    pub fn paths_proof(
        &self,
        id: &str,
        nonce: &str,
        tailnet: Option<&str>,
        port: f64,
    ) -> Option<String> {
        let rec = self.proving(id)?;
        let port = liteplus_jsjson::number_to_string(port);
        Some(challenge_proof(
            &rec.token_hash,
            &format!(
                "{PATHS_PROOF_PREFIX}{nonce}:{}:{port}",
                tailnet.unwrap_or("-")
            ),
        ))
    }

    /// This Mac's home-network TLS pin, proved with the phone's key.
    pub fn tls_proof(&self, id: &str, nonce: &str, fingerprint: &str) -> Option<String> {
        let rec = self.proving(id)?;
        Some(challenge_proof(
            &rec.token_hash,
            &format!("{TLS_PROOF_PREFIX}{nonce}:{fingerprint}"),
        ))
    }

    /// May this phone get a backend code? Only approved, under the current password.
    pub fn backend_code_holder(&mut self, id: &str, now: f64) -> Result<Record, Refusal> {
        self.expire_pending(now);
        let rec = self.store.get(id).ok_or(Refusal::Unknown)?;
        if rec.status == Status::Revoked {
            return Err(Refusal::Revoked);
        }
        if rec.credential_epoch != self.epoch {
            self.revoke_record(&rec, now);
            return Err(Refusal::Revoked);
        }
        if rec.status == Status::Pending {
            return Err(Refusal::Pending);
        }
        Ok(rec)
    }

    pub fn bind_backend_code(&mut self, id: &str, code_ref: &str) -> bool {
        if self
            .store
            .get(id)
            .filter(|r| r.status == Status::Active)
            .is_none()
        {
            return false;
        }
        let patch = Patch {
            be_code_ref: Some(code_ref.into()),
            be_code_ref_mac_bound: Some(true),
            ..Patch::default()
        };
        self.store.update(id, &patch);
        true
    }

    /// The backend codes bound to phones still paired, in list order without repeats.
    pub fn linked_backend_code_refs(&self) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for r in self.store.list_live() {
            let bound = r.be_code_ref_mac_bound;
            if let Some(c) = r
                .be_code_ref
                .filter(|c| bound && !c.is_empty() && !out.contains(c))
            {
                out.push(c);
            }
        }
        out
    }

    /// Revoke every device whose token came from another dashboard password; nothing while none is set.
    pub fn revoke_stale_credentials(&mut self, now: f64) -> usize {
        let Some(epoch) = self.epoch.clone() else {
            return 0;
        };
        let stale: Vec<Record> = self
            .store
            .list_live()
            .into_iter()
            .filter(|r| r.credential_epoch.as_deref() != Some(&epoch))
            .collect();
        for r in &stale {
            self.revoke_record(r, now);
        }
        stale.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hmac_matches_rfc4231() {
        let out = hmac_sha256(&[0x0b; 20], b"Hi There");
        assert_eq!(
            hex::encode(out),
            "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"
        );
        let long = hmac_sha256(
            &[0xaa; 131],
            b"Test Using Larger Than Block-Size Key - Hash Key First",
        );
        assert_eq!(
            hex::encode(long),
            "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54"
        );
    }

    #[test]
    fn a_phone_pairs_waits_for_allow_and_signs_in() {
        let mut auth = DeviceAuth::new(MemoryStore::default(), Some("e1".into()));
        let code = auth.create_pairing_code(None, false, 0.0).expect("a code");
        let got = auth
            .redeem(&code.code.to_lowercase(), "  My\tPhone ", "ios", 1.0)
            .expect("redeemed");
        assert_eq!(got.device.label, "My Phone");
        assert!(
            auth.redeem(&code.code, "x", "ios", 1.0).is_none(),
            "single use"
        );
        let id = got.device.id.clone();
        let (nonce, _) = auth.create_challenge(&id, 2.0);
        let proof = proof_for_token(&got.device_token, &nonce);
        assert_eq!(
            auth.exchange(&id, &nonce, &proof, 3.0),
            Err(Refusal::Pending)
        );
        assert!(auth.approve(&id, 4.0).is_some());
        let (nonce, _) = auth.create_challenge(&id, 5.0);
        assert_eq!(
            auth.exchange(
                &id,
                &nonce,
                &proof_for_token(&got.device_token, &nonce),
                6.0
            )
            .map(|r| r.last_seen_at),
            Ok(Some(6.0))
        );
        assert_eq!(
            auth.exchange(
                &id,
                &nonce,
                &proof_for_token(&got.device_token, &nonce),
                7.0
            ),
            Err(Refusal::Invalid),
            "nonce used"
        );
        let tag = proof_for_token(&got.device_token, &format!("{WHO_TAG_PREFIX}abc"));
        assert!(auth.mac_prover(&tag, "abc").vouched);
        auth.epoch = Some("e2".into());
        assert_eq!(auth.revoke_stale_credentials(8.0), 1);
        assert!(matches!(auth.take_events().last(), Some(Event::Revoked(r)) if r.id == id));
    }

    #[test]
    fn labels_and_links_like_node() {
        assert_eq!(clean_label("\u{0}\u{85}a  b\u{FEFF}"), "a b");
        assert_eq!(
            clean_label(&format!("{}😀", "x".repeat(79))),
            format!("{}\u{FFFD}", "x".repeat(79))
        );
        assert_eq!(normalize_pairing_code("ab-cd ef"), "ABCDEF");
        let t = Target {
            name: "My Mac".into(),
            port: 3000,
            lan: Some("192.168.1.2".into()),
            ..Target::default()
        };
        assert_eq!(
            pairing_link(&t, "ABC"),
            "https://aasc.work/pair#v=2&name=My+Mac&lan=192.168.1.2&p=3000&mc=ABC"
        );
        assert_eq!(service_instance_name(&"é".repeat(40)), "é".repeat(31));
        assert!(pairing_offered(None, Some(" TRUE ")) && !pairing_offered(Some(true), Some("0")));
    }
}
