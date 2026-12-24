//! `server/chat/contextBreakdown.ts`: what a Claude session's context window holds, measured from its transcript.
use std::collections::HashMap;
use std::fs::File;
use std::io::Result;
use std::path::Path;

use liteplus_jsjson::{stringify, Json, Object, Units};

use crate::jsonl;
use crate::secrets::{inside, Place};
use crate::session_runtime::round;
use crate::text16::{
    after, date, field, find, is_true, items, lossy, obj, object, one_line, put, rec, says, str,
    string, text,
};

const CHARS_PER_TOKEN: f64 = 3.6;
const IMAGE_CHARS: usize = 6_000;
const MAX_ITEMS: usize = 5;
const MAX_KIND_ITEMS: usize = 8;
const MAX_LABEL_CHARS: usize = 80;
const SCAN_CHUNK: u64 = 4 * 1024 * 1024;
const MAX_WINDOW: u64 = 96 * 1024 * 1024;
const MARK: &[u8] = b"\"compact_boundary\"";

type Kind = &'static str;

fn is_fixed(kind: Kind) -> bool {
    matches!(kind, "system" | "tools" | "fixed")
}

/// `toolKindOf`.
fn tool_kind(name: &[u16]) -> Kind {
    match lossy(name).as_str() {
        n if n.starts_with("mcp__") => "mcp",
        "Read" | "NotebookRead" => "read",
        "Bash" | "BashOutput" | "KillShell" | "Monitor" => "bash",
        "Grep" | "Glob" | "LS" | "ToolSearch" => "search",
        "Edit" | "MultiEdit" | "Write" | "NotebookEdit" => "edits",
        "Agent" | "Task" => "subagents",
        "WebFetch" | "WebSearch" => "web",
        _ => "otherTools",
    }
}

fn clip(t: &[u16]) -> Units {
    let one = one_line(t);
    match one.len() > MAX_LABEL_CHARS {
        true => crate::text16::ellipsis(&one, MAX_LABEL_CHARS - 1),
        false => one,
    }
}

fn utf16(t: &str) -> Units {
    liteplus_jsjson::units(t)
}

fn said(about: &str, t: &[u16]) -> Units {
    clip(&[utf16(about), t.to_vec()].concat())
}

/// `shortPath`: the path from the project, for one inside it.
fn short_path(path: &[u16], place: &Place) -> Option<Units> {
    let root = place.project.as_deref().filter(|p| p.starts_with('/'))?;
    let full = Some(lossy(path)).filter(|p| p.starts_with('/'))?;
    let (root, full) = (
        crate::project_files::resolve("/", root),
        crate::project_files::resolve("/", &full),
    );
    let rel = inside(&root, &full)?;
    (!rel.is_empty() && !rel.starts_with("..")).then(|| utf16(rel))
}

/// `callLabel`: what a call was about, never naming a secret file.
fn label(name: &[u16], input: Option<&Json>, place: &Place) -> Units {
    let mut short = name.to_vec();
    if let Some(rest) = after(name, "mcp__") {
        let tool = find(rest, "__", 0).map(|at| &rest[at + 2..]);
        short = tool.filter(|t| !t.is_empty()).unwrap_or(name).to_vec();
    }
    if place.touch(input).is_some() {
        return [short, utf16(" · a secret file")].concat();
    }
    let input = input.and_then(obj);
    let of = |key: &str| input.and_then(|i| string(i, key)).filter(|t| !t.is_empty());
    let first = |keys: &[&str]| keys.iter().find_map(|k| of(k)).cloned();
    let target = match first(&["file_path", "notebook_path", "path"]) {
        Some(path) => Some(short_path(&path, place).unwrap_or(path)),
        None => first(&[
            "description",
            "command",
            "pattern",
            "query",
            "url",
            "prompt",
        ]),
    };
    match target {
        Some(target) => clip(&[short, utf16(" · "), target].concat()),
        None => clip(&short),
    }
}

