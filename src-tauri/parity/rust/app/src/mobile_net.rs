//! What the phone routes (mobile.rs) stand on with LITEPLUS_AUTH=1: the `mobile_devices` table in the front door's
//! database (db.ts's DDL and statements), where phones find this Mac (index.ts `pairingTarget`: the home-network,
//! Tailscale and public addresses and the TLS pin), and the Bonjour advertisement (lanAdvertiser.ts).
use std::sync::{LazyLock, Mutex, OnceLock};
use std::time::{Duration, Instant};

use liteplus_jsjson::{Json, parse, units};
use liteplus_server::db::Val;
use liteplus_server::devices::{Patch, Record, Status, Store, Target, service_instance_name};
use liteplus_server::network::{
    Iface, TailscaleReport, pairing_lan_ip, parse_tailscale, public_address, public_interface_ip,
    tailnet_ip, tailscale_address,
};

/// db.ts's `MOBILE_DEVICES_DDL` and the two tables beside it, then the column added later.
const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS mobile_devices (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('ios','android','desktop')),
  token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('pending','active','revoked')),
  confirm_code TEXT NOT NULL,
  be_code_ref TEXT,
  be_code_ref_mac_bound INTEGER NOT NULL DEFAULT 0,
  credential_epoch TEXT,
  origin TEXT NOT NULL DEFAULT 'code' CHECK (origin IN ('code','account')),
  account_email TEXT,
  account_phone_id TEXT,
  created_at INTEGER NOT NULL,
  approved_at INTEGER,
  last_seen_at INTEGER,
  revoked_at INTEGER
);
CREATE TABLE IF NOT EXISTS mobile_account_denied (
  phone_device_id TEXT PRIMARY KEY,
  denied_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mobile_backend_codes (
  code_ref TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  minted_at INTEGER NOT NULL,
  expires_at INTEGER
);";

/// The device rows, in the database `LITEPLUS_DB` names; with none (a test run without one), in memory.
pub struct SqlStore {
    memory: liteplus_server::devices::MemoryStore,
}

impl SqlStore {
    pub fn open() -> Self {
        if let Some(db) = crate::native::DB.as_ref()
            && let Ok(db) = db.lock()
        {
            if let Err(e) = db.exec(SCHEMA) {
                eprintln!("[mobile] Could not create the phone tables: {e}");
            }
            let _ = db.exec("ALTER TABLE mobile_devices ADD COLUMN hosted_identity TEXT"); // there already: skip
        }
        Self {
            memory: Default::default(),
        }
    }
}

fn text(o: &liteplus_jsjson::Object, k: &str) -> Option<String> {
    match o.get(&units(k)) {
        Some(Json::Str(s)) => Some(String::from_utf16_lossy(s)),
        _ => None,
    }
}

fn number(o: &liteplus_jsjson::Object, k: &str) -> Option<f64> {
    match o.get(&units(k)) {
        Some(Json::Num(n)) => Some(*n),
        _ => None,
    }
}

fn record(row: &Json) -> Option<Record> {
    let Json::Obj(o) = row else { return None };
    Some(Record {
        id: text(o, "id")?,
        label: text(o, "label").unwrap_or_default(),
        platform: text(o, "platform").unwrap_or_default(),
        token_hash: text(o, "token_hash").unwrap_or_default(),
        status: Status::parse(&text(o, "status")?)?,
        confirm_code: text(o, "confirm_code").unwrap_or_default(),
        be_code_ref: text(o, "be_code_ref"),
        be_code_ref_mac_bound: number(o, "be_code_ref_mac_bound").is_some_and(|n| n != 0.0),
        credential_epoch: text(o, "credential_epoch"),
        origin: text(o, "origin").unwrap_or_else(|| "code".into()),
        account_email: text(o, "account_email"),
        account_phone_id: text(o, "account_phone_id"),
        created_at: number(o, "created_at").unwrap_or(0.0),
        approved_at: number(o, "approved_at"),
        last_seen_at: number(o, "last_seen_at"),
        revoked_at: number(o, "revoked_at"),
    })
}

fn opt(v: &Option<String>) -> Val {
    v.as_ref().map_or(Val::Null, |t| Val::Text(t.clone()))
}

fn opt_num(v: Option<f64>) -> Val {
    v.map_or(Val::Null, Val::Num)
}

/// The database, when there is one; else the in-memory rows.
fn with_db<T>(f: impl FnOnce(&liteplus_server::db::Db) -> T) -> Option<T> {
    let db = crate::native::DB.as_ref()?;
    let db = db.lock().ok()?;
    Some(f(&db))
}

impl Store for SqlStore {
    fn insert(&mut self, r: &Record) {
        let sql = "INSERT INTO mobile_devices (id, label, platform, token_hash, status, confirm_code, be_code_ref,
    be_code_ref_mac_bound, credential_epoch, origin, account_email, account_phone_id, created_at, approved_at,
    last_seen_at, revoked_at, hosted_identity) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, NULL)";
        let args = [
            Val::Text(r.id.clone()),
            Val::Text(r.label.clone()),
            Val::Text(r.platform.clone()),
            Val::Text(r.token_hash.clone()),
            Val::Text(r.status.as_str().into()),
            Val::Text(r.confirm_code.clone()),
            opt(&r.be_code_ref),
            Val::Num(if r.be_code_ref_mac_bound { 1.0 } else { 0.0 }),
            opt(&r.credential_epoch),
            Val::Text(r.origin.clone()),
            opt(&r.account_email),
            opt(&r.account_phone_id),
            Val::Num(r.created_at),
            opt_num(r.approved_at),
            opt_num(r.last_seen_at),
            opt_num(r.revoked_at),
        ];
        match with_db(|db| db.run(sql, &args)) {
            Some(Err(e)) => eprintln!("[mobile] Could not save a paired device: {e}"),
            Some(Ok(())) => {}
            None => self.memory.insert(r),
        }
    }

    fn get(&self, id: &str) -> Option<Record> {
        let sql = "SELECT * FROM mobile_devices WHERE id = ?1";
        match with_db(|db| db.all(sql, &[Val::Text(id.into())])) {
            Some(rows) => rows.ok()?.first().and_then(record),
            None => self.memory.get(id),
        }
    }

    fn update(&mut self, id: &str, p: &Patch) {
        let mut sets: Vec<&str> = Vec::new();
        let mut args: Vec<Val> = Vec::new();
        let mut add = |col: &'static str, v: Val| {
            sets.push(col);
            args.push(v);
        };
        if let Some(v) = &p.label {
            add("label", Val::Text(v.clone()));
        }
        if let Some(v) = p.status {
            add("status", Val::Text(v.as_str().into()));
        }
        if let Some(v) = p.approved_at {
            add("approved_at", Val::Num(v));
        }
        if let Some(v) = p.last_seen_at {
            add("last_seen_at", Val::Num(v));
        }
        if let Some(v) = p.revoked_at {
            add("revoked_at", Val::Num(v));
        }
        if let Some(v) = &p.be_code_ref {
            add("be_code_ref", Val::Text(v.clone()));
        }
        if let Some(v) = p.be_code_ref_mac_bound {
            add("be_code_ref_mac_bound", Val::Num(if v { 1.0 } else { 0.0 }));
        }
        if sets.is_empty() {
            return;
        }
        let list: Vec<String> = sets
            .iter()
            .enumerate()
            .map(|(i, c)| format!("{c} = ?{}", i + 1))
            .collect();
        let sql = format!(
            "UPDATE mobile_devices SET {} WHERE id = ?{}",
            list.join(", "),
            sets.len() + 1
        );
        args.push(Val::Text(id.into()));
        match with_db(|db| db.run(&sql, &args)) {
            Some(Err(e)) => eprintln!("[mobile] Could not update a paired device: {e}"),
            Some(Ok(())) => {}
            None => self.memory.update(id, p),
        }
    }

    fn list_live(&self) -> Vec<Record> {
        let sql = "SELECT * FROM mobile_devices WHERE status != 'revoked' ORDER BY created_at";
        match with_db(|db| db.all(sql, &[])) {
            Some(rows) => rows.unwrap_or_default().iter().filter_map(record).collect(),
            None => self.memory.list_live(),
        }
    }

    fn remove(&mut self, id: &str) {
        let sql = "DELETE FROM mobile_devices WHERE id = ?1";
        match with_db(|db| db.run(sql, &[Val::Text(id.into())])) {
            Some(Err(e)) => eprintln!("[mobile] Could not remove a paired device: {e}"),
            Some(Ok(())) => {}
            None => self.memory.remove(id),
        }
    }
}

