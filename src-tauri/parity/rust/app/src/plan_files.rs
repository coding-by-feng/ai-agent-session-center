//! Where plan limits are read from (`server/planUsageSources.ts`) and when (`planUsageService.ts`): the
//! status line's snapshots in `$AASC_USAGE_DIR` (or `$LITEPLUS_QUEUE_DIR/usage`; none without either),
//! and Codex's own rollouts. Read every 15 s for a CLI with a live card, after the hooks that end or
//! start a turn, 250 ms after a snapshot lands, and when the user asks.
use std::collections::HashMap;
use std::fs;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use axum::body::{Body, to_bytes};
use axum::extract::{Request, State};
use axum::response::Response;
use liteplus_jsjson::{Json, parse, units};
use liteplus_plan_codec::port as codec;
use liteplus_server::plan_usage::{Cli, kick_delay};
use serde_json::Value;

use crate::closing::{error, json_text, mine};
use crate::native::{STORE, json, now_ms};
use crate::original::{self, Original};
use crate::runtime_watch::{day_folders, is_snapshot, read_tail_text, read_whole, set, trusted};

const EVERY: Duration = Duration::from_secs(15);
const WATCH_WINDOW: Duration = Duration::from_millis(250);
/// `PLAN_USAGE_BROADCAST_DELAY_MS`.
const TELL_AFTER: Duration = Duration::from_millis(300);
const LOOK_EVERY: Duration = Duration::from_millis(100);
/// `SOURCE_TIMEOUT_MS`: how long a sync waits for the files.
const WAIT: Duration = Duration::from_secs(10);
const MAX_SNAPSHOT_BYTES: u64 = 64 * 1024;
const SNAPSHOT_MAX_AGE_MS: f64 = 3.0 * 24.0 * 3_600_000.0;
const TOP_ROLLOUTS: usize = 6;
const TAIL_STEPS: [u64; 3] = [256 * 1024, 1024 * 1024, 4 * 1024 * 1024];
const MAX_BODY: usize = 64 * 1024;

type Stamp = (i64, i64, u64);

fn stamp(m: &fs::Metadata) -> Stamp {
    (m.mtime(), m.mtime_nsec(), m.len())
}

fn changed_ms(m: &fs::Metadata) -> f64 {
    m.mtime() as f64 * 1000.0 + m.mtime_nsec() as f64 / 1e6
}

/// What each file said when it was last read, by its time and size.
type Files = HashMap<PathBuf, (Stamp, Option<Value>)>;

/// One CLI's files, held for a whole read, so two never overlap and a hung folder stops only its own CLI;
/// and the one sync that may wait for them.
struct Source {
    files: LazyLock<Mutex<Files>>,
    sync: tokio::sync::Semaphore,
}

impl Source {
    const fn new() -> Source {
        Source {
            files: LazyLock::new(Default::default),
            sync: tokio::sync::Semaphore::const_new(1),
        }
    }

    fn of(cli: Cli) -> &'static Source {
        static CLAUDE: Source = Source::new();
        static CODEX: Source = Source::new();
        match cli {
            Cli::Claude => &CLAUDE,
            Cli::Codex => &CODEX,
        }
    }
}

/// When each CLI's files are read next, beside the 15 s ticks (`kicks`: the first asked decides).
static KICKS: LazyLock<Mutex<HashMap<Cli, Instant>>> = LazyLock::new(Default::default);
/// `isRateLimited`: how many syncs this second.
static ASKED: Mutex<Option<(Instant, u32)>> = Mutex::new(None);

fn usage_dir() -> Option<PathBuf> {
    set("AASC_USAGE_DIR").or_else(|| Some(set("LITEPLUS_QUEUE_DIR")?.join("usage")))
}

fn cached(
    files: &mut Files,
    path: &Path,
    meta: &fs::Metadata,
    read: impl FnOnce() -> Option<Value>,
) -> Option<Value> {
    if let Some((at, usage)) = files.get(path)
        && *at == stamp(meta)
    {
        return usage.clone();
    }
    let usage = read();
    files.insert(path.into(), (stamp(meta), usage.clone()));
    usage
}