/// Something in the window, and the size it has there.
struct Block {
    kind: Kind,
    chars: usize,
    /// Its name when it is an item of its own.
    item: Option<Units>,
    /// Blocks with the same key are one item.
    key: Option<usize>,
    /// Its name in its kind's list.
    entry: Units,
}

impl Block {
    fn new(kind: Kind, chars: usize, entry: Units) -> Block {
        Block {
            kind,
            chars,
            item: None,
            key: None,
            entry,
        }
    }

    /// A block that is an item too, by the same name.
    fn item(kind: Kind, chars: usize, entry: Units) -> Block {
        Block {
            item: Some(entry.clone()),
            ..Block::new(kind, chars, entry)
        }
    }
}

/// `contentChars`.
fn content_chars(content: Option<&Json>) -> usize {
    let part = |p: &Json| match obj(p) {
        None => 0,
        Some(o) if says(o, "type", "image") => IMAGE_CHARS,
        Some(o) => string(o, "text").map_or_else(|| stringify(p).len(), Vec::len),
    };
    match content {
        Some(Json::Str(t)) => t.len(),
        Some(Json::Arr(parts)) => parts.iter().map(part).sum(),
        _ => 0,
    }
}

/// `ATTACHMENTS`: the kind, the field that holds it, the item it is (if one), and its name.
fn attachment(kind: &str) -> Option<(Kind, &'static str, Option<&'static str>, &'static str)> {
    Some(match kind {
        "instructions" => (
            "memory",
            "files",
            Some("Memory · CLAUDE.md and rules"),
            "Memory",
        ),
        "skill_listing" => ("skills", "content", Some("Skills list"), "Skills list"),
        "invoked_skills" => ("skills", "skills", Some("Skills in use"), "Skills in use"),
        "deferred_tools_delta" => ("tools", "addedLines", None, "Deferred tools list"),
        "agent_listing_delta" => ("tools", "addedLines", None, "Agent list"),
        "mcp_instructions_delta" => ("tools", "addedBlocks", None, "MCP server instructions"),
        "file" => ("read", "content", None, "File"),
        "hook_additional_context" => ("reminders", "content", None, "Hook context"),
        "hook_system_message" => ("reminders", "content", None, "Hook message"),
        "session_context" => ("reminders", "context", None, "Session context"),
        "total_tokens_reminder" => ("reminders", "text", None, "Token count reminder"),
        "silent_turn_reminder" => ("reminders", "text", None, "Turn reminder"),
        "model" => ("reminders", "text", None, "Model notice"),
        "environment" => ("reminders", "snapshot", None, "Environment"),
        "date" => ("reminders", "date", None, "Date"),
        _ => return None,
    })
}

/// `memoryFileLabel`.
fn memory_label(path: &Units, kind: Option<&Units>, place: &Place) -> Units {
    let input = Json::Obj(object([("file_path", Json::Str(path.clone()))]));
    if place.touch(Some(&input)).is_some() {
        let kind = kind.filter(|k| !k.is_empty()).cloned();
        let kind = kind.unwrap_or_else(|| utf16("Other"));
        return [kind, utf16(" memory file")].concat();
    }
    // A name that stays as it is falls through, as Node compares it with itself.
    if let Some(short) = short_path(path, place).filter(|s| s != path) {
        return short;
    }
    let home = utf16(&place.home);
    let rest = path
        .strip_prefix(home.as_slice())
        .filter(|r| !home.is_empty() && r.first() == Some(&0x2F));
    match rest {
        Some(rest) => [&utf16("~"), rest].concat(),
        None => path.clone(),
    }
}

/// A kind's or an entry's tokens.
struct Entry {
    label: Units,
    tokens: f64,
    count: usize,
}

struct Total {
    kind: Kind,
    tokens: f64,
    entries: Vec<Entry>,
    /// Where each name is in `entries`.
    names: HashMap<Units, usize>,
}

struct Item {
    kind: Kind,
    label: Units,
    tokens: f64,
    key: Option<usize>,
}