/// The IPv4 addresses of every interface, in the system's order (`os.networkInterfaces()`).
pub fn interfaces() -> Vec<Iface> {
    let mut out = Vec::new();
    let mut head: *mut libc::ifaddrs = std::ptr::null_mut();
    // SAFETY: getifaddrs fills `head` with a list this function frees below; each entry is read while it lives.
    if unsafe { libc::getifaddrs(&mut head) } != 0 {
        return out;
    }
    let mut at = head;
    while !at.is_null() {
        // SAFETY: `at` is an entry of the list getifaddrs returned, not freed yet.
        let entry = unsafe { &*at };
        at = entry.ifa_next;
        if entry.ifa_addr.is_null() || entry.ifa_name.is_null() {
            continue;
        }
        // SAFETY: a non-null ifa_addr points at a sockaddr whose family says its real type.
        let family = i32::from(unsafe { (*entry.ifa_addr).sa_family });
        if family != libc::AF_INET {
            continue;
        }
        // SAFETY: an AF_INET address is a sockaddr_in.
        let sin = unsafe { &*(entry.ifa_addr as *const libc::sockaddr_in) };
        let ip = std::net::Ipv4Addr::from(u32::from_be(sin.sin_addr.s_addr));
        // SAFETY: ifa_name is a NUL-terminated string owned by the list.
        let name = unsafe { std::ffi::CStr::from_ptr(entry.ifa_name) }
            .to_string_lossy()
            .into_owned();
        let internal = entry.ifa_flags & (libc::IFF_LOOPBACK as u32) != 0;
        out.push(Iface {
            name,
            address: ip.to_string(),
            internal,
        });
    }
    // SAFETY: `head` came from getifaddrs and is freed once.
    unsafe { libc::freeifaddrs(head) };
    out
}