/// `createClaudeSnapshotSource().read`.
fn claude(files: &mut Files) -> Vec<Value> {
    let Some(dir) = usage_dir().filter(|d| trusted(d).is_some()) else {
        return Vec::new();
    };
    let ours = liteplus_server::pty::own_uid();
    let mut found = Vec::new();
    for entry in fs::read_dir(&dir).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let path = entry.path();
        let meta = fs::symlink_metadata(&path).ok();
        let Some(meta) = meta.filter(|m| is_snapshot(&name) && m.is_file() && m.uid() == ours)
        else {
            continue;
        };
        if now_ms() - changed_ms(&meta) > SNAPSHOT_MAX_AGE_MS {
            let _ = fs::remove_file(&path);
            continue;
        }
        if meta.len() > MAX_SNAPSHOT_BYTES {
            continue;
        }
        let read = || {
            let text = read_whole(&path, MAX_SNAPSHOT_BYTES).unwrap_or_default();
            codec::parse_claude_snapshot(text).ok().flatten()
        };
        if let Some(Value::Object(mut usage)) = cached(files, &path, &meta, read) {
            let session = name.trim_end_matches(".json");
            usage.insert("source".into(), Value::String(session.into()));
            found.push(Value::Object(usage));
        }
    }
    found
}

fn rollout(path: &Path, meta: &fs::Metadata) -> Option<Value> {
    for bytes in TAIL_STEPS {
        let text = read_tail_text(path, meta.len(), bytes)?;
        let as_of = Some((changed_ms(meta) + 0.5).floor());
        if let Ok(Some(usage)) = codec::latest_codex_usage(text, as_of) {
            return Some(usage);
        }
        if bytes >= meta.len() {
            break;
        }
    }
    None
}

/// `createCodexRolloutSource().read`: the most recently written rollouts, in any of the newest 366 days.
fn codex(files: &mut Files) -> Vec<Value> {
    let mut written = Vec::new();
    for dir in day_folders() {
        for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            let meta = fs::metadata(entry.path()).ok();
            let named = name.starts_with("rollout-") && name.ends_with(".jsonl");
            if let Some(meta) = meta.filter(|m| named && m.is_file()) {
                written.push((entry.path(), meta));
            }
        }
    }
    written.sort_by(|a, b| changed_ms(&b.1).total_cmp(&changed_ms(&a.1)));
    written.truncate(TOP_ROLLOUTS);
    files.retain(|path, _| written.iter().any(|(p, _)| p == path));
    let read =
        |(path, meta): &(PathBuf, fs::Metadata)| cached(files, path, meta, || rollout(path, meta));
    written.iter().filter_map(read).collect()
}

/// `refresh`: reads a CLI's files and puts what they say on its cards; nothing while a read is under way.
fn refresh(cli: Cli) {
    std::thread::spawn(move || {
        if let Ok(files) = Source::of(cli).files.try_lock() {
            read(cli, files);
        }
    });
}

fn read(cli: Cli, mut files: MutexGuard<'_, Files>) {
    let said = match cli {
        Cli::Claude => claude(&mut files),
        Cli::Codex => codex(&mut files),
    };
    let gone = |p: &PathBuf| fs::symlink_metadata(p).is_err();
    files.retain(|p, _| !gone(p));
    let changed = STORE
        .lock()
        .map(|mut s| s.read_plan(cli, said, false, now_ms()))
        .unwrap_or_default();
    drop(files);
    if *crate::terminals::SWITCHED && !changed.is_empty() {
        std::thread::spawn(move || {
            std::thread::sleep(TELL_AFTER);
            for id in changed {
                crate::broadcast::now(&id);
            }
        });
    }
}