/// `measureContext`, record by record.
struct Window<'a> {
    place: &'a Place,
    since_compaction: bool,
    totals: Vec<Total>,
    items: Vec<Item>,
    /// Each call's name, and what it was about.
    calls: HashMap<Units, (Units, Units)>,
    pending: Vec<Block>,
    /// The tool definitions of the request's shape: their size, and each one's name and size.
    shape: Option<(usize, Vec<(Units, usize)>)>,
    size: Option<f64>,
    requests: usize,
    measured_at: f64,
    reply: Option<Units>,
    attachments: usize,
}

impl<'a> Window<'a> {
    fn new(place: &'a Place) -> Self {
        Window {
            place,
            since_compaction: false,
            totals: Vec::new(),
            items: Vec::new(),
            calls: HashMap::new(),
            pending: Vec::new(),
            shape: None,
            size: None,
            requests: 0,
            measured_at: 0.0,
            reply: None,
            attachments: 0,
        }
    }

    fn add(
        &mut self,
        kind: Kind,
        tokens: f64,
        item: Option<(Units, Option<usize>)>,
        entry: Option<&Units>,
    ) {
        if tokens <= 0.0 {
            return;
        }
        let at = match self.totals.iter().position(|t| t.kind == kind) {
            Some(at) => at,
            None => {
                self.totals.push(Total {
                    kind,
                    tokens: 0.0,
                    entries: Vec::new(),
                    names: HashMap::new(),
                });
                self.totals.len() - 1
            }
        };
        let total = &mut self.totals[at];
        total.tokens += tokens;
        if let Some((label, key)) = item {
            let had = key.and_then(|_| self.items.iter_mut().rev().find(|i| i.key == key));
            match had {
                Some(had) => {
                    let sum = had.tokens + tokens;
                    (had.kind, had.label, had.tokens) = (kind, label, sum);
                }
                None => self.items.push(Item {
                    kind,
                    label,
                    tokens,
                    key,
                }),
            }
        }
        if let Some(entry) = entry.filter(|e| !e.is_empty()) {
            match total.names.get(entry) {
                Some(&at) => {
                    total.entries[at].tokens += tokens;
                    total.entries[at].count += 1;
                }
                None => {
                    total.names.insert(entry.clone(), total.entries.len());
                    total.entries.push(Entry {
                        label: entry.clone(),
                        tokens,
                        count: 1,
                    });
                }
            }
        }
    }

    fn block(&mut self, b: Block, tokens: f64) {
        let item = b.item.filter(|i| !i.is_empty()).map(|i| (i, b.key));
        self.add(b.kind, tokens, item, Some(&b.entry));
    }

    /// Scales what was read (the content, or everything when the window is smaller than the fixed part).
    fn scale(&mut self, target: f64) {
        let sum = |fixed: bool| {
            let of = self.totals.iter().filter(|t| !fixed || is_fixed(t.kind));
            of.fold(0.0, |n, t| n + t.tokens)
        };
        let (fixed, all) = (sum(true), sum(false));
        if all == target || all == 0.0 {
            return;
        }
        let content = target >= fixed && all > fixed;
        let factor = match content {
            true => (target - fixed) / (all - fixed),
            false => target / all,
        };
        for total in self
            .totals
            .iter_mut()
            .filter(|t| !content || !is_fixed(t.kind))
        {
            total.tokens *= factor;
            for e in &mut total.entries {
                e.tokens *= factor;
            }
        }
        for item in &mut self.items {
            item.tokens *= factor;
        }
    }

    /// A request was made with this window.
    fn request(&mut self, size: f64) {
        let pending = std::mem::take(&mut self.pending);
        let chars = pending.iter().map(|b| b.chars).sum::<usize>() as f64;
        let Some(before) = self.size.replace(size) else {
            return self.first_request(size, pending, chars);
        };
        let grew = size - before;
        if grew > 0.0 && chars > 0.0 {
            for b in pending {
                let tokens = grew * b.chars as f64 / chars;
                self.block(b, tokens);
            }
        } else if grew > 0.0 {
            let entry = utf16("Not in the transcript");
            self.add("reminders", grew, None, Some(&entry));
        } else {
            for b in pending {
                let tokens = b.chars as f64 / CHARS_PER_TOKEN;
                self.block(b, tokens);
            }
        }
        self.scale(size);
    }

