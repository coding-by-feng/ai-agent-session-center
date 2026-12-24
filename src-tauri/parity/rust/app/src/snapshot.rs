//! Switched mode's restart memory (`saveSnapshot`/`loadSnapshot` and `scrollbackStore.ts`): the cards, saved every 10 s
//! and at a clean quit, loaded before the hook queue is read; and each terminal's screen, saved at a clean quit and
//! handed out once by the restore's clear.
//!
//! Its own file names beside Node's (`liteplus-sessions.json`, `liteplus-scrollback/`): the original still runs and
//! saves its own snapshot in the same folder until P5.
use std::fs;
use std::io::Write;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use liteplus_jsjson::{Json, units};
use liteplus_server::session_snapshot;

use crate::native::{STORE, now_ms};

const EVERY: Duration = Duration::from_secs(10);
/// `stopPeriodicSave`: set before the last save, so no periodic one runs beside or after it.
static STOPPED: AtomicBool = AtomicBool::new(false);

fn data_dir() -> Option<PathBuf> {
    if !*crate::terminals::SWITCHED {
        return None;
    }
    std::env::var_os("LITEPLUS_DATA_DIR").map(PathBuf::from)
}

fn snapshot_file() -> Option<PathBuf> {
    Some(data_dir()?.join("liteplus-sessions.json"))
}

fn screens_dir() -> Option<PathBuf> {
    Some(data_dir()?.join("liteplus-scrollback"))
}

/// Written to a new private file beside it, then renamed over it.
fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    let written = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(&tmp)
        .and_then(|mut f| f.write_all(bytes));
    match written.and_then(|()| fs::rename(&tmp, path)) {
        Ok(()) => Ok(()),
        Err(e) => {
            let _ = fs::remove_file(&tmp);
            Err(e)
        }
    }
}

/// `isPidAlive`, as `process.kill` reads a pid: a value equal (`==`) to its `| 0` is signalled, a string included.
fn alive(pid: &Json) -> bool {
    let n = match pid {
        Json::Num(n) => *n,
        Json::Str(t) => liteplus_server::notes::js_number(&String::from_utf16_lossy(t)),
        _ => return false,
    };
    n.is_finite()
        && n.fract() == 0.0
        && n >= f64::from(i32::MIN)
        && n <= f64::from(i32::MAX)
        && liteplus_server::pty::process_alive(n as i64)
}

/// `loadSnapshot`, into the empty store at start. Returns where the hook queue resumes (`None`: from its end).
pub fn restore() -> Option<f64> {
    let file = snapshot_file()?;
    let text = match fs::read_to_string(&file) {
        Ok(t) => t,
        Err(_) => {
            eprintln!("[session] No snapshot file found — starting fresh");
            return None;
        }
    };
    let loaded = match STORE.lock() {
        Ok(mut store) => session_snapshot::load(&mut store, &text, now_ms(), &alive),
        Err(_) => return None,
    };
    if let Some(Json::Num(n)) = loaded.event_seq
        && n >= 0.0
    {
        crate::hub::set_events(n as u64);
    }
    let cards = STORE.lock().map_or(0, |s| s.ids().len());
    match loaded.returned {
        Some(Json::Num(n)) => {
            eprintln!("[session] Snapshot loaded: {cards} sessions restored");
            Some(n)
        }
        Some(_) => Some(0.0),
        None => {
            eprintln!("[session] Snapshot file could not be read — starting fresh");
            None
        }
    }
}

/// `startPeriodicSave`.
pub fn start() {
    if snapshot_file().is_none() {
        return;
    }
    std::thread::spawn(|| {
        loop {
            std::thread::sleep(EVERY);
            if STOPPED.load(Ordering::SeqCst) {
                return;
            }
            save();
        }
    });
}

/// What a quit does first (Node's `gracefulShutdown`): the periodic save and the hook queue stop, then the cards and
/// each one's screen are saved, before any terminal closes.
pub fn save_for_quit() {
    STOPPED.store(true, Ordering::SeqCst);
    crate::queue::stop();
    save_now();
    save_screens();
}

fn save() {
    if !STOPPED.load(Ordering::SeqCst) {
        save_now();
    }
}

/// One writer at a time: the periodic save and the quit's share a temporary file name.
static WRITING: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// `saveSnapshot(getMqOffset())`: the offset and the cards read together.
fn save_now() {
    let Some(file) = snapshot_file() else { return };
    let _one = WRITING.lock();
    let events = crate::hub::events() as f64;
    let text = crate::queue::holding(|offset| {
        STORE
            .lock()
            .ok()
            .map(|store| session_snapshot::save(&store, events, offset, now_ms()))
    });
    let Some(text) = text else { return };
    if let Err(e) = write_private(&file, text.as_bytes()) {
        eprintln!("[session] Snapshot save failed: {e}");
    }
}

/// `SAFE_ID_RE`: a name that stays inside the folder.
fn screen_file(dir: &Path, id: &str) -> Option<PathBuf> {
    let safe = !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    safe.then(|| dir.join(format!("{id}.bin")))
}

/// `saveScrollbackForRestart`: every card's live screen; the files of cards the server no longer has go.
fn save_screens() {
    let Some(dir) = screens_dir() else { return };
    let cards: Vec<(String, Option<String>)> = match STORE.lock() {
        Ok(store) => store
            .ids()
            .iter()
            .filter_map(|id| store.get(id))
            .map(|o| {
                let text = |k: &str| match o.get(&units(k)) {
                    Some(Json::Str(t)) => Some(String::from_utf16_lossy(t)),
                    _ => None,
                };
                (text("sessionId").unwrap_or_default(), text("terminalId"))
            })
            .collect(),
        Err(_) => return,
    };
    if let Err(e) = fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&dir)
    {
        eprintln!("[scrollback] Could not create {}: {e}", dir.display());
        return;
    }
    let mut saved = 0;
    for (id, terminal) in &cards {
        let Some(bytes) = terminal.as_deref().and_then(crate::terminals::snapshot) else {
            continue;
        };
        let Some(file) = screen_file(&dir, id).filter(|_| !bytes.is_empty()) else {
            continue;
        };
        match write_private(&file, &bytes) {
            Ok(()) => saved += 1,
            Err(e) => eprintln!(
                "[scrollback] Could not save the output of {}: {e}",
                &id[..id.len().min(8)]
            ),
        }
    }
    if let Ok(names) = fs::read_dir(&dir) {
        for name in names
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
        {
            let Some(id) = name.strip_suffix(".bin") else {
                continue;
            };
            if !cards.iter().any(|(c, _)| c == id) {
                let _ = fs::remove_file(dir.join(&name));
            }
        }
    }
    eprintln!("[server] Saved the terminal output of {saved} session(s) for the next start");
}

/// `scrollbackStore.take`: a card's saved screen, read once.
pub fn take_screen(id: &str) -> Option<Vec<u8>> {
    let file = screen_file(&screens_dir()?, id)?;
    let bytes = fs::read(&file).ok()?;
    let _ = fs::remove_file(&file);
    (!bytes.is_empty()).then_some(bytes)
}

/// `scrollbackStore.forget`: a closed card's saved screen goes with it.
pub fn forget_screen(id: &str) {
    if let Some(file) = screens_dir().and_then(|d| screen_file(&d, id)) {
        let _ = fs::remove_file(file);
    }
}