/// tailscaleStatus.ts's CLI locations on macOS.
const TAILSCALE_CLIS: [&str; 3] = [
    "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
    "/usr/local/bin/tailscale",
    "/opt/homebrew/bin/tailscale",
];
const TAILSCALE_TIMEOUT: Duration = Duration::from_secs(3);
const TAILSCALE_CACHE: Duration = Duration::from_secs(5);

/// When the last probe ran, and the address it found.
type Probed = Option<(Instant, Option<String>)>;

static TAILSCALE: LazyLock<tokio::sync::Mutex<Probed>> =
    LazyLock::new(|| tokio::sync::Mutex::new(None));

/// `tailscaleProbe.status().address`, cached 5 s; one probe at a time (a second caller waits for the first's).
pub async fn tailnet_address() -> Option<String> {
    let mut cached = TAILSCALE.lock().await;
    if let Some((at, address)) = cached.as_ref()
        && at.elapsed() < TAILSCALE_CACHE
    {
        return address.clone();
    }
    let report = probe_cli().await;
    let address = tailscale_address(report.as_ref(), tailnet_ip(&interfaces()).as_deref());
    *cached = Some((Instant::now(), address.clone()));
    address
}

/// The installed CLI's `status --json`, whatever it exited with; none when there is no CLI or it printed nothing
/// readable.
async fn probe_cli() -> Option<TailscaleReport> {
    let cli = TAILSCALE_CLIS
        .iter()
        .find(|p| std::path::Path::new(p).exists())?;
    let run = tokio::process::Command::new(cli)
        .args(["status", "--json"])
        .env("TAILSCALE_BE_CLI", "1")
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .output();
    let out = tokio::time::timeout(TAILSCALE_TIMEOUT, run)
        .await
        .ok()?
        .ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    if text.trim().is_empty() {
        return None;
    }
    parse(&units(&text)).map(|j| parse_tailscale(&j))
}

/// The pin home-network HTTPS serves (lan_tls.rs), once it started.
pub static TLS_PIN: OnceLock<String> = OnceLock::new();