    fn first_request(&mut self, size: f64, pending: Vec<Block>, chars: f64) {
        let content = size.min(chars / CHARS_PER_TOKEN);
        for b in pending {
            let share = content * b.chars as f64 / chars;
            self.block(b, if chars > 0.0 { share } else { 0.0 });
        }
        let fixed = size - content;
        let Some((tools_chars, defs)) = self.shape.take() else {
            return self.add("fixed", fixed, None, None);
        };
        let tools = fixed.min(tools_chars as f64 / CHARS_PER_TOKEN);
        let all = defs.iter().map(|d| d.1).sum::<usize>() as f64;
        if all > 0.0 {
            for (name, chars) in &defs {
                self.add("tools", tools * *chars as f64 / all, None, Some(name));
            }
        } else {
            self.add("tools", tools, None, None);
        }
        self.add("system", fixed - tools, None, None);
        self.shape = Some((tools_chars, defs));
    }

    /// `attachmentBlocks`.
    fn attach(&mut self, a: &Object) {
        let type_of = lossy(str(a, "type"));
        let Some((kind, from, item, entry)) = attachment(&type_of) else {
            return;
        };
        let value = field(a, from);
        if let (true, Some(Json::Arr(files))) = (type_of == "instructions", value) {
            let key = self.attachments;
            self.attachments += 1;
            for file in files {
                let of = obj(file);
                let path = of.and_then(|o| string(o, "path")).filter(|p| !p.is_empty());
                let name = match path {
                    Some(path) => {
                        memory_label(path, of.and_then(|o| string(o, "type")), self.place)
                    }
                    None => utf16(entry),
                };
                self.pending.push(Block {
                    item: item.map(utf16),
                    key: Some(key),
                    ..Block::new(kind, stringify(file).len(), name)
                });
            }
            return;
        }
        let chars = match value {
            None => 0,
            Some(Json::Str(t)) => t.len(),
            Some(value) => stringify(value).len(),
        };
        if chars == 0 {
            return;
        }
        if type_of == "file" {
            let name = string(a, "filename").filter(|p| !p.is_empty());
            let named = name.map(|p| Json::Obj(object([("file_path", Json::Str(p.clone()))])));
            let name = match named {
                Some(named) => label(&utf16("File"), Some(&named), self.place),
                None => utf16("File"),
            };
            self.pending.push(Block::item(kind, chars, name));
            return;
        }
        self.pending.push(Block {
            item: item.map(utf16),
            ..Block::new(kind, chars, utf16(entry))
        });
    }

    fn record(&mut self, record: &Json) {
        let Some(r) = obj(record) else { return };
        if says(r, "type", "system") && says(r, "subtype", "compact_boundary") {
            *self = Window {
                since_compaction: true,
                ..Window::new(self.place)
            };
            return;
        }
        if is_true(r, "isSidechain") {
            return;
        }
        if let Some(shape) = rec(r, "shape").filter(|_| says(r, "type", "api-request-shape")) {
            let tools = items(shape, "tools").unwrap_or_default();
            let def = |t: &Json| {
                let name = obj(t).and_then(|o| string(o, "name")).cloned();
                (name.unwrap_or_else(|| utf16("Tool")), stringify(t).len())
            };
            let chars = field(shape, "tools").map_or(2, |all| match all {
                Json::Arr(_) => stringify(all).len(),
                _ => 2,
            });
            self.shape = Some((chars, tools.iter().map(def).collect()));
            return;
        }
        if says(r, "type", "attachment") {
            if let Some(a) = rec(r, "attachment") {
                self.attach(a);
            }
            return;
        }
        let Some(message) = rec(r, "message") else {
            return;
        };
        if says(r, "type", "assistant") {
            self.assistant(r, message);
        } else if says(r, "type", "user") {
            self.user(r, message);
        }
    }

