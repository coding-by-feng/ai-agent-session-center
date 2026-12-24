//! The hook queue reader (`server/mqReader.ts`), in Rust: it owns the queue file, applies each
//! line to the session store and forwards it to the original over `POST /api/hooks`, so the
//! original's other features (hook stats, terminals, broadcasts) still see every hook.
//!
//! Runs only when `LITEPLUS_QUEUE_DIR` names the folder, so it never reads, or truncates, the real
//! `/tmp/claude-session-center` queue by default. Polls every 25 ms (Node: fs.watch + 500 ms poll).
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::PathBuf;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use axum::body::Body;
use axum::extract::{Request, State};
use liteplus_jsjson::{Json, Object, Units, units};
use liteplus_server::hook_queue::{Line, TRUNCATE_THRESHOLD, read_line, split};

use crate::native::now_ms;
use crate::original::{self, Original};

#[derive(Default)]
struct Reader {
    file: Option<PathBuf>,
    offset: u64,
    partial: Units,
    processed: f64,
    errored: f64,
    truncations: f64,
    last_processed_at: Option<f64>,
    started_at: Option<f64>,
    running: bool,
}

static READER: LazyLock<Mutex<Reader>> = LazyLock::new(Mutex::default);

/// `getMqStats()`, or `None` when the reader is off (the original answers then).
pub fn stats() -> Option<Json> {
    let r = READER.lock().ok()?;
    let file = r.file.as_ref()?;
    let num = |n: Option<f64>| n.map_or(Json::Null, Json::Num);
    let mut o = Object::default();
    for (k, v) in [
        ("linesProcessed", Json::Num(r.processed)),
        ("linesErrored", Json::Num(r.errored)),
        ("truncations", Json::Num(r.truncations)),
        ("lastProcessedAt", num(r.last_processed_at)),
        ("startedAt", num(r.started_at)),
        ("queueFile", Json::Str(units(&file.to_string_lossy()))),
        ("running", Json::Bool(r.running)),
        ("currentOffset", Json::Num(r.offset as f64)),
        ("hasPartialLine", Json::Bool(!r.partial.is_empty())),
    ] {
        o.set(units(k), v);
    }
    Some(Json::Obj(o))
}

/// Starts the reader when `LITEPLUS_QUEUE_DIR` is set.
/// `f(getMqOffset())` with the reader held, so no hook lands in the store meanwhile (the reader takes the store under
/// this lock, in that order).
pub fn holding<T>(f: impl FnOnce(f64) -> T) -> T {
    match READER.lock() {
        Ok(r) => f(r.offset as f64),
        Err(_) => f(0.0),
    }
}

/// `stopMqReader`: no line is read after this.
pub fn stop() {
    if let Ok(mut r) = READER.lock() {
        r.running = false;
    }
}

