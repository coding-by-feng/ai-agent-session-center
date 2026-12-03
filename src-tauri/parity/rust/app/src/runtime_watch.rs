//! What a session's files say while it runs (`server/sessionRuntimeWatch.ts`, the rollout lookup and the
//! transcript checks of `sessionStore.ts`): each live card's transcript (Codex: its rollout), the status
//! line's snapshots in `$AASC_RUNTIME_DIR` (or `$LITEPLUS_QUEUE_DIR/runtime`; none without either), and
//! the reads a Stop asks for. Node watches each file; here one thread looks every 50 ms.
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use axum::extract::{Request, State};
use axum::response::Response;
use liteplus_jsjson::{Units, parse, units};
use liteplus_server::session_runtime;
use liteplus_server::turns::{Check, Outcome, Said};

use crate::closing::{path_id, resolve};
use crate::native::{DB, STORE, json, now_ms};
use crate::original::{self, Original};

const LOOK_EVERY: Duration = Duration::from_millis(50);
const TAIL_BYTES: u64 = 64 * 1024;
const CHECK_TAIL_BYTES: u64 = 256 * 1024;
/// `RUNTIME_READ_DEBOUNCE_MS`.
const QUIET: Duration = Duration::from_millis(200);
const MAX_SNAPSHOT_BYTES: u64 = 16 * 1024;
const SNAPSHOT_MAX_AGE_MS: f64 = 3.0 * 24.0 * 3_600_000.0;
const ROLLOUT_RETRY_MIN: Duration = Duration::from_secs(5);
const ROLLOUT_RETRY_MAX: Duration = Duration::from_secs(600);
const ROLLOUT_PROMPT_RETRY: Duration = Duration::from_secs(2);
const MAX_DAY_DIRS: usize = 366;

/// A regular file, judged by the open file itself: a path swapped for a fifo or a link meanwhile holds up
/// nothing and is not followed (`link`: the path may be a link).
pub fn open(path: &Path, link: bool) -> Option<(fs::File, fs::Metadata)> {
    let no_link = if link { 0 } else { libc::O_NOFOLLOW };
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NONBLOCK | no_link)
        .open(path)
        .ok()?;
    let meta = file.metadata().ok().filter(fs::Metadata::is_file)?;
    Some((file, meta))
}