    fn assistant(&mut self, r: &Object, message: &Object) {
        let usage = rec(message, "usage");
        if let (Some(id), Some(u)) = (string(message, "id"), usage) {
            if self.reply.as_ref() != Some(id) && (!id.is_empty()) {
                self.reply = Some(id.clone());
                let n = |key| match field(u, key) {
                    Some(Json::Num(n)) => *n,
                    _ => 0.0,
                };
                let size = n("input_tokens")
                    + n("cache_read_input_tokens")
                    + n("cache_creation_input_tokens");
                if size > 0.0 {
                    self.request(size);
                    self.requests += 1;
                    let at = string(r, "timestamp").and_then(|t| date(t));
                    self.measured_at = at.unwrap_or(self.measured_at);
                }
            }
        }
        for block in items(message, "content")
            .unwrap_or_default()
            .iter()
            .filter_map(obj)
        {
            let of = |kind, key| string(block, key).filter(|_| says(block, "type", kind));
            if let Some(t) = of("text", "text") {
                self.pending
                    .push(Block::new("replies", t.len(), said("Reply · ", t)));
            } else if let Some(t) = of("thinking", "thinking") {
                self.pending
                    .push(Block::new("replies", t.len(), utf16("Thinking")));
            } else if says(block, "type", "tool_use") {
                let name = string(block, "name")
                    .cloned()
                    .unwrap_or_else(|| utf16("Tool"));
                let input = field(block, "input");
                let chars = match input {
                    None | Some(Json::Null) => 2,
                    Some(input) => stringify(input).len(),
                };
                let about = label(&name, input, self.place);
                self.pending
                    .push(Block::new("toolCalls", chars + name.len(), about.clone()));
                if let Some(id) = string(block, "id") {
                    self.calls.insert(id.clone(), (name, about));
                }
            }
        }
    }

    fn user(&mut self, r: &Object, message: &Object) {
        let is_meta = is_true(r, "isMeta");
        if let Some(t) = string(message, "content") {
            self.pending.push(if is_true(r, "isCompactSummary") {
                Block::item("summary", t.len(), utf16("Compaction summary"))
            } else if is_meta {
                Block::new("reminders", t.len(), utf16("System reminder"))
            } else {
                Block::item("prompts", t.len(), said("Prompt · ", t))
            });
            return;
        }
        for part in items(message, "content")
            .unwrap_or_default()
            .iter()
            .filter_map(obj)
        {
            if says(part, "type", "tool_result") {
                let call = string(part, "tool_use_id")
                    .and_then(|id| self.calls.get(id))
                    .cloned();
                let (name, about) = call.unwrap_or_else(|| (utf16("Tool"), utf16("Tool")));
                let chars = content_chars(field(part, "content"));
                self.pending
                    .push(Block::item(tool_kind(&name), chars, about));
            } else if says(part, "type", "image") {
                self.pending
                    .push(Block::new("prompts", IMAGE_CHARS, utf16("Image")));
            } else if let Some(t) = string(part, "text") {
                self.pending.push(match is_meta {
                    true => Block::new("reminders", t.len(), utf16("System reminder")),
                    false => Block::new("prompts", t.len(), said("Prompt · ", t)),
                });
            }
        }
    }

    fn result(self) -> Json {
        let Some(size) = self.size else {
            return Json::Null;
        };
        let mut kinds: Vec<(f64, Object)> = Vec::new();
        for total in &self.totals {
            let tokens = round(total.tokens);
            if tokens > 0.0 {
                kinds.push((tokens, kind_row(total, tokens)));
            }
        }
        kinds.sort_by(|a, b| b.0.total_cmp(&a.0));
        let drift = size - kinds.iter().fold(0.0, |n, k| n + k.0);
        if let Some((tokens, row)) = kinds.first_mut() {
            put(row, "tokens", Json::Num(*tokens + drift));
        }
        let mut top: Vec<(f64, &Item)> = self.items.iter().map(|i| (round(i.tokens), i)).collect();
        top.retain(|(tokens, _)| *tokens > 0.0);
        top.sort_by(|a, b| b.0.total_cmp(&a.0));
        let item = |(tokens, i): &(f64, &Item)| {
            Json::Obj(object([
                ("kind", text(i.kind)),
                ("label", Json::Str(i.label.clone())),
                ("tokens", Json::Num(*tokens)),
            ]))
        };
        Json::Obj(object([
            ("tokens", Json::Num(size)),
            (
                "kinds",
                Json::Arr(kinds.into_iter().map(|(_, row)| Json::Obj(row)).collect()),
            ),
            (
                "items",
                Json::Arr(top.iter().take(MAX_ITEMS).map(item).collect()),
            ),
            ("requests", Json::Num(self.requests as f64)),
            ("sinceCompaction", Json::Bool(self.since_compaction)),
            ("measuredAt", Json::Num(self.measured_at)),
        ]))
    }
}