/// `startMqReader`: from the saved offset (no further than the file's end), else from the end.
pub fn start(node: Original, resume: Option<f64>) {
    let Some(dir) = std::env::var_os("LITEPLUS_QUEUE_DIR").map(PathBuf::from) else {
        return;
    };
    let file = dir.join("queue.jsonl");
    let _ = fs::create_dir_all(&dir);
    let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));
    let _ = OpenOptions::new()
        .create(true)
        .append(true)
        .mode(0o600)
        .open(&file);
    if let Ok(mut r) = READER.lock() {
        let size = fs::metadata(&file).map_or(0, |m| m.len());
        r.offset = match resume.filter(|o| *o >= 0.0) {
            Some(o) => (o as u64).min(size),
            None => size,
        };
        (r.file, r.started_at, r.running) = (Some(file), Some(now_ms()), true);
    }
    tokio::spawn(async move {
        loop {
            for line in read_new_lines() {
                forward(&node, line).await;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    });
}

/// The original still validates and keeps its own counters; its answer is not needed here.
async fn forward(node: &Original, line: String) {
    let req = Request::post("/api/hooks")
        .header("content-type", "application/json")
        .body(Body::from(line));
    if let Ok(req) = req {
        let _ = original::proxy(State(node.clone()), req).await;
    }
}

/// Codex's home for the memory-agent filter (`CODEX_HOME`, else `~/.codex`) and the folder a
/// relative `cwd` resolves against.
fn codex_home() -> (String, String) {
    let home = std::env::var("CODEX_HOME")
        .unwrap_or_else(|_| format!("{}/.codex", std::env::var("HOME").unwrap_or_default()));
    let cwd = std::env::current_dir()
        .map(|d| d.to_string_lossy().into_owned())
        .unwrap_or_else(|_| "/".into());
    (home, cwd)
}

/// A hook of Codex's own memory agent.
pub fn is_codex_internal(hook: &liteplus_jsjson::Object) -> bool {
    let (home, cwd) = codex_home();
    liteplus_server::hook_queue::is_codex_internal(hook, &home, &cwd)
}

/// `readNewLines()` (and `truncateQueue()` past 1 MB): applies the new complete lines to the
/// store and returns them for forwarding.
fn read_new_lines() -> Vec<String> {
    let Ok(mut r) = READER.lock() else {
        return Vec::new();
    };
    let Some(path) = r.file.clone().filter(|_| r.running) else {
        return Vec::new();
    };
    let Ok(mut file) = File::open(&path) else {
        // ENOENT: recreate it, start over.
        let _ = OpenOptions::new()
            .create(true)
            .append(true)
            .mode(0o600)
            .open(&path);
        (r.offset, r.partial) = (0, Vec::new());
        return Vec::new();
    };
    let size = file.metadata().map_or(0, |m| m.len());
    if size < r.offset {
        (r.offset, r.partial) = (0, Vec::new()); // truncated by someone else
    }
    if size <= r.offset {
        return Vec::new();
    }
    let mut chunk = Vec::new();
    if file.seek(SeekFrom::Start(r.offset)).is_err()
        || file.take(size - r.offset).read_to_end(&mut chunk).is_err()
    {
        return Vec::new();
    }
    let mut forwarded = apply(&mut r, &chunk);
    r.last_processed_at = Some(now_ms());
    if r.offset > TRUNCATE_THRESHOLD && r.partial.is_empty() {
        forwarded.extend(truncate(&mut r, &path));
    }
    forwarded
}

fn apply(r: &mut Reader, chunk: &[u8]) -> Vec<String> {
    let (lines, moved) = split(&mut r.partial, chunk);
    r.offset += moved;
    let (home, cwd) = codex_home();
    let mut forwarded = Vec::new();
    for line in lines {
        match read_line(&line, &home, &cwd) {
            None => {}
            Some(Line::Errored) => r.errored += 1.0,
            Some(Line::Processed(hook)) => {
                if let Some(hook) = hook {
                    crate::hook_counts::apply(&hook, now_ms());
                }
                r.processed += 1.0;
                forwarded.push(String::from_utf16_lossy(liteplus_server::hook_queue::trim(
                    &line,
                )));
            }
        }
    }
    forwarded
}

/// `truncateQueue()`: read what arrived meanwhile, then empty the file down to the partial line.
fn truncate(r: &mut Reader, path: &PathBuf) -> Vec<String> {
    let Ok(mut file) = OpenOptions::new().read(true).write(true).open(path) else {
        return Vec::new();
    };
    let size = file.metadata().map_or(0, |m| m.len());
    let mut forwarded = Vec::new();
    if size > r.offset {
        let mut chunk = Vec::new();
        if file.seek(SeekFrom::Start(r.offset)).is_ok()
            && (&file)
                .take(size - r.offset)
                .read_to_end(&mut chunk)
                .is_ok()
        {
            forwarded = apply(r, &chunk);
        }
    }
    let rest = String::from_utf16_lossy(&r.partial);
    if file.set_len(0).is_ok()
        && file.seek(SeekFrom::Start(0)).is_ok()
        && file.write_all(rest.as_bytes()).is_ok()
    {
        (r.offset, r.partial) = (rest.len() as u64, Vec::new());
        r.truncations += 1.0;
    }
    forwarded
}
