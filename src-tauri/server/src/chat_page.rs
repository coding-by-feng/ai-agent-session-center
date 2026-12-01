//! `server/chat/{transcriptPager,secretMarks}.ts`: pages of a transcript's chat entries, read from a byte cursor
//! and never whole, the calls that touched a secret file marked.
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io;
use std::os::unix::fs::MetadataExt;
use std::path::Path;

use liteplus_jsjson::{units, Json, Object, Units};

use crate::chat::{fold_command_output, time_of, Cli, TEXT_CAP};
use crate::jsonl::{self, Line};
use crate::secrets::{Place, Touch};
use crate::text16::{is_blank, put, says, str, Bytes};

pub const PAGE_ENTRIES: usize = 200;
pub const SCAN_BYTES: u64 = 4 * 1024 * 1024;
const CHUNK: u64 = 64 * 1024;

#[derive(Clone)]
pub struct Options {
    pub before: Option<String>,
    pub after: Option<String>,
    pub limit: usize,
    pub scan: u64,
    pub assistant_cap: usize,
    /// Marks the calls that touched a secret file of this user's.
    pub place: Option<Place>,
}

impl Default for Options {
    fn default() -> Self {
        Options {
            before: None,
            after: None,
            limit: PAGE_ENTRIES,
            scan: SCAN_BYTES,
            assistant_cap: TEXT_CAP,
            place: None,
        }
    }
}

#[derive(Debug)]
pub enum Failed {
    /// A cursor this pager never handed out.
    Cursor,
    Io(io::Error),
}

impl From<io::Error> for Failed {
    fn from(e: io::Error) -> Self {
        Failed::Io(e)
    }
}

type Records = Vec<(u64, Json)>;

fn base36(mut n: u64) -> String {
    let mut digits = Vec::new();
    loop {
        digits.push(b"0123456789abcdefghijklmnopqrstuvwxyz"[(n % 36) as usize]);
        n /= 36;
        if n == 0 {
            break;
        }
    }
    digits.iter().rev().map(|b| char::from(*b)).collect()
}

/// `fileTag`: the inode, and FNV-1a of the path.
fn file_tag(path: &str, inode: u64) -> String {
    let hash = path.encode_utf16().fold(0x811c_9dc5_u32, |hash, u| {
        (hash ^ u32::from(u)).wrapping_mul(0x0100_0193)
    });
    format!("{}-{}", base36(inode), base36(hash.into()))
}

/// `parseCursor`.
fn cursor(raw: &str) -> Result<(&str, u64), Failed> {
    let part = |t: &str| {
        (1..=16).contains(&t.len())
            && t.bytes()
                .all(|b| b.is_ascii_digit() || b.is_ascii_lowercase())
    };
    let found = raw.split_once(':').and_then(|(tag, offset)| {
        let (inode, hash) = tag.split_once('-')?;
        let digits = (1..=15).contains(&offset.len()) && offset.bytes().all(|b| b.is_ascii_digit());
        (part(inode) && part(hash) && digits).then_some((tag, offset.parse().ok()?))
    });
    found.ok_or(Failed::Cursor)
}

fn last_newline(file: &File, end: u64, floor: u64) -> io::Result<Option<u64>> {
    let mut to = end;
    while to > floor {
        let from = floor.max(to.saturating_sub(CHUNK));
        let found = jsonl::range(file, from, to)?
            .iter()
            .rposition(|b| *b == b'\n');
        if let Some(at) = found {
            return Ok(Some(from + at as u64));
        }
        to = from;
    }
    Ok(None)
}

fn next_newline(file: &File, from: u64, size: u64) -> io::Result<Option<u64>> {
    let mut at = from;
    while at < size {
        let chunk = jsonl::range(file, at, size.min(at + CHUNK))?;
        if let Some(found) = jsonl::newline(&chunk, 0) {
            return Ok(Some(at + found as u64));
        }
        at += CHUNK;
    }
    Ok(None)
}