/// `kindEntries`, in the kind's row.
fn kind_row(total: &Total, tokens: f64) -> Object {
    let mut row = object([("kind", text(total.kind)), ("tokens", Json::Num(tokens))]);
    let mut all: Vec<(f64, &Entry)> = total.entries.iter().map(|e| (round(e.tokens), e)).collect();
    all.retain(|(tokens, _)| *tokens > 0.0);
    all.sort_by(|a, b| b.0.total_cmp(&a.0));
    if all.is_empty() {
        return row;
    }
    let item = |(tokens, e): &(f64, &Entry)| {
        let mut o = object([
            ("kind", text(total.kind)),
            ("label", Json::Str(e.label.clone())),
            ("tokens", Json::Num(*tokens)),
        ]);
        if e.count > 1 {
            put(&mut o, "count", Json::Num(e.count as f64));
        }
        Json::Obj(o)
    };
    let shown = all.iter().take(MAX_KIND_ITEMS).map(item).collect();
    put(&mut row, "items", Json::Arr(shown));
    let past = all.get(MAX_KIND_ITEMS..).unwrap_or_default();
    if !past.is_empty() {
        let rest = object([
            ("count", Json::Num(past.len() as f64)),
            ("tokens", Json::Num(past.iter().fold(0.0, |n, e| n + e.0))),
        ]);
        put(&mut row, "rest", Json::Obj(rest));
    }
    row
}

/// Where `part` last is in `buf`, at or before `to`.
fn last(buf: &[u8], part: &[u8], to: usize) -> Option<usize> {
    let most = buf.len().checked_sub(part.len())?;
    (0..=most.min(to))
        .rev()
        .find(|&at| buf[at..].starts_with(part))
}

/// `windowStart`: where the last compaction's record ends up being read from.
fn window_start(file: &File, size: u64) -> Result<u64> {
    let floor = size.saturating_sub(MAX_WINDOW);
    let mut end = size;
    while end > floor {
        let from = floor.max(end.saturating_sub(SCAN_CHUNK));
        let buf = jsonl::range(file, from, size.min(end + MARK.len() as u64))?;
        if let Some(hit) = last(&buf, MARK, buf.len()) {
            if let Some(line) = last(&buf, b"\n", hit) {
                return Ok(from + line as u64 + 1);
            }
            if from == 0 {
                return Ok(0);
            }
            let start = from.saturating_sub(SCAN_CHUNK);
            let before = jsonl::range(file, start, from)?;
            let line = last(&before, b"\n", before.len());
            return Ok(line.map_or(start, |at| start + at as u64 + 1));
        }
        end = from;
    }
    Ok(floor)
}

/// What fills the window of the session whose transcript this is; null before its first request.
fn measure(file: &File, place: &Place) -> Result<Json> {
    let from = window_start(file, file.metadata()?.len())?;
    let mut window = Window::new(place);
    let mut read = jsonl::Read::from(from);
    read.on(file, SCAN_CHUNK, |line, _| {
        window.record(&jsonl::record(&jsonl::decode(line)));
    })?;
    Ok(window.result())
}

/// `readContextBreakdown`, unremembered.
pub fn read(path: &Path, place: &Place) -> Result<Json> {
    measure(&jsonl::open(path)?, place)
}
