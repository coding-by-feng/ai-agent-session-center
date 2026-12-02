//! Idle sleep, "Sessions to close", and what a session holds: its memory and the disk it works on
//! (`server/sessionSleep.ts`, `closeSuggestions.ts`, `sessionMemory.ts`, `diskUsage.ts`), for plainly local
//! requests in switched mode.
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use axum::extract::{Request, State};
use axum::response::Response;
use liteplus_jsjson::{Json, Object, Units, parse, stringify, units};
use liteplus_server::idle::{self, Surroundings};
use liteplus_server::{memory, queue_mirror};

use crate::closing::{error, mine, path_id, resolve};
use crate::native::{DB, STORE, json, now_ms};
use crate::original::{self, Original};
use crate::terminals;

const SWEEP_EVERY: Duration = Duration::from_secs(60);
const DISK_CACHE: Duration = Duration::from_secs(30);
const PS_TIMEOUT: Duration = Duration::from_secs(5);
/// Disk readings kept.
const MOST_DISKS: usize = 200;

fn body(v: &Json) -> Response {
    json(String::from_utf16_lossy(&stringify(v)))
}

/// A folded card's id, and the terminal id it was kept under (its queue can still be under that one).
static FOLDED: LazyLock<Mutex<HashMap<Units, Units>>> = LazyLock::new(Default::default);

struct Live;

/// A queue item that is switched on; true for a queue that cannot be read. Switched, the queues are Rust's own;
/// otherwise they are read from the copy of Node's, once that is in step.
fn armed(id: &Units) -> bool {
    if !*terminals::SWITCHED && !crate::queues::live() {
        return true;
    }
    let read = DB
        .as_ref()
        .and_then(|db| db.lock().ok())
        .and_then(|db| queue_mirror::get(&db, &String::from_utf16_lossy(id)).ok());
    let Some(Json::Obj(queue)) = read.and_then(|t| parse(&t)) else {
        return true;
    };
    let off = |i: &Json| matches!(i, Json::Obj(i) if i.get(&units("disabled")) == Some(&Json::Bool(true)));
    matches!(queue.get(&units("items")), Some(Json::Arr(items)) if !items.iter().all(off))
}

impl Surroundings for Live {
    fn sleepable(&self, terminal: &Units) -> bool {
        let id = String::from_utf16_lossy(terminal);
        terminals::exists(&id) && !terminals::in_tmux(&id)
    }
    fn last_output(&self, terminal: &Units) -> Option<f64> {
        terminals::last_output(terminal)
    }
    fn has_armed_queue(&self, id: &Units) -> bool {
        let old = FOLDED.lock().ok().and_then(|f| f.get(id).cloned());
        armed(id) || old.is_some_and(|old| armed(&old))
    }
}

/// `healSplitCard`, announced: the id a card is under now.
pub fn heal(id: &str) -> String {
    let Ok(mut store) = STORE.lock() else {
        return id.to_string();
    };
    let Some(real) = store.heal_split(&units(id)) else {
        return id.to_string();
    };
    renamed(&units(id), &real);
    drop(store);
    crate::broadcast::now_replacing(&real, Some(&units(id)));
    String::from_utf16_lossy(&real)
}

/// Under the store: the old id must never be left naming nothing.
fn renamed(old: &Units, real: &Units) {
    let (was, is) = (
        String::from_utf16_lossy(old),
        String::from_utf16_lossy(real),
    );
    if let Ok(mut aliases) = crate::native::ALIASES.lock() {
        aliases.insert(was.clone(), is.clone());
    }
    crate::hub::migrate(old, real);
    if let Some(Ok(mut db)) = DB.as_ref().map(|d| d.lock()) {
        let _ = db.migrate_session_id(&was, &is);
    }
}

// ---- sleep ----

fn setting_file() -> Option<std::path::PathBuf> {
    if let Some(named) = std::env::var_os("AASC_SESSION_SLEEP_FILE").filter(|f| !f.is_empty()) {
        return Some(named.into());
    }
    let dir = std::env::var_os("LITEPLUS_DATA_DIR")?;
    Some(std::path::Path::new(&dir).join("session-sleep.json"))
}

/// Read each time: Node saves the file too (a request that is not plainly local), and a setting switched off
/// there must stop the sweep here.
fn minutes() -> u32 {
    let saved = setting_file().and_then(|f| std::fs::read_to_string(f).ok());
    saved.map_or(0, |t| idle::saved_minutes(&t))
}

