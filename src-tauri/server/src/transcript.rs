//! `server/extractPreviousAnswer.ts` (the whole conversation of a Claude transcript) and
//! `server/chat/transcriptMarks.ts` (which of its calls touched a secret file).
use std::collections::{HashMap, VecDeque};
use std::io;
use std::path::Path;

use liteplus_jsjson::{parse, stringify, units, Json, Object, Units};

use crate::chat::may_hold_a_call;
use crate::chat_page::mark_use;
use crate::jsonl;
use crate::secrets::{claude_calls, Place, Touch};
use crate::text16::{
    ellipsis, field, is_blank, is_true, obj, object, put, rec, says, str, string, text, time, trim,
};

const TOOL_INPUT_CAP: usize = 2 * 1024;
const TOOL_RESULT_CAP: usize = 4 * 1024;
const MAX_ENTRIES: usize = 2000;
const CHUNK: u64 = 1024 * 1024;
/// The longest file Node can read into one string.
const MAX_BYTES: u64 = 536_870_888;

fn payload(value: Option<&Json>) -> Units {
    match value {
        None | Some(Json::Null) => Units::new(),
        Some(Json::Str(t)) => t.clone(),
        Some(value) => stringify(value),
    }
}

/// `toolResultText`.
fn result_text(content: Option<&Json>) -> Units {
    let part = |b: &Json| {
        let b = obj(b)?;
        match string(b, "text").filter(|_| says(b, "type", "text")) {
            Some(t) => Some(t.clone()),
            None => says(b, "type", "image").then(|| units("[image]")),
        }
    };
    if let Some(Json::Arr(blocks)) = content.filter(|c| **c != Json::Arr(Vec::new())) {
        if let Some(parts) = blocks.iter().map(part).collect::<Option<Vec<Units>>>() {
            return parts.join(&0x0A);
        }
    }
    payload(content)
}

fn said(role: &str, t: &[u16], at: f64) -> Object {
    object([
        ("role", text(role)),
        ("text", Json::Str(t.to_vec())),
        ("timestamp", Json::Num(at)),
    ])
}

/// The call id an entry carries, when the record has one.
fn with_id(mut entry: Object, key: &str, block: &Object, from: &str) -> Object {
    if let Some(id) = string(block, from) {
        put(&mut entry, key, Json::Str(id.clone()));
    }
    entry
}

fn assistant_block(b: &Object, at: f64) -> Option<Object> {
    if says(b, "type", "text") && !is_blank(str(b, "text")) {
        return Some(said("assistant", str(b, "text"), at));
    }
    if !says(b, "type", "tool_use") {
        return None;
    }
    let name = string(b, "name").cloned().unwrap_or_else(|| units("tool"));
    let input = ellipsis(&payload(field(b, "input")), TOOL_INPUT_CAP);
    let entry = object([
        ("role", text("tool_use")),
        ("tool", Json::Str(name)),
        ("input", Json::Str(input)),
        ("timestamp", Json::Num(at)),
    ]);
    Some(with_id(entry, "id", b, "id"))
}

fn user_block(b: &Object, at: f64) -> Option<Object> {
    if says(b, "type", "text") && !is_blank(str(b, "text")) {
        return Some(said("user", str(b, "text"), at));
    }
    if !says(b, "type", "tool_result") {
        return None;
    }
    let output = ellipsis(&result_text(field(b, "content")), TOOL_RESULT_CAP);
    let entry = object([
        ("role", text("tool_result")),
        ("output", Json::Str(output.clone())),
        ("timestamp", Json::Num(at)),
        ("isError", Json::Bool(is_true(b, "is_error"))),
    ]);
    (!is_blank(&output)).then(|| with_id(entry, "toolUseId", b, "tool_use_id"))
}

/// `transcriptLineTimestamp`.
pub fn line_time(record: &Json) -> Option<f64> {
    time(obj(record).and_then(|r| field(r, "timestamp")))
}

/// Not a part of the conversation.
fn is_aside(record: &Json) -> bool {
    obj(record).is_some_and(|r| says(r, "type", "system") || says(r, "type", "summary"))
}

