//! The folders Claude Code has worked in, most recently active first (`server/knownProjects.ts`).
use std::cmp::Ordering;
use std::collections::HashMap;
use std::path::Path;

use crate::command_index::{join, names};

pub const WINDOW_MS: f64 = 30.0 * 24.0 * 60.0 * 60.0 * 1000.0;

/// How Claude Code writes a folder's name: every unit but ASCII letters and digits as `-`.
fn encoded(name: &str) -> String {
    let one = |u: u16| match u8::try_from(u) {
        Ok(b) if b.is_ascii_alphanumeric() => char::from(b),
        _ => '-',
    };
    name.encode_utf16().map(one).collect()
}

/// The folders read while one name is decoded.
type Listed = HashMap<String, Vec<String>>;

fn step(current: &str, parts: &[String], listed: &mut Listed) -> Option<String> {
    if parts.is_empty() {
        return Some(current.to_string());
    }
    for end in (1..=parts.len()).rev() {
        let candidate = parts[..end].join("-");
        let found = match Path::new(&join(current, &candidate)).exists() {
            true => vec![candidate],
            false => {
                let all = listed
                    .entry(current.to_string())
                    .or_insert_with(|| names(current));
                let wanted = encoded(&candidate);
                let same = all.iter().filter(|n| encoded(n) == wanted);
                same.cloned().collect()
            }
        };
        for name in found {
            let result = step(&join(current, &name), &parts[end..], listed);
            if result.is_some() {
                return result;
            }
        }
    }
    None
}

/// `decodeProjectDir`.
pub fn decode(name: &str) -> Option<String> {
    let rest = name.strip_prefix('-')?;
    let prepared = rest.replace("--", "\0");
    let parts: Vec<String> = prepared.split('-').map(|p| p.replace('\0', ".")).collect();
    step("/", &parts, &mut Listed::new())
}

/// JS's `<` on strings: by UTF-16 unit.
fn by_units(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// `listKnownProjects`.
pub fn list(home: &str) -> Vec<String> {
    let root = join(home, ".claude/projects");
    let is_dir = |n: &String| {
        let meta = std::fs::symlink_metadata(join(&root, n));
        meta.is_ok_and(|m| m.is_dir())
    };
    let kept = names(&root)
        .into_iter()
        .filter(|n| is_dir(n) && !n.contains("worktrees"));
    let mut paths: Vec<String> = kept
        .filter_map(|n| decode(&n))
        .filter(|p| p != "/")
        .collect();
    paths.sort_by(|a, b| by_units(a, b));
    paths
}

/// One folder's use: sessions started inside the window, and the newest activity.
pub struct Activity {
    pub path: String,
    pub recent: f64,
    pub last: Option<f64>,
}

/// The project a session's folder counts toward: a worktree counts toward its project.
fn project_of(path: &str) -> &str {
    let slash = |b: u8| b == b'/' || b == b'\\';
    let bytes = path.as_bytes();
    let at = bytes.windows(19).position(|w| {
        let marks = slash(w[0]) && slash(w[8]) && slash(w[18]);
        marks && &w[1..8] == b".claude" && &w[9..18] == b"worktrees"
    });
    match at {
        Some(at) if at > 0 => &path[..at],
        _ => path,
    }
}

/// `rankRecentProjects`.
pub fn rank(paths: Vec<String>, activity: &[Activity]) -> Vec<String> {
    let mut by_project: HashMap<&str, (f64, f64)> = HashMap::new();
    for row in activity {
        let seen = by_project
            .entry(project_of(&row.path))
            .or_insert((f64::NEG_INFINITY, 0.0));
        seen.0 = seen.0.max(row.last.unwrap_or(f64::NEG_INFINITY));
        seen.1 += row.recent;
    }
    let of = |p: &str| {
        let found = by_project.get(p).copied();
        found.unwrap_or((f64::NEG_INFINITY, 0.0))
    };
    let mut paths = paths;
    paths.sort_by(|a, b| {
        let (x, y) = (of(a), of(b));
        y.0.total_cmp(&x.0)
            .then(y.1.total_cmp(&x.1))
            .then_with(|| by_units(a, b))
    });
    paths
}