/// One pass, as `sweepIdleSessions`: each card that may sleep is marked, then its terminal is closed.
async fn sweep() {
    let (now, minutes) = (now_ms(), minutes());
    if minutes == 0 {
        return;
    }
    let ids = STORE.lock().map(|s| s.ids()).unwrap_or_default();
    for listed in ids {
        let Some(terminal) = put_to_sleep(&listed, now, minutes) else {
            continue;
        };
        let _ = tokio::task::spawn_blocking(move || terminal.end()).await;
    }
}

/// The terminal to end, off the list, when the session listed under this id may sleep (and is now marked asleep).
fn put_to_sleep(listed: &Units, now: f64, minutes: u32) -> Option<terminals::Taken> {
    let mut store = STORE.lock().ok()?;
    let (id, was) = store.prepare_for_sleep(listed);
    if let Some(was) = &was {
        if let Ok(mut folded) = FOLDED.lock() {
            folded.insert(id.clone(), was.clone());
        }
        renamed(was, &id);
        drop(store);
        crate::broadcast::now_replacing(&id, Some(was));
        store = STORE.lock().ok()?;
    }
    let card = store.get(&id)?;
    if idle::sleep_refusal(card, now, minutes, &Live).is_some() {
        return None;
    }
    let terminal = crate::closing::text(card, "terminalId")?;
    store.set_asleep(&id, now);
    let taken = terminals::take_under(&mut store, &terminal);
    drop(store);
    crate::broadcast::now(&id);
    taken
}

pub fn start() {
    if !*terminals::SWITCHED {
        return;
    }
    tokio::spawn(async {
        loop {
            tokio::time::sleep(SWEEP_EVERY).await;
            sweep().await;
        }
    });
}

fn setting() -> Json {
    let choices = idle::SLEEP_CHOICES
        .map(|c| Json::Num(f64::from(c)))
        .to_vec();
    memory::ok(vec![
        ("idleMinutes", Json::Num(f64::from(minutes()))),
        ("choices", Json::Arr(choices)),
    ])
}

/// `GET /api/session-sleep-setting`.
pub async fn sleep_setting(State(node): State<Original>, req: Request) -> Response {
    match mine(&req) && setting_file().is_some() {
        true => body(&setting()),
        false => original::proxy(State(node), req).await,
    }
}

fn save(minutes: u32) -> std::io::Result<()> {
    let file = setting_file().ok_or(std::io::ErrorKind::NotFound)?;
    crate::settings::write_private(&file, &format!("{{\"idleMinutes\":{minutes}}}\n"))
}

/// `PUT /api/session-sleep-setting`.
pub async fn set_sleep(State(node): State<Original>, req: Request) -> Response {
    if !mine(&req) || setting_file().is_none() {
        return original::proxy(State(node), req).await;
    }
    let sent = match crate::agenda::body(req).await {
        (crate::agenda::Parsed::Body(b), _) => b,
        (crate::agenda::Parsed::Pass, req) => return original::proxy(State(node), req).await,
        _ => return error(413, "{\"ok\":false,\"error\":\"Payload too large\"}"),
    };
    let asked = match &sent {
        Some(Json::Obj(o)) => idle::sleep_choice(o.get(&units("idleMinutes"))),
        _ => None,
    };
    let Some(minutes) = asked else {
        let choices = idle::SLEEP_CHOICES.map(|c| c.to_string()).join(", ");
        let why = format!("{{\"ok\":false,\"error\":\"idleMinutes must be one of {choices}\"}}");
        return error(400, &why);
    };
    match save(minutes) {
        Ok(()) => body(&setting()),
        Err(_) => error(
            500,
            "{\"ok\":false,\"error\":\"Could not save the setting\"}",
        ),
    }
}

// ---- sessions to close ----

/// `req.query.quietMinutes` (Express 5's plain parser: no `[]`): the default when it is not given; `None` for
/// anything that is no choice.
fn quiet_minutes(query: &str) -> Option<u32> {
    let found: Vec<String> = form_urlencoded::parse(query.as_bytes())
        .filter(|(k, _)| k == "quietMinutes")
        .map(|(_, v)| v.into_owned())
        .collect();
    match found.as_slice() {
        [] => Some(idle::CLOSE_DEFAULT),
        [v] if v.bytes().all(|b| b.is_ascii_digit()) => {
            let asked: f64 = v.parse().ok()?;
            let choices = idle::CLOSE_CHOICES.into_iter();
            choices.into_iter().find(|c| f64::from(*c) == asked)
        }
        _ => None,
    }
}