/// A small file that is a real one, whole.
pub fn read_whole(path: &Path, max: u64) -> Option<String> {
    let (file, _) = open(path, false)?;
    let mut bytes = Vec::new();
    file.take(max).read_to_end(&mut bytes).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// The last `bytes` of a file of `size` as text, without the line the cut may have split.
pub fn read_tail_text(path: &Path, size: u64, bytes: u64) -> Option<String> {
    let length = size.min(bytes);
    let (mut file, _) = open(path, true)?;
    file.seek(SeekFrom::Start(size - length)).ok()?;
    let mut read = Vec::new();
    file.take(length).read_to_end(&mut read).ok()?;
    let text = String::from_utf8_lossy(&read).into_owned();
    Some(match text.split_once('\n') {
        _ if size <= length => text,
        Some((_, rest)) => rest.to_string(),
        None => String::new(),
    })
}

/// `readTranscriptTail`: the last `max` bytes as lines, the cut first line dropped.
fn read_tail(path: &str, max: u64) -> Option<Vec<Units>> {
    if !path.ends_with(".jsonl") {
        return None;
    }
    let (mut file, meta) = open(Path::new(path), true)?;
    let length = meta.len().min(max);
    file.seek(SeekFrom::Start(meta.len() - length)).ok()?;
    let mut bytes = Vec::new();
    file.take(length).read_to_end(&mut bytes).ok()?;
    let text = String::from_utf8_lossy(&bytes);
    let cut = usize::from(meta.len() > length);
    Some(text.split('\n').skip(cut).map(units).collect())
}

/// Saves a card (`dbUpsertSession`).
fn save(id: &Units) {
    if let (Some(db), Ok(store)) = (DB.as_ref(), STORE.lock())
        && let (Some(card), Ok(mut db)) = (store.get(id), db.lock())
    {
        let _ = db.upsert_session(card);
    }
}

fn announce(id: &Units) {
    if *crate::terminals::SWITCHED {
        crate::broadcast::now(id);
    }
}

/// The reads a hook asked for, each at its time.
pub fn run_check(check: Check) {
    tokio::spawn(async move {
        let delays = check.delays();
        let check = std::sync::Arc::new(check);
        let mut waited = 0;
        for (n, at) in delays.iter().enumerate() {
            tokio::time::sleep(Duration::from_millis(at - waited)).await;
            waited = *at;
            let asked = check.clone();
            let read = tokio::task::spawn_blocking(move || {
                read_tail(&asked.path, CHECK_TAIL_BYTES).map(|lines| asked.answer(&lines))
            });
            let said = read.await.ok().flatten();
            let said = STORE
                .lock()
                .map(|mut s| s.read_for(&check, n, said, now_ms()));
            match said {
                Ok(Outcome::Again) => continue,
                Ok(Outcome::Done(Some(id))) => announce(&id),
                _ => {}
            }
            return;
        }
    });
}

/// `POST /api/sessions/:id/queue/resume`.
pub async fn resume_queue(State(node): State<Original>, req: Request) -> Response {
    let id = path_id(&req).and_then(|asked| resolve(&asked));
    let resume = |id: &str| {
        let held = STORE.lock();
        held.is_ok_and(|mut s| s.resume_after_cancel(&units(id)))
    };
    if let Some(id) = id.as_deref().filter(|_| crate::closing::served(&req)) {
        let resumed = resume(id);
        if resumed {
            announce(&units(id));
        }
        return json(format!("{{\"ok\":true,\"resumed\":{resumed}}}"));
    }
    let res = original::proxy(State(node), req).await;
    if let Some(id) = id.filter(|_| res.status().is_success()) {
        resume(&id);
    }
    res
}

// ---- Codex rollouts ----------------------------------------------------------

struct Lookup {
    path: Option<String>,
    at: Instant,
    misses: u32,
}

#[derive(Default)]
struct Rollouts {
    found: HashMap<Units, Lookup>,
    /// After a prompt: look once more at this time.
    again: Vec<(Units, Instant)>,
    /// Being looked for now (`codexRolloutLookups`).
    looking: HashSet<Units>,
}

static ROLLOUTS: LazyLock<Mutex<Rollouts>> = LazyLock::new(Default::default);

/// `lookAgainForCodexRollout`: Codex writes the file at the first prompt.
pub fn prompted(id: &Units) {
    if let Ok(mut r) = ROLLOUTS.lock()
        && r.found.get(id).is_none_or(|l| l.path.is_none())
    {
        r.found.remove(id);
        r.again
            .push((id.clone(), Instant::now() + ROLLOUT_PROMPT_RETRY));
    }
}

fn names(dir: &Path, width: usize) -> Vec<String> {
    let entries = fs::read_dir(dir).into_iter().flatten().flatten();
    let mut found: Vec<String> = entries
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| n.len() == width && n.bytes().all(|b| b.is_ascii_digit()))
        .collect();
    found.sort_by(|a, b| b.cmp(a));
    found
}

/// `$CODEX_HOME/sessions/YYYY/MM/DD`, newest first, at most 366 of them.
pub fn day_folders() -> Vec<PathBuf> {
    let home = set("CODEX_HOME").unwrap_or_else(|| {
        let home = std::env::var_os("HOME").unwrap_or_default();
        Path::new(&home).join(".codex")
    });
    let mut days = Vec::new();
    let base = home.join("sessions");
    for year in names(&base, 4) {
        for month in names(&base.join(&year), 2) {
            for day in names(&base.join(&year).join(&month), 2) {
                days.push(base.join(&year).join(&month).join(&day));
                if days.len() >= MAX_DAY_DIRS {
                    return days;
                }
            }
        }
    }
    days
}