/// The port other devices dial: the front door's.
pub fn port() -> u16 {
    std::env::var("PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8080)
}

/// `os.hostname()` without `.local`.
pub fn name() -> String {
    let host = crate::cli_auth::host();
    host.strip_suffix(".local")
        .map(str::to_string)
        .unwrap_or(host)
}

/// server-config.json as the server read it at the start (Node reads `config` once).
static START_CONFIG: LazyLock<Option<liteplus_jsjson::Object>> = LazyLock::new(|| {
    let dir = std::env::var_os("LITEPLUS_DATA_DIR")?;
    let text =
        std::fs::read_to_string(std::path::Path::new(&dir).join("server-config.json")).ok()?;
    match parse(&units(&text)) {
        Some(Json::Obj(o)) => Some(o),
        _ => None,
    }
});

/// A key of the start-time config.
pub fn start_config(key: &str) -> Option<Json> {
    START_CONFIG.as_ref()?.get(&units(key)).cloned()
}

/// `isPhonePairingOffered(config, process.env)`.
pub fn pairing_offered() -> bool {
    let file = match start_config("phonePairing") {
        Some(Json::Bool(b)) => Some(b),
        _ => None,
    };
    liteplus_server::devices::pairing_offered(
        file,
        std::env::var("AASC_PHONE_PAIRING").ok().as_deref(),
    )
}

/// `pairingTarget()`.
pub async fn target() -> Target {
    let ifaces = interfaces();
    let config = match start_config("publicAddress") {
        Some(Json::Str(s)) => Some(String::from_utf16_lossy(&s)),
        _ => None,
    };
    let env = std::env::var("AASC_PUBLIC_ADDRESS").ok();
    let nic = public_interface_ip(&ifaces);
    Target {
        name: name(),
        port: port(),
        lan: pairing_lan_ip(&ifaces),
        tailnet: tailnet_address().await,
        public_address: public_address(env.as_deref(), config.as_deref(), nic.as_deref()),
        tls_fingerprint: TLS_PIN.get().cloned(),
    }
}

/// lanAdvertiser.ts's watchdog: the advertiser ends when this process's pipe closes, so a crashed server leaves no
/// advertisement.
const WATCHDOG_SCRIPT: &str = "exec 3<&0; \"$@\" </dev/null >/dev/null 2>&1 & p=$!; (cat <&3 >/dev/null 2>&1; kill \"$p\" 2>/dev/null) & wait \"$p\"";
const RESTART_DELAY: Duration = Duration::from_secs(30);
const MAX_RESTARTS: u32 = 5;
const NOT_INSTALLED: i32 = 127;

static ADVERTISING: Mutex<bool> = Mutex::new(false);

/// `startLanAdvertiserIfWanted`: at the start and when a first password is set.
pub fn advertise_if_wanted(active_phones: usize) {
    if std::env::var("AASC_LAN_ADVERTISER").is_ok_and(|v| v == "0") {
        return;
    }
    let wanted = liteplus_server::devices::should_advertise(
        crate::signin::password_enabled(),
        pairing_offered(),
        active_phones,
    );
    let Ok(mut on) = ADVERTISING.lock() else {
        return;
    };
    if *on || !wanted {
        return;
    }
    *on = true;
    let name = service_instance_name(&name());
    let port = port();
    eprintln!(
        "[mobile] Phones on this network can find {name} by Bonjour (_aasc._tcp, port {port})"
    );
    tokio::spawn(advertise(name, port));
}

async fn advertise(name: String, port: u16) {
    let mut restarts = 0;
    loop {
        let started = Instant::now();
        let child = tokio::process::Command::new("/bin/sh")
            .args([
                "-c",
                WATCHDOG_SCRIPT,
                "aasc-lan-advertiser",
                "dns-sd",
                "-R",
                &name,
                "_aasc._tcp",
                "local",
            ])
            .arg(port.to_string())
            .arg("v=1")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn();
        let Ok(mut child) = child else {
            eprintln!("[mobile] Bonjour advertiser failed to start");
            return;
        };
        // Held for the child's life: closing it is what ends the advertiser.
        let _pipe = child.stdin.take();
        let code = child.wait().await.ok().and_then(|s| s.code());
        if started.elapsed() >= RESTART_DELAY {
            restarts = 0;
        }
        if code == Some(NOT_INSTALLED) {
            eprintln!(
                "[mobile] dns-sd is not installed: phones can't find this Mac by Bonjour, only at its saved address"
            );
            return;
        }
        if restarts >= MAX_RESTARTS {
            let how = code.map_or("signal".to_string(), |c| c.to_string());
            eprintln!(
                "[mobile] Bonjour advertiser kept stopping (dns-sd exit {how}); phones won't find this Mac by Bonjour until AASC restarts"
            );
            return;
        }
        restarts += 1;
        tokio::time::sleep(RESTART_DELAY).await;
    }
}
