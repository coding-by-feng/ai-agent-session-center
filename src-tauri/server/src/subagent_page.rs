//! `server/subagentTranscript.ts`: one page of a subagent's own transcript, and where that file is.
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Result;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use liteplus_jsjson::{Json, Object, Units};

use crate::command_index::names;
use crate::jsonl;
use crate::project_files::{basename, dirname, resolve};
use crate::relaunch::{project_dirs, safe_id};
use crate::text16::{ellipsis, object, put, says, str};
use crate::transcript::{line_entries, line_time};

pub const PAGE_ENTRIES: usize = 200;
pub const SCAN_BYTES: u64 = 4 * 1024 * 1024;
const TASK_SCAN_BYTES: u64 = 1024 * 1024;
const TASK_CHUNK_BYTES: u64 = 64 * 1024;
const TASK_MAX_CHARS: usize = 64 * 1024;
const PATH_CACHE_MAX: usize = 256;
const MISS_TTL: Duration = Duration::from_millis(10_000);

/// `SUBAGENT_ID_RE`.
pub fn is_id(id: &str) -> bool {
    safe_id(id) && id.len() <= 128
}

// ---- Finding the file --------------------------------------------------------------

/// Whose run it is.
pub struct Owner<'a> {
    pub id: &'a str,
    pub project: &'a str,
    pub transcript: &'a str,
}

/// The file's real path, when it is a regular file inside the projects folder.
fn contained(path: &Path, root: &Path) -> Option<PathBuf> {
    let real = fs::canonicalize(path).ok()?;
    let inside = real.starts_with(root) && real != root;
    (inside && real.is_file()).then_some(real)
}

fn file_in(folder: &Path, agent: &str) -> PathBuf {
    folder
        .join("subagents")
        .join(format!("agent-{agent}.jsonl"))
}

/// `directCandidates`: where it is when the run belongs to the session's current conversation.
fn direct(owner: &Owner, agent: &str, home: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if owner.transcript.ends_with(".jsonl") {
        let recorded = resolve("/", owner.transcript);
        let name = basename(&recorded);
        let stem = name.strip_suffix(".jsonl").filter(|s| !s.is_empty());
        let folder = Path::new(dirname(&recorded)).join(stem.unwrap_or(name));
        out.push(file_in(&folder, agent));
    }
    if !owner.project.is_empty() && is_id(owner.id) && !owner.id.starts_with("term-") {
        let dirs = project_dirs(owner.project, home);
        out.extend(dirs.iter().map(|d| file_in(&d.join(owner.id), agent)));
    }
    out
}

/// `projectWideCandidates`: every conversation folder of the project.
fn project_wide(owner: &Owner, agent: &str, home: &Path, root: &Path) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if !owner.transcript.is_empty() {
        dirs.push(Path::new(dirname(owner.transcript)).into());
    }
    if !owner.project.is_empty() {
        dirs.extend(project_dirs(owner.project, home));
    }
    let mut out = Vec::new();
    for (at, dir) in dirs.iter().enumerate() {
        let real = fs::canonicalize(dir).ok();
        let inside = real.is_some_and(|real| real.starts_with(root) && real != root);
        if !inside || dirs[..at].contains(dir) {
            continue;
        }
        let folders = names(&dir.to_string_lossy())
            .into_iter()
            .filter(|n| is_id(n));
        out.extend(folders.map(|n| file_in(&dir.join(n), agent)));
    }
    out
}

/// Where a run's file was, or when it was last not found.
type Place = std::result::Result<PathBuf, Instant>;

/// The runs' places, the one longest not asked for dropped.
#[derive(Default)]
pub struct Found {
    places: HashMap<String, (Place, u64)>,
    asked: u64,
}

impl Found {
    fn remember(&mut self, key: String, place: Place) {
        self.asked += 1;
        self.places.insert(key, (place, self.asked));
        if self.places.len() > PATH_CACHE_MAX {
            let oldest = self.places.iter().min_by_key(|(_, (_, at))| *at);
            if let Some(key) = oldest.map(|(k, _)| k.clone()) {
                self.places.remove(&key);
            }
        }
    }
}

/// `findSubagentTranscript`; the folders are walked with the places unlocked.
pub fn find(found: &Mutex<Found>, owner: &Owner, agent: &str, home: &Path) -> Option<PathBuf> {
    let root = fs::canonicalize(home.join(".claude/projects")).ok()?;
    let key = format!("{}\0{}\0{agent}", root.display(), owner.id);
    let locked = || found.lock().unwrap_or_else(PoisonError::into_inner);
    let known = locked().places.get(&key).map(|(place, _)| place.clone());
    if let Some(Ok(path)) = &known {
        if contained(path, &root).is_some() {
            return Some(path.clone());
        }
    }
    let direct = direct(owner, agent, home);
    if let Some(path) = direct.into_iter().find_map(|p| contained(&p, &root)) {
        locked().remember(key, Ok(path.clone()));
        return Some(path);
    }
    if matches!(known, Some(Err(at)) if at.elapsed() < MISS_TTL) {
        return None;
    }
    let wide = project_wide(owner, agent, home, &root);
    let path = wide.iter().find_map(|p| contained(p, &root));
    locked().remember(key, path.clone().ok_or_else(Instant::now));
    path
}