/// `readableEnd`.
fn readable_end(file: &File, size: u64, scan: u64) -> io::Result<u64> {
    if size == 0 || jsonl::range(file, size - 1, size)? == b"\n" {
        return Ok(size);
    }
    let floor = size.saturating_sub(scan + 1);
    let newline = last_newline(file, size, floor)?;
    if newline.is_none() && floor > 0 {
        return Ok(floor);
    }
    let start = newline.map_or(0, |at| at + 1);
    let last = jsonl::record(&jsonl::decode(&jsonl::range(file, start, size)?));
    Ok(match last {
        Json::Obj(_) | Json::Arr(_) => size,
        _ => start,
    })
}

/// `toEntries`.
fn to_entries(cli: Cli, records: &Records, assistant_cap: usize) -> Vec<Object> {
    let mut out = Vec::new();
    let mut last = 0.0;
    for (offset, record) in records {
        last = time_of(record).unwrap_or(last);
        let drafts = cli.entries(record, *offset, assistant_cap);
        for (i, mut entry) in drafts.into_iter().enumerate() {
            put(
                &mut entry,
                "key",
                Json::Str(units(&format!("{offset}:{i}"))),
            );
            put(&mut entry, "timestamp", Json::Num(last));
            out.push(entry);
        }
    }
    fold_command_output(out)
}

/// Where a page's results may find their calls: in the lines it read but did not show, then before `end`.
struct Lookback {
    prior: Vec<Line>,
    end: u64,
}

struct Page {
    records: Records,
    /// Where the next older page ends.
    start: u64,
    after: u64,
    more: bool,
    back: Lookback,
}

fn backward(file: &File, cli: Cli, end: u64, limit: usize, scan: u64) -> io::Result<Page> {
    let base = end.saturating_sub(scan);
    let mut lines = jsonl::lines(&jsonl::range(file, base, end)?, base, base == 0);
    lines.retain(|l| !is_blank(&l.text));
    let (mut records, mut count, mut first) = (Vec::new(), 0, lines.len());
    while first > 0 && count < limit {
        first -= 1;
        let record = jsonl::record(&lines[first].text);
        count += cli.entries(&record, lines[first].offset, TEXT_CAP).len();
        records.push((lines[first].offset, record));
    }
    records.reverse();
    let start = lines.get(first).map_or(base, |l| l.offset);
    lines.truncate(first);
    let read_from = lines.first().map_or(start, |l| l.offset);
    Ok(Page {
        records,
        start,
        after: end,
        more: start > 0,
        back: Lookback {
            prior: lines,
            end: read_from,
        },
    })
}

fn forward(file: &File, cli: Cli, from: u64, end: u64, opts: &Options) -> io::Result<Page> {
    let stop = end.min(from + opts.scan);
    let mut lines = jsonl::lines(&jsonl::range(file, from, stop)?, from, true);
    lines.retain(|l| l.complete || stop == end);
    let (mut records, mut count, mut after) = (Vec::new(), 0, from);
    if lines.is_empty() && stop < end {
        // One line longer than the whole budget: step over it.
        after = next_newline(file, stop, end)?.map_or(end, |at| at + 1);
    }
    for line in lines {
        if count >= opts.limit {
            break;
        }
        after = line.next;
        if is_blank(&line.text) {
            continue;
        }
        let record = jsonl::record(&line.text);
        count += cli.entries(&record, line.offset, TEXT_CAP).len();
        records.push((line.offset, record));
    }
    Ok(Page {
        records,
        start: from,
        after,
        more: after < end,
        back: Lookback {
            prior: Vec::new(),
            end: from,
        },
    })
}

/// `searchLines`: the calls among `ids` in `lines`, newest first.
fn search(
    lines: &[Line],
    cli: Cli,
    ids: &[Units],
    place: &Place,
    found: &mut HashMap<Units, Option<Touch>>,
) {
    let ids: Vec<(&Units, Bytes)> = ids.iter().map(|id| (id, Bytes::of(id))).collect();
    for line in lines.iter().rev() {
        if found.len() >= ids.len() {
            return;
        }
        let text = Bytes::of(&line.text);
        let named =
            |(id, part): &(&Units, Bytes)| !found.contains_key(*id) && text.find(part, 0).is_some();
        if !ids.iter().any(named) {
            continue;
        }
        for call in cli.calls(&jsonl::record(&line.text)) {
            if ids.iter().any(|(id, _)| **id == call.id) && !found.contains_key(&call.id) {
                found.insert(call.id, place.touch(call.input.as_ref()));
            }
        }
    }
}

