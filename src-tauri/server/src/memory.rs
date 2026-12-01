//! How much memory each session's terminals hold (`server/sessionMemory.ts`).
use std::collections::{HashMap, HashSet};

use liteplus_jsjson::{Json, Object, Units};

use crate::session_store::{field, obj, text, truthy};

/// `SAMPLE_TTL_MS`.
pub const SAMPLE_TTL_MS: f64 = 10_000.0;

pub struct Proc {
    pid: i64,
    parent: i64,
    kb: f64,
}

/// `parsePs`: `ps -axo pid=,ppid=,rss=`; a line that is not three whole numbers is skipped.
pub fn parse_ps(out: &str) -> Vec<Proc> {
    let row = |line: &str| {
        let mut words = line.split_whitespace();
        let mut next = || words.next()?.parse::<i64>().ok();
        let (pid, parent, kb) = (next()?, next()?, next()? as f64);
        Some(Proc { pid, parent, kb })
    };
    out.split('\n').filter_map(row).collect()
}

/// The readings by process, for adding up trees.
pub struct Tree<'a> {
    children: HashMap<i64, Vec<&'a Proc>>,
    by_pid: HashMap<i64, &'a Proc>,
}

impl<'a> Tree<'a> {
    pub fn new(rows: &'a [Proc]) -> Self {
        let mut children: HashMap<i64, Vec<&Proc>> = HashMap::new();
        for row in rows {
            children.entry(row.parent).or_default().push(row);
        }
        let by_pid = rows.iter().map(|r| (r.pid, r)).collect();
        Tree { children, by_pid }
    }

    /// `treeBytes`: a process and every one below it; 0 for one that is not running.
    pub fn bytes(&self, root: i64) -> f64 {
        let mut waiting: Vec<&Proc> = self.by_pid.get(&root).copied().into_iter().collect();
        let (mut seen, mut kb) = (HashSet::new(), 0.0);
        while let Some(row) = waiting.pop() {
            if seen.insert(row.pid) {
                kb += row.kb;
                waiting.extend(self.children.get(&row.pid).into_iter().flatten());
            }
        }
        kb * 1024.0
    }
}

/// `buildSample`.
pub fn sample<'a>(
    rows: &[Proc],
    server: i64,
    shells: &HashMap<Units, i64>,
    cards: impl Iterator<Item = &'a Object>,
    at: f64,
) -> Vec<(&'static str, Json)> {
    let tree = Tree::new(rows);
    let (mut by_session, mut of_sessions, mut asleep) = (Object::default(), 0.0, 0.0);
    for card in cards {
        if truthy(field(card, "asleepAt")) {
            asleep += 1.0;
        }
        let pids = ["terminalId", "opsTerminalId"].map(|k| shells.get(text(card, k)?));
        let bytes: f64 = pids.into_iter().flatten().map(|pid| tree.bytes(*pid)).sum();
        if let Some(id) = text(card, "sessionId").filter(|_| bytes > 0.0) {
            by_session.set(id.clone(), Json::Num(bytes));
            of_sessions += bytes;
        }
    }
    let total = tree.bytes(server).max(of_sessions);
    vec![
        ("at", Json::Num(at)),
        ("totalBytes", Json::Num(total)),
        ("appBytes", Json::Num((total - of_sessions).max(0.0))),
        ("bySession", Json::Obj(by_session)),
        ("asleep", Json::Num(asleep)),
    ]
}

/// `fs.statfs`: the bytes free for this user, and all of them.
pub fn disk(path: &str) -> Option<(f64, f64)> {
    let s = nix::sys::statfs::statfs(path).ok()?;
    let block = s.block_size() as f64;
    Some((
        s.blocks_available() as f64 * block,
        s.blocks() as f64 * block,
    ))
}

/// `getSession`'s folder for a disk reading: its own, else the home folder.
pub fn disk_path(card: &Object, home: &str) -> String {
    let own = text(card, "projectPath").map(|p| String::from_utf16_lossy(p));
    own.filter(|p| p.starts_with('/'))
        .unwrap_or_else(|| home.into())
}

/// `{ ok: true, ...fields }`.
pub fn ok(fields: Vec<(&'static str, Json)>) -> Json {
    let mut all = vec![("ok", Json::Bool(true))];
    all.extend(fields);
    obj(all)
}
