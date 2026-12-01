//! `server/chat/sessionUsage.ts`: the tokens of a Claude session's replies, and what its status line said they cost.
use std::collections::HashMap;
use std::io::Result;
use std::path::Path;

use liteplus_jsjson::{parse, units, Json, Object, Units};

use crate::jsonl;
use crate::session_runtime::round;
use crate::text16::{contains, field, obj, object, rec, says, string};

const CHUNK: u64 = 4 * 1024 * 1024;
const FIELDS: [(&str, &str); 4] = [
    ("input", "input_tokens"),
    ("cacheWrite", "cache_creation_input_tokens"),
    ("cacheRead", "cache_read_input_tokens"),
    ("output", "output_tokens"),
];

fn count(v: Option<&Json>) -> f64 {
    match v {
        Some(Json::Num(n)) if n.is_finite() && *n >= 0.0 => round(*n),
        _ => 0.0,
    }
}

/// What each reply used, by its id, kept while the file only grows.
#[derive(Default)]
pub struct Usage {
    read: jsonl::Read,
    replies: HashMap<Units, [f64; 4]>,
}

/// `foldClaudeUsage`, of one line.
fn reply(line: &[u16]) -> Option<(Units, [f64; 4])> {
    if !contains(line, "\"usage\"") || !contains(line, "\"assistant\"") {
        return None;
    }
    let record = parse(line)?;
    let r = obj(&record).filter(|r| says(r, "type", "assistant"))?;
    let message = rec(r, "message").filter(|m| !says(m, "model", "<synthetic>"))?;
    let named = |o: &Object, key| string(o, key).filter(|id| !id.is_empty()).cloned();
    let prefixed = |by: &str, id: Units| [units(by), id].concat();
    let key = named(message, "id")
        .or_else(|| Some(prefixed("req:", named(r, "requestId")?)))
        .or_else(|| Some(prefixed("uuid:", string(r, "uuid")?.clone())))?;
    let used = match field(message, "usage")? {
        Json::Obj(u) => FIELDS.map(|(_, of)| count(field(u, of))),
        Json::Arr(_) => [0.0; 4],
        _ => return None,
    };
    Some((key, used))
}

impl Usage {
    /// Reads what was added to the transcript, or all of it when it is another file now.
    pub fn update(&mut self, path: &Path, meta: &std::fs::Metadata) -> Result<()> {
        // One that has nothing new isn't opened: what was read of it stands.
        if self.read.is_all_of(meta) {
            return Ok(());
        }
        let file = jsonl::open(path)?;
        if !self.read.still(&file)? {
            *self = Usage::default();
        }
        let Usage { read, replies } = self;
        read.on(&file, CHUNK, |line, _| {
            replies.extend(reply(&jsonl::decode(line)));
        })
    }

    /// `totalsOf`: none before the first reply.
    pub fn totals(&self) -> Option<Json> {
        if self.replies.is_empty() {
            return None;
        }
        let mut o = object([("steps", Json::Num(self.replies.len() as f64))]);
        for (i, (name, _)) in FIELDS.iter().enumerate() {
            let sum = self.replies.values().map(|u| u[i]).sum();
            o.set(units(name), Json::Num(sum));
        }
        Some(Json::Obj(o))
    }
}

/// `SNAPSHOT_KEY_RE`.
pub fn is_snapshot_key(key: &str) -> bool {
    key.len() <= 64 && crate::relaunch::safe_id(key)
}

/// The cost a status line's snapshot holds.
pub fn snapshot_cost(snapshot: &str) -> Option<f64> {
    match field(rec(obj(&parse(&units(snapshot))?)?, "cost")?, "usd")? {
        Json::Num(usd) if usd.is_finite() && *usd >= 0.0 => Some(*usd),
        _ => None,
    }
}