/// What an entry's marks say about its call.
pub fn mark_use(entry: &mut Object, touch: Option<&Touch>) {
    if touch.is_none() {
        return;
    }
    put(entry, "secret", Json::Bool(true));
    if let Some(Touch::Content(paths)) = touch {
        put(entry, "secretInput", Json::Bool(true));
        let paths = paths.iter().map(|p| Json::Str(p.clone())).collect();
        put(entry, "editPaths", Json::Arr(paths));
    }
}

/// `markSecretEntries`.
fn mark(
    entries: &mut [Object],
    page: &Page,
    file: &File,
    cli: Cli,
    place: &Place,
    scan: u64,
) -> io::Result<()> {
    let mut decided: HashMap<Units, Option<Touch>> = HashMap::new();
    for (_, record) in &page.records {
        for call in cli.calls(record) {
            decided.insert(call.id, place.touch(call.input.as_ref()));
        }
    }
    let (mut missing, mut noted) = (Vec::new(), HashSet::new());
    for e in entries.iter().filter(|e| says(e, "kind", "tool_result")) {
        let id = str(e, "toolUseId").to_vec();
        if !decided.contains_key(&id) && noted.insert(id.clone()) {
            missing.push(id);
        }
    }
    if !missing.is_empty() {
        let mut found = HashMap::new();
        let back = &page.back;
        search(&back.prior, cli, &missing, place, &mut found);
        if found.len() < missing.len() && back.end > 0 && scan > 0 {
            let from = back.end.saturating_sub(scan);
            let older = jsonl::lines(&jsonl::range(file, from, back.end)?, from, from == 0);
            search(&older, cli, &missing, place, &mut found);
        }
        decided.extend(found);
    }
    for e in entries.iter_mut() {
        if says(e, "kind", "tool_use") {
            let touch = decided.get(str(e, "id")).and_then(Option::as_ref);
            mark_use(e, touch);
        } else if says(e, "kind", "tool_result") {
            match decided.get(str(e, "toolUseId")) {
                None => put(e, "callUnknown", Json::Bool(true)),
                Some(Some(_)) => put(e, "secret", Json::Bool(true)),
                Some(None) => {}
            }
        }
    }
    Ok(())
}

/// `readChatPage`.
pub fn read(path: &str, cli: Cli, opts: &Options) -> Result<Object, Failed> {
    let asked = opts.before.as_deref().or(opts.after.as_deref());
    let asked = asked.map(cursor).transpose()?;
    let file = jsonl::open(Path::new(path))?;
    let meta = file.metadata()?;
    let tag = file_tag(path, meta.ino());
    let end = readable_end(&file, meta.len(), opts.scan)?;
    let stale = asked.is_some_and(|(of, offset)| of != tag || offset > end);
    let page = match asked.filter(|_| !stale) {
        Some((_, from)) if opts.after.is_some() => forward(&file, cli, from, end, opts)?,
        Some((_, from)) => backward(&file, cli, from, opts.limit, opts.scan)?,
        None => backward(&file, cli, end, opts.limit, opts.scan)?,
    };
    let mut entries = to_entries(cli, &page.records, opts.assistant_cap);
    if let Some(place) = &opts.place {
        mark(&mut entries, &page, &file, cli, place, opts.scan)?;
    }
    let at = |offset: u64| Json::Str(units(&format!("{tag}:{offset}")));
    let mut answer = Object::default();
    let entries = entries.into_iter().map(Json::Obj).collect();
    put(&mut answer, "entries", Json::Arr(entries));
    put(&mut answer, "before", at(page.start));
    put(&mut answer, "after", at(page.after));
    put(&mut answer, "hasMore", Json::Bool(page.more));
    if stale {
        put(&mut answer, "reset", Json::Bool(true));
    }
    Ok(answer)
}