/// `transcriptLineEntries`.
pub fn line_entries(record: &Json, at: f64) -> Vec<Object> {
    let Some(r) = obj(record).filter(|_| !is_aside(record)) else {
        return Vec::new();
    };
    let given = |v: &&Json| **v != Json::Null;
    let of = |o: Option<&'_ Object>, key| o.and_then(|o| field(o, key)).filter(given).cloned();
    let message = rec(r, "message");
    let role = of(message, "role")
        .or_else(|| of(Some(r), "role"))
        .or_else(|| of(Some(r), "type"));
    let content = of(message, "content").or_else(|| of(Some(r), "content"));
    let is = |name| role == Some(text(name));
    type Block = fn(&Object, f64) -> Option<Object>;
    let (name, block): (_, Block) = match (is("assistant"), is("user")) {
        (true, _) => ("assistant", assistant_block),
        (_, true) => ("user", user_block),
        _ => return Vec::new(),
    };
    match content {
        Some(Json::Str(t)) if !is_blank(&t) => vec![said(name, &t, at)],
        Some(Json::Arr(blocks)) => {
            let blocks = blocks.iter().filter_map(obj);
            blocks.filter_map(|b| block(b, at)).collect()
        }
        _ => Vec::new(),
    }
}

/// The conversation as far as it was read, only its newest entries kept.
#[derive(Default)]
struct Conversation {
    entries: VecDeque<Object>,
    last: f64,
    /// Node stops at a line that says `null`, and shows nothing.
    stopped: bool,
}

impl Conversation {
    fn line(&mut self, line: &[u8]) {
        let line = jsonl::decode(line);
        let line = trim(&line);
        let record = (!self.stopped && !line.is_empty()).then(|| parse(line));
        let Some(record) = record.flatten() else {
            return;
        };
        self.stopped = record == Json::Null;
        if is_aside(&record) {
            return;
        }
        self.last = line_time(&record).unwrap_or(self.last);
        self.entries.extend(line_entries(&record, self.last));
        let extra = self.entries.len().saturating_sub(MAX_ENTRIES);
        self.entries.drain(..extra);
    }
}

/// `readClaudeTranscript`.
pub fn entries(path: &Path) -> io::Result<Vec<Object>> {
    let file = jsonl::open(path)?;
    let size = file.metadata()?.len();
    if size > MAX_BYTES {
        return Ok(Vec::new());
    }
    let mut said = Conversation::default();
    let mut read = jsonl::Read::default();
    read.on(&file, CHUNK, |line, _| said.line(line))?;
    said.line(&jsonl::range(&file, read.offset(), size)?);
    Ok(match said.stopped {
        true => Vec::new(),
        false => said.entries.into(),
    })
}

/// What each call in a transcript touched, kept while the file only grows.
#[derive(Default)]
pub struct Calls {
    read: jsonl::Read,
    touches: HashMap<Units, Option<Touch>>,
}

impl Calls {
    /// `callTouches`.
    pub fn update(&mut self, path: &Path, place: &Place) -> io::Result<()> {
        let file = jsonl::open(path)?;
        if !self.read.still(&file)? {
            *self = Calls::default();
        }
        let Calls { read, touches } = self;
        read.on(&file, CHUNK, |line, _| {
            let line = jsonl::decode(line);
            if may_hold_a_call(&line) {
                for call in claude_calls(&jsonl::record(&line)) {
                    touches.insert(call.id, place.touch(call.input.as_ref()));
                }
            }
        })
    }

    fn of(&self, id: &[u16]) -> Option<&Option<Touch>> {
        (!id.is_empty()).then(|| self.touches.get(id)).flatten()
    }
}

/// Does any entry belong to a call?
pub fn has_calls(entries: &[Object]) -> bool {
    let is_call = |e: &Object| says(e, "role", "tool_use") || says(e, "role", "tool_result");
    entries.iter().any(is_call)
}

/// `markTranscriptSecrets`; without calls nothing can be judged.
pub fn mark(entries: &mut [Object], calls: Option<&Calls>) {
    for e in entries {
        let is_use = says(e, "role", "tool_use");
        if !is_use && !says(e, "role", "tool_result") {
            continue;
        }
        let id = str(e, if is_use { "id" } else { "toolUseId" }).to_vec();
        match calls.and_then(|c| c.of(&id)) {
            None => put(e, "callUnknown", Json::Bool(true)),
            Some(touch) if is_use => mark_use(e, touch.as_ref()),
            Some(Some(_)) => put(e, "secret", Json::Bool(true)),
            Some(None) => {}
        }
    }
}

/// An array of entries, as the answer carries it.
pub fn as_json(entries: Vec<Object>) -> Json {
    Json::Arr(entries.into_iter().map(Json::Obj).collect())
}