/// `kick`, after a hook.
pub fn hooked(cli: Option<Cli>, event: &str) {
    if let (Some(cli), Some(delay)) = (cli, kick_delay(event))
        && let Ok(mut kicks) = KICKS.lock()
    {
        let at = Instant::now() + Duration::from_millis(delay);
        kicks.entry(cli).or_insert(at);
    }
}

fn live() -> Vec<Cli> {
    STORE.lock().map(|s| s.live_clis()).unwrap_or_default()
}

pub fn start() {
    std::thread::spawn(|| {
        let dir = usage_dir();
        let (mut next, mut seen, mut written) = (Instant::now(), None, None);
        loop {
            let now = Instant::now();
            if now >= next {
                next = now + EVERY;
                live().into_iter().for_each(refresh);
            }
            let due: Vec<Cli> = KICKS.lock().map_or_else(
                |_| Vec::new(),
                |mut kicks| {
                    let ripe = kicks.iter().filter(|(_, at)| **at <= now);
                    let ripe: Vec<Cli> = ripe.map(|(cli, _)| *cli).collect();
                    kicks.retain(|cli, _| !ripe.contains(cli));
                    ripe
                },
            );
            due.into_iter().for_each(refresh);
            // The status line renames each snapshot into place, which the folder's own time shows.
            let at = dir.as_deref().and_then(trusted).map(|m| stamp(&m));
            if at != seen && seen.replace(at.unwrap_or_default()).is_some() && at.is_some() {
                written.get_or_insert(now + WATCH_WINDOW);
            }
            seen = at;
            if written.is_some_and(|due| due <= now) {
                written = None;
                if live().contains(&Cli::Claude) {
                    refresh(Cli::Claude);
                }
            }
            std::thread::sleep(LOOK_EVERY);
        }
    });
}

/// `POST /api/plan-usage/sync`; a body the schema refuses gets the original's own answer.
pub async fn sync(State(node): State<Original>, req: Request) -> Response {
    if !mine(&req) {
        return original::proxy(State(node), req).await;
    }
    let (parts, body) = req.into_parts();
    let Ok(bytes) = to_bytes(body, MAX_BODY).await else {
        return error(413, "{\"success\":false,\"error\":\"payload too large\"}");
    };
    let body = json_text(&parts.headers, &bytes).and_then(|t| parse(&units(t)));
    let cli = match &body {
        Some(Json::Obj(o)) => crate::closing::text(o, "cli").and_then(|c| Cli::named(&c)),
        _ => None,
    };
    let Some(cli) = cli else {
        let req = Request::from_parts(parts, Body::from(bytes));
        return original::proxy(State(node), req).await;
    };
    let over = ASKED.lock().is_ok_and(|mut asked| {
        let now = Instant::now();
        let bucket = asked.filter(|(at, _)| now.duration_since(*at) <= Duration::from_secs(1));
        let (at, n) = bucket.unwrap_or((now, 0));
        *asked = Some((at, n + 1));
        n + 1 > 2
    });
    if over {
        return error(429, "{\"success\":false,\"error\":\"Rate limit exceeded\"}");
    }
    let known = || STORE.lock().ok()?.plans.latest(cli).cloned();
    let before = known();
    let source = Source::of(cli);
    let _ = tokio::time::timeout(WAIT, async move {
        let turn = source.sync.acquire().await;
        tokio::task::spawn_blocking(move || {
            let _turn = turn;
            if let Ok(files) = source.files.lock() {
                read(cli, files);
            }
        })
        .await
    })
    .await;
    let moved = STORE.lock().map(|s| s.plan_moved(cli, before.as_ref()));
    let Ok(moved) = moved else {
        return error(
            500,
            "{\"success\":false,\"error\":\"Could not sync plan usage\"}",
        );
    };
    let as_of = moved
        .as_of
        .map_or("null".to_string(), |at| format!("{at:.0}"));
    json(format!(
        "{{\"success\":true,\"data\":{{\"cli\":\"{}\",\"checkedAt\":{:.0},\"asOf\":{as_of},\"changed\":{}}}}}",
        cli.name(),
        now_ms(),
        moved.changed
    ))
}