/// `GET /api/session-close-suggestions`.
pub async fn close_suggestions(State(node): State<Original>, req: Request) -> Response {
    if !mine(&req) {
        return original::proxy(State(node), req).await;
    }
    let Some(minutes) = quiet_minutes(req.uri().query().unwrap_or_default()) else {
        let choices = idle::CLOSE_CHOICES.map(|c| c.to_string()).join(", ");
        let why = format!("{{\"ok\":false,\"error\":\"quietMinutes must be one of {choices}\"}}");
        return error(400, &why);
    };
    let now = now_ms();
    let cards = cards();
    let found = idle::close_suggestions(cards.iter(), now, minutes, &Live);
    body(&memory::ok(vec![
        ("at", Json::Num(now)),
        ("quietMinutes", Json::Num(f64::from(minutes))),
        ("suggestions", Json::Arr(found)),
    ]))
}

/// Every card, oldest first.
fn cards() -> Vec<Object> {
    let Ok(store) = STORE.lock() else {
        return Vec::new();
    };
    let ids = store.ids();
    ids.iter().filter_map(|id| store.get(id).cloned()).collect()
}

// ---- memory ----

type Sample = (f64, Json);
/// Held while `ps` runs: a second ask waits for the first one's reading, or for its failure (`FAILED`).
static SAMPLE: LazyLock<tokio::sync::Mutex<Option<Sample>>> = LazyLock::new(Default::default);
static FAILED: AtomicU64 = AtomicU64::new(0);

async fn read_ps() -> Option<Vec<memory::Proc>> {
    let mut ps = tokio::process::Command::new("ps");
    ps.args(["-axo", "pid=,ppid=,rss="]).kill_on_drop(true);
    ps.stdin(std::process::Stdio::null());
    let out = tokio::time::timeout(PS_TIMEOUT, ps.output())
        .await
        .ok()?
        .ok()?;
    out.status
        .success()
        .then(|| memory::parse_ps(&String::from_utf8_lossy(&out.stdout)))
}

/// `GET /api/session-memory`.
pub async fn session_memory(State(node): State<Original>, req: Request) -> Response {
    if !mine(&req) {
        return original::proxy(State(node), req).await;
    }
    let failures = FAILED.load(Ordering::Acquire);
    let mut held = SAMPLE.lock().await;
    let now = now_ms();
    if let Some((_, kept)) = held
        .as_ref()
        .filter(|(at, _)| now - at < memory::SAMPLE_TTL_MS)
    {
        return body(kept);
    }
    // One that failed while this ask waited was its reading too.
    let rows = match FAILED.load(Ordering::Acquire) == failures {
        true => read_ps().await,
        false => None,
    };
    let Some(rows) = rows else {
        FAILED.fetch_add(1, Ordering::Release);
        return error(
            503,
            "{\"ok\":false,\"error\":\"Memory reading unavailable\"}",
        );
    };
    let (at, cards, shells) = (now_ms(), cards(), terminals::shells());
    let pid = i64::from(std::process::id());
    let read = memory::ok(memory::sample(&rows, pid, &shells, cards.iter(), at));
    *held = Some((at, read.clone()));
    body(&read)
}

// ---- disk ----

type Disks = HashMap<String, (Instant, (f64, f64))>;
static DISKS: LazyLock<Mutex<Disks>> = LazyLock::new(Default::default);

fn disk_reading(path: &str) -> Option<(f64, f64)> {
    let kept = DISKS.lock().ok()?.get(path).copied();
    if let Some((_, read)) = kept.filter(|(at, _)| at.elapsed() < DISK_CACHE) {
        return Some(read);
    }
    let read = memory::disk(path)?;
    let mut disks = DISKS.lock().ok()?;
    if disks.len() > MOST_DISKS {
        disks.clear();
    }
    disks.insert(path.to_string(), (Instant::now(), read));
    Some(read)
}

/// `GET /api/sessions/:id/disk`.
pub async fn disk(State(node): State<Original>, req: Request) -> Response {
    let card = path_id(&req)
        .filter(|_| mine(&req))
        .and_then(|id| resolve(&id));
    let Some(card) = card.and_then(|id| crate::closing::card(&id)) else {
        return original::proxy(State(node), req).await;
    };
    let host = crate::closing::text(&card, "sshHost").unwrap_or_default();
    if !liteplus_server::ssh::is_this_computer(&host) {
        let why = "{\"ok\":false,\"error\":\"The session runs on another host\",\"reason\":\"remote-host\"}";
        return error(404, why);
    }
    let path = memory::disk_path(&card, &terminals::home());
    let asked = path.clone();
    let read = tokio::task::spawn_blocking(move || disk_reading(&asked)).await;
    match read.ok().flatten() {
        Some((free, total)) => body(&memory::ok(vec![
            ("freeBytes", Json::Num(free)),
            ("totalBytes", Json::Num(total)),
            ("path", Json::Str(units(&path))),
        ])),
        None => {
            let why =
                "{\"ok\":false,\"error\":\"Disk reading unavailable\",\"reason\":\"unreadable\"}";
            error(404, why)
        }
    }
}