fn is_uuid(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

/// `findCodexRollout`.
pub fn find_rollout(id: &str) -> Option<String> {
    find_rollouts(&[id.to_string()]).remove(id)
}

/// `findCodexRollout` for several sessions in one walk: day folders newest first, at most 366 of them; never a
/// symlink.
fn find_rollouts(ids: &[String]) -> HashMap<String, String> {
    let mut open: Vec<(String, String)> = ids
        .iter()
        .filter(|id| is_uuid(id))
        .map(|id| (id.clone(), format!("-{}.jsonl", id.to_lowercase())))
        .collect();
    let mut found = HashMap::new();
    for dir in day_folders() {
        if open.is_empty() {
            break;
        }
        let listed = fs::read_dir(&dir).into_iter().flatten().flatten();
        let mut names: Vec<String> = listed
            .filter_map(|e| e.file_name().into_string().ok())
            .filter(|n| n.starts_with("rollout-"))
            .collect();
        names.sort();
        // The first name that fits decides for its day.
        open.retain(|(id, end)| {
            let name = names.iter().find(|n| n.to_lowercase().ends_with(end));
            let path = name
                .map(|n| dir.join(n))
                .filter(|p| fs::symlink_metadata(p).is_ok_and(|m| m.is_file()));
            let path = path.as_deref().and_then(Path::to_str);
            found.extend(path.map(|p| (id.clone(), p.to_string())));
            path.is_none()
        });
    }
    found
}

fn look_up(due: Vec<(Units, u32)>) {
    let ids: Vec<String> = due
        .iter()
        .map(|(id, _)| String::from_utf16_lossy(id))
        .collect();
    let mut found = find_rollouts(&ids);
    let Ok(mut r) = ROLLOUTS.lock() else { return };
    for ((id, misses), name) in due.into_iter().zip(ids) {
        let path = found.remove(&name);
        let misses = if path.is_some() { 0 } else { misses + 1 };
        r.looking.remove(&id);
        let at = Instant::now();
        r.found.insert(id, Lookup { path, at, misses });
    }
}

/// The rollouts of these live Codex sessions, each looked for when it is due.
fn rollouts(ids: &[Units]) -> Vec<String> {
    let now = Instant::now();
    let due: Vec<(Units, u32)> = {
        let Ok(mut r) = ROLLOUTS.lock() else {
            return Vec::new();
        };
        let (ripe, later) = r.again.drain(..).partition(|(_, at)| *at <= now);
        r.again = later;
        let ripe: Vec<(Units, Instant)> = ripe;
        for (id, _) in ripe {
            if r.found.get(&id).is_some_and(|l| l.path.is_none()) {
                r.found.remove(&id);
            }
        }
        r.found.retain(|id, _| ids.contains(id));
        let wait = |misses: u32| {
            let factor = 1u32 << misses.saturating_sub(1).min(16);
            (ROLLOUT_RETRY_MIN * factor).min(ROLLOUT_RETRY_MAX)
        };
        let asked = |id: &&Units| {
            !r.looking.contains(*id)
                && match r.found.get(*id) {
                    Some(l) => l.path.is_none() && now.duration_since(l.at) >= wait(l.misses),
                    None => true,
                }
        };
        let misses = |id: &Units| r.found.get(id).map_or(0, |l| l.misses);
        let due: Vec<(Units, u32)> = ids
            .iter()
            .filter(asked)
            .map(|id| (id.clone(), misses(id)))
            .collect();
        r.looking.extend(due.iter().map(|(id, _)| id.clone()));
        due
    };
    // Many folders: never on the thread that looks at the files.
    if !due.is_empty() {
        std::thread::spawn(move || look_up(due));
    }
    let found = ROLLOUTS.lock();
    found.map_or_else(
        |_| Vec::new(),
        |r| {
            ids.iter()
                .filter_map(|id| r.found.get(id)?.path.clone())
                .collect()
        },
    )
}

// ---- The files -----------------------------------------------------------------

type Stamp = (u64, i64, i64, u64);

fn stamp(m: &fs::Metadata) -> Stamp {
    (m.ino(), m.mtime(), m.mtime_nsec(), m.len())
}

/// A file as last seen, and when its last change will have been quiet long enough to read it.
struct Seen {
    stamp: Stamp,
    due: Option<Instant>,
}

/// Notes a file as it is now; true when it is time to read it, said once.
#[must_use]
fn ripe(seen: &mut HashMap<PathBuf, Seen>, path: &Path, now: Stamp) -> bool {
    let at = Instant::now();
    match seen.get_mut(path) {
        Some(s) if s.stamp == now => {
            let ready = s.due.is_some_and(|d| d <= at);
            if ready {
                s.due = None;
            }
            ready
        }
        known => {
            let due = Some(at + QUIET);
            match known {
                Some(s) => *s = Seen { stamp: now, due },
                None => {
                    seen.insert(path.into(), Seen { stamp: now, due });
                }
            }
            false
        }
    }
}

fn look_at_transcripts(seen: &mut HashMap<PathBuf, Seen>) {
    let sources = STORE.lock().map(|s| s.runtime_sources());
    let (mut paths, mut codex) = (HashSet::new(), Vec::new());
    for source in sources.unwrap_or_default() {
        match source {
            Ok(path) => {
                paths.insert(path);
            }
            Err(id) => codex.push(id),
        }
    }
    paths.extend(rollouts(&codex));
    seen.retain(|p, _| p.to_str().is_some_and(|p| paths.contains(p)));
    for path in paths.iter().filter(|p| p.ends_with(".jsonl")) {
        let Some(meta) = fs::metadata(path).ok().filter(fs::Metadata::is_file) else {
            seen.remove(Path::new(path));
            continue;
        };
        if !ripe(seen, Path::new(path), stamp(&meta)) {
            continue;
        }
        let Some(lines) = read_tail(path, TAIL_BYTES) else {
            continue;
        };
        let said = Said::read(&lines);
        let rollout = |id: &[u16]| ROLLOUTS.lock().ok()?.found.get(id)?.path.clone();
        let told = STORE
            .lock()
            .map(|mut s| s.read_transcript(path, rollout, &said, now_ms()));
        for (id, saved) in told.unwrap_or_default() {
            if saved {
                save(&id);
            }
            announce(&id);
            // The user's Esc ended the turn: a prompt waiting on this terminal hears its Stop (`emitTerminalHook`).
            if saved {
                crate::prompt_send::emit("Stop", &id);
            }
        }
    }
}

/// `checkUsageDirectory`: a real directory, ours, that nobody else can write. Stricter than Node: nor can
/// anyone else swap it for another, so a path in it stays what was checked.
pub fn trusted(dir: &Path) -> Option<fs::Metadata> {
    let uid = liteplus_server::pty::own_uid();
    let closed = |m: &fs::Metadata| m.is_dir() && m.uid() == uid && m.mode() & 0o022 == 0;
    let parent = dir.parent().and_then(|p| fs::symlink_metadata(p).ok());
    parent.filter(closed)?;
    fs::symlink_metadata(dir).ok().filter(closed)
}

pub fn is_snapshot(name: &str) -> bool {
    let Some(id) = name.strip_suffix(".json") else {
        return false;
    };
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn read_snapshot(dir: &Path, path: &Path) {
    if trusted(dir).is_none() {
        return;
    }
    let meta = fs::symlink_metadata(path);
    let Some(meta) = meta
        .ok()
        .filter(|m| m.is_file() && m.len() <= MAX_SNAPSHOT_BYTES)
        .filter(|m| m.uid() == liteplus_server::pty::own_uid())
    else {
        return;
    };
    let changed = meta.mtime() as f64 * 1000.0 + meta.mtime_nsec() as f64 / 1e6;
    if now_ms() - changed > SNAPSHOT_MAX_AGE_MS {
        let _ = fs::remove_file(path);
        return;
    }
    let text = read_whole(path, MAX_SNAPSHOT_BYTES).unwrap_or_default();
    let reading = parse(&units(&text));
    let reading = reading.as_ref().and_then(session_runtime::from_status_line);
    let id = path.file_stem().and_then(|n| n.to_str()).and_then(resolve);
    if let (Some(reading), Some(id)) = (reading, id) {
        let id = units(&id);
        let shown = STORE.lock();
        if shown.is_ok_and(|mut s| s.apply_status_line(&id, &reading)) {
            announce(&id);
        }
    }
}

/// The snapshots folder: listed again only when it changed (the tap renames each file into place).
fn look_at_snapshots(dir: &Path, seen: &mut HashMap<PathBuf, Seen>, last: &mut Option<Stamp>) {
    // A watch begins on a folder that may be read, and each read checks it again.
    let meta = match last {
        Some(_) => fs::symlink_metadata(dir).ok().filter(fs::Metadata::is_dir),
        None => trusted(dir),
    };
    let Some(meta) = meta else {
        *last = None;
        return;
    };
    let now = stamp(&meta);
    if *last != Some(now) {
        *last = Some(now);
        let listed = fs::read_dir(dir).into_iter().flatten().flatten();
        let listed = listed.filter(|e| is_snapshot(&e.file_name().to_string_lossy()));
        let here: HashSet<PathBuf> = listed.map(|e| e.path()).collect();
        seen.retain(|p, _| here.contains(p));
        for path in here {
            if let Ok(meta) = fs::symlink_metadata(&path)
                && ripe(seen, &path, stamp(&meta))
            {
                read_snapshot(dir, &path);
            }
        }
    }
    let waiting = seen.iter().filter(|(_, s)| s.due.is_some());
    for path in waiting.map(|(p, _)| p.clone()).collect::<Vec<_>>() {
        match fs::symlink_metadata(&path) {
            Ok(meta) if ripe(seen, &path, stamp(&meta)) => read_snapshot(dir, &path),
            _ => {}
        }
    }
}

/// A folder named by the environment.
pub fn set(key: &str) -> Option<PathBuf> {
    let value = std::env::var_os(key).filter(|v| !v.is_empty());
    value.map(PathBuf::from)
}

pub fn runtime_dir() -> Option<PathBuf> {
    set("AASC_RUNTIME_DIR").or_else(|| Some(set("LITEPLUS_QUEUE_DIR")?.join("runtime")))
}

/// `startSessionRuntime`.
pub fn start() {
    std::thread::spawn(|| {
        let dir = runtime_dir();
        let (mut files, mut snapshots, mut last) = (HashMap::new(), HashMap::new(), None);
        loop {
            look_at_transcripts(&mut files);
            if let Some(dir) = &dir {
                look_at_snapshots(dir, &mut snapshots, &mut last);
            }
            std::thread::sleep(LOOK_EVERY);
        }
    });
}