// ---- Reading a page ----------------------------------------------------------------

#[derive(Clone)]
pub struct Options {
    pub before: Option<u64>,
    pub from: Option<u64>,
    pub limit: usize,
    pub scan: u64,
}

impl Default for Options {
    fn default() -> Self {
        Options {
            before: None,
            from: None,
            limit: PAGE_ENTRIES,
            scan: SCAN_BYTES,
        }
    }
}

pub struct Page {
    pub task: Option<Units>,
    pub entries: Vec<Object>,
    start: u64,
    earlier: bool,
    reset: bool,
}

impl Page {
    pub fn json(self) -> Json {
        let mut o = object([
            ("task", self.task.map_or(Json::Null, Json::Str)),
            ("entries", crate::transcript::as_json(self.entries)),
            ("start", Json::Num(self.start as f64)),
            ("hasEarlier", Json::Bool(self.earlier)),
        ]);
        if self.reset {
            put(&mut o, "reset", Json::Bool(true));
        }
        Json::Obj(o)
    }
}

/// `taskText`.
fn task_text(line: &[u8]) -> Option<Units> {
    let entries = line_entries(&jsonl::record(&jsonl::decode(line)), 0.0);
    if entries.is_empty() || !entries.iter().all(|e| says(e, "role", "user")) {
        return None;
    }
    let texts: Vec<&[u16]> = entries.iter().map(|e| str(e, "text")).collect();
    Some(ellipsis(&texts.join(&0x0A), TASK_MAX_CHARS))
}

/// `readTask`: the task, and the byte the messages start at.
fn read_task(file: &File, size: u64) -> Result<(Option<Units>, u64)> {
    let mut line = Vec::new();
    let mut read = 0;
    let found = |line: &[u8], end: u64| match task_text(line) {
        Some(task) => (Some(task), end),
        None => (None, 0),
    };
    while read < size.min(TASK_SCAN_BYTES) {
        let chunk = jsonl::range(file, read, size.min(read + TASK_CHUNK_BYTES))?;
        if chunk.is_empty() {
            break;
        }
        if let Some(end) = jsonl::newline(&chunk, 0) {
            line.extend_from_slice(&chunk[..end]);
            return Ok(found(&line, read + end as u64 + 1));
        }
        read += chunk.len() as u64;
        line.extend_from_slice(&chunk);
    }
    Ok(match read == size && size > 0 {
        true => found(&line, size),
        false => (None, 0),
    })
}

/// `entriesOf`.
fn entries_of(records: &[Json]) -> Vec<Object> {
    let mut last = 0.0;
    let of = |record: &Json| {
        last = line_time(record).unwrap_or(last);
        line_entries(record, last)
    };
    records.iter().flat_map(of).collect()
}

/// `readSubagentTranscriptPage`.
pub fn read(path: &Path, opts: &Options) -> Result<Page> {
    let file = jsonl::open(path)?;
    let size = file.metadata()?.len();
    let (task, floor) = read_task(&file, size)?;
    let clamp = |n: u64| n.max(floor).min(size);
    let lines = |from, to, starts| -> Result<Vec<jsonl::Line>> {
        let mut lines = jsonl::lines(&jsonl::range(&file, from, to)?, from, starts);
        lines.retain(|l| !l.text.is_empty());
        Ok(lines)
    };
    let mut reset = false;
    if let Some(from) = opts.from.map(clamp) {
        if size - from <= opts.scan {
            let lines = lines(from, size, true)?;
            let records: Vec<Json> = lines.iter().map(|l| jsonl::record(&l.text)).collect();
            return Ok(Page {
                task,
                entries: entries_of(&records),
                start: from,
                earlier: from > floor,
                reset,
            });
        }
        reset = true;
    }
    let end = clamp(opts.before.unwrap_or(size));
    let base = floor.max(end.saturating_sub(opts.scan));
    let mut lines = lines(base, end, base == floor)?;
    let (mut records, mut count, mut start) = (Vec::new(), 0, base);
    while count < opts.limit {
        let Some(line) = lines.pop() else { break };
        let record = jsonl::record(&line.text);
        count += line_entries(&record, 0.0).len();
        start = line.offset;
        records.push(record);
    }
    records.reverse();
    Ok(Page {
        task,
        entries: entries_of(&records),
        start,
        earlier: start > floor,
        reset,
    })
}
