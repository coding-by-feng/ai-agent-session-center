//! The fuzzy file index (`server/fileIndexCache.ts`): what is indexed under a root, how a query ranks it,
//! and the entries listed before anything is typed.
use std::path::Path;

use liteplus_jsjson::{units, Units};

use crate::daily_review::locale_compare;

const SKIP_DIRS: &[&str] = &[
    "node_modules",
    ".git",
    ".next",
    ".nuxt",
    "__pycache__",
    ".venv",
    "venv",
    "dist",
    "build",
    ".cache",
    ".turbo",
    "coverage",
    ".svelte-kit",
];
pub const MAX_ENTRIES: usize = 50_000;
const MAX_DEPTH: usize = 10;

#[derive(Clone, Debug)]
pub struct Entry {
    pub path: Units,
    pub name: Units,
    path_lower: Units,
    name_lower: Units,
    pub dir: bool,
}

impl Entry {
    pub fn new(path: &str, dir: bool) -> Entry {
        let name = path.rsplit('/').next().unwrap_or(path);
        Entry {
            path: units(path),
            name: units(name),
            path_lower: units(&path.to_lowercase()),
            name_lower: units(&name.to_lowercase()),
            dir,
        }
    }
}

/// A folder's entries as libuv's `scandir` gives them: by name, in byte order.
fn sorted(dir: &Path) -> Vec<std::fs::DirEntry> {
    let Ok(read) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut all: Vec<_> = read.flatten().collect();
    all.sort_by_key(std::fs::DirEntry::file_name);
    all
}

fn walk(dir: &Path, prefix: &str, depth: usize, out: &mut Vec<Entry>) {
    if depth > MAX_DEPTH || out.len() >= MAX_ENTRIES {
        return;
    }
    let mut children = Vec::new();
    for entry in sorted(dir) {
        if out.len() >= MAX_ENTRIES {
            break;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        let is_dir = entry.file_type().is_ok_and(|t| t.is_dir());
        if is_dir && (SKIP_DIRS.contains(&name.as_str()) || name.starts_with('.')) {
            continue;
        }
        let path = match prefix {
            "" => name,
            prefix => format!("{prefix}/{name}"),
        };
        out.push(Entry::new(&path, is_dir));
        if is_dir {
            children.push((entry.path(), path));
        }
    }
    for (dir, path) in children {
        walk(&dir, &path, depth + 1, out);
    }
}

/// `buildIndex`.
pub fn build(root: &Path) -> Vec<Entry> {
    let mut out = Vec::new();
    walk(root, "", 0, &mut out);
    out
}

fn find(text: &[u16], part: &[u16]) -> bool {
    part.is_empty() || text.windows(part.len()).any(|w| w == part)
}

/// The bonus for letters in a row, when all of `query` is in `text` in order.
fn in_order(query: &[u16], text: &[u16], each: f64) -> Option<f64> {
    let (mut next, mut bonus, mut last) = (0, 0.0, None);
    for (i, unit) in text.iter().enumerate() {
        let Some(wanted) = query.get(next) else { break };
        if unit == wanted {
            if i.checked_sub(1) == last && last.is_some() {
                bonus += each;
            }
            (last, next) = (Some(i), next + 1);
        }
    }
    (next == query.len()).then_some(bonus)
}

/// `fuzzyScore`; `None` for no match.
pub fn score(query: &[u16], entry: &Entry) -> Option<f64> {
    let (name, path) = (&entry.name_lower[..], &entry.path_lower[..]);
    let of = |text: &[u16]| query.len() as f64 / text.len() as f64;
    if name == query {
        return Some(1000.0);
    }
    if name.starts_with(query) {
        return Some(800.0 + of(name) * 100.0);
    }
    if find(name, query) {
        return Some(600.0 + of(name) * 100.0);
    }
    if find(path, query) {
        return Some(400.0 + of(path) * 50.0);
    }
    if let Some(bonus) = in_order(query, name, 10.0) {
        return Some(200.0 + bonus + of(name) * 50.0);
    }
    in_order(query, path, 5.0).map(|bonus| 50.0 + bonus + of(path) * 20.0)
}

/// `searchFiles` over an index that is ready.
pub fn search<'a>(entries: &'a [Entry], query: &str, max: usize) -> Vec<(&'a Entry, f64)> {
    let query = units(&query.to_lowercase());
    let mut found: Vec<(&Entry, f64)> = entries
        .iter()
        .filter_map(|e| Some((e, score(&query, e)?)))
        .collect();
    found.sort_by(|(a, x), (b, y)| {
        y.total_cmp(x)
            .then_with(|| locale_compare(&a.name, &b.name))
    });
    found.truncate(max);
    found
}

/// `listTopEntries` over an index that is ready: shallowest first, folders before files.
pub fn top(entries: &[Entry], max: usize) -> Vec<&Entry> {
    let slash = u16::from(b'/');
    let depth = |e: &Entry| e.path.iter().filter(|u| **u == slash).count();
    let mut all: Vec<(usize, &Entry)> = entries.iter().map(|e| (depth(e), e)).collect();
    all.sort_by(|(x, a), (y, b)| {
        x.cmp(y)
            .then(b.dir.cmp(&a.dir))
            .then_with(|| locale_compare(&a.name, &b.name))
    });
    all.truncate(max);
    all.into_iter().map(|(_, e)| e).collect()
}
