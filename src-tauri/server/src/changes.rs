//! `server/chat/{changeSet,sessionChanges}.ts`: what a session edited, read from the edit calls in its own
//! transcript, and the tally kept while the file only grows.
use std::collections::HashMap;
use std::io;
use std::path::Path;

use liteplus_jsjson::{units, Json, Object, Units};

use crate::chat::{parse_args, shell_patch, time_of, tool_output, Cli};
use crate::diff::{self, Hunk, Op, PatchOp};
use crate::jsonl;
use crate::project_files::resolve;
use crate::text16::{
    after, contains, field, find, is_blank, is_space, is_true, items, lossy, obj, object, put, rec,
    says, str, string, Bytes,
};

const MAX_FILES: usize = 200;
const MAX_HUNK_CHARS: usize = 512 * 1024;
const MAX_HUNK_CHARS_TOTAL: usize = 32 * 1024 * 1024;
const MAX_KNOWN_CONTENT: usize = 1024 * 1024;
const MAX_KNOWN_CONTENT_TOTAL: usize = 8 * 1024 * 1024;
const CHUNK: u64 = 1024 * 1024;

/// A file's content after an edit.
#[derive(Default)]
enum Content {
    /// What was known of it before.
    #[default]
    Kept,
    Unknown,
    Known(Units),
}

impl From<Option<Units>> for Content {
    fn from(known: Option<Units>) -> Self {
        known.map_or(Content::Unknown, Content::Known)
    }
}

#[derive(Default)]
struct Edit {
    hunks: Vec<Hunk>,
    created: bool,
    deleted: bool,
    replaced: bool,
    content: Content,
}

#[derive(Default)]
struct FileState {
    path: Units,
    added: usize,
    removed: usize,
    last_at: f64,
    seq: usize,
    hunks: Vec<Hunk>,
    hunk_chars: usize,
    truncated: bool,
    created: bool,
    deleted: bool,
    replaced: bool,
    content: Option<Units>,
}

/// `ChangeSet`.
struct ChangeSet {
    project: Units,
    files: HashMap<Units, FileState>,
    seq: usize,
    known: usize,
    hunk_chars: usize,
}

fn is_absolute(path: &[u16]) -> bool {
    path.first() == Some(&0x2F)
}

impl ChangeSet {
    fn new(project: &[u16]) -> Self {
        ChangeSet {
            project: project.to_vec(),
            files: HashMap::new(),
            seq: 0,
            known: 0,
            hunk_chars: 0,
        }
    }

    fn resolve(&self, path: &[u16]) -> Units {
        match is_absolute(path) || self.project.is_empty() {
            true => path.to_vec(),
            false => units(&resolve(&lossy(&self.project), &lossy(path))),
        }
    }

    fn display(&self, path: &[u16]) -> Units {
        if self.project.is_empty() {
            return path.to_vec();
        }
        let root = resolve("/", &lossy(&self.project));
        let full = resolve("/", &lossy(path));
        match crate::secrets::inside(&root, &full) {
            Some(rel) if !rel.is_empty() && !rel.starts_with("..") => units(rel),
            _ => path.to_vec(),
        }
    }

    fn content_of(&self, path: &[u16]) -> Option<Units> {
        self.files.get(&self.resolve(path))?.content.clone()
    }

    fn has(&self, path: &[u16]) -> bool {
        self.files.contains_key(&self.resolve(path))
    }

    fn apply(&mut self, path: &[u16], edit: Edit, at: f64) {
        let key = self.resolve(path);
        let shown = self.display(&key);
        let prev = self.files.remove(&key);
        let known = prev.is_some();
        let mut f = prev.unwrap_or_default();
        let (added, removed) = diff::count_lines(&edit.hunks);
        for hunk in edit.hunks {
            let size = hunk.chars();
            let too_much = f.hunk_chars + size > MAX_HUNK_CHARS
                || self.hunk_chars + size > MAX_HUNK_CHARS_TOTAL;
            if f.truncated || too_much {
                f.truncated = true;
                continue;
            }
            f.hunks.push(hunk);
            f.hunk_chars += size;
            self.hunk_chars += size;
        }
        self.known -= f.content.as_ref().map_or(0, Vec::len);
        let next = match edit.content {
            Content::Kept => f.content.take(),
            Content::Unknown => None,
            Content::Known(text) => Some(text),
        };
        f.content = next.filter(|t| {
            t.len() <= MAX_KNOWN_CONTENT && self.known + t.len() <= MAX_KNOWN_CONTENT_TOTAL
        });
        self.known += f.content.as_ref().map_or(0, Vec::len);
        self.seq += 1;
        let state = FileState {
            path: shown,
            added: f.added + added,
            removed: f.removed + removed,
            last_at: f.last_at.max(at),
            seq: self.seq,
            created: if known { f.created } else { edit.created },
            deleted: edit.deleted,
            replaced: f.replaced || edit.replaced,
            ..f
        };
        self.files.insert(key, state);
    }

    fn snapshot(&self, with_hunks: &dyn Fn(usize) -> bool) -> Snapshot {
        let mut all: Vec<&FileState> = self.files.values().collect();
        all.sort_by(|a, b| b.last_at.total_cmp(&a.last_at).then(b.seq.cmp(&a.seq)));
        let sum = |of: fn(&FileState) -> usize| all.iter().map(|f| of(f)).sum::<usize>() as f64;
        Snapshot {
            added: sum(|f| f.added),
            removed: sum(|f| f.removed),
            truncated: all.len() > MAX_FILES,
            files: (0..)
                .zip(all)
                .take(MAX_FILES)
                .map(|(i, f)| f.json(with_hunks(i)))
                .collect(),
        }
    }
}

impl FileState {
    fn json(&self, with_hunks: bool) -> Object {
        let hunks = if with_hunks { &self.hunks[..] } else { &[] };
        let mut o = object([
            ("path", Json::Str(self.path.clone())),
            ("added", Json::Num(self.added as f64)),
            ("removed", Json::Num(self.removed as f64)),
            ("lastAt", Json::Num(self.last_at)),
            ("hunks", Json::Arr(hunks.iter().map(Hunk::json).collect())),
        ]);
        let flags = [
            ("created", self.created),
            ("deleted", self.deleted),
            ("replaced", self.replaced),
            ("truncated", self.truncated),
        ];
        for (key, _) in flags.into_iter().filter(|(_, set)| *set) {
            put(&mut o, key, Json::Bool(true));
        }
        o
    }
}

/// `ChangesSnapshot`: newest first.
pub struct Snapshot {
    pub files: Vec<Object>,
    pub added: f64,
    pub removed: f64,
    pub truncated: bool,
}

impl Snapshot {
    /// `SessionChanges`, for a session of that CLI.
    pub fn list(shot: Option<&Snapshot>, cli: Json) -> Json {
        let listed = |f: &Object| {
            let keys = ["path", "added", "removed", "lastAt"];
            let mut o = Object::default();
            for key in keys {
                put(&mut o, key, field(f, key).cloned().unwrap_or(Json::Null));
            }
            Json::Obj(o)
        };
        let files = shot.map_or_else(Vec::new, |s| s.files.iter().map(listed).collect());
        let total = object([
            ("added", Json::Num(shot.map_or(0.0, |s| s.added))),
            ("removed", Json::Num(shot.map_or(0.0, |s| s.removed))),
        ]);
        let mut o = object([
            ("files", Json::Arr(files)),
            ("total", Json::Obj(total)),
            ("cli", cli),
        ]);
        if shot.is_some_and(|s| s.truncated) {
            put(&mut o, "truncated", Json::Bool(true));
        }
        Json::Obj(o)
    }
}

/// Every text of `"<key>"\s*:\s*"([^"]+)"` in a line.
fn values<'a>(line: &'a [u16], key: &'a str) -> impl Iterator<Item = &'a [u16]> {
    let quoted = format!("\"{key}\"");
    let mut from = 0;
    std::iter::from_fn(move || loop {
        let at = find(line, &quoted, from)?;
        from = at + 1;
        let skip = |t: &'a [u16]| {
            let end = t.iter().position(|u| !is_space(*u)).unwrap_or(t.len());
            &t[end..]
        };
        let rest = skip(&line[at + quoted.len()..]);
        let Some(value) = after(rest, ":").and_then(|r| after(skip(r), "\"")) else {
            continue;
        };
        let Some(end) = value.iter().position(|u| *u == 0x22).filter(|end| *end > 0) else {
            continue;
        };
        from = line.len() - value.len() + end + 1;
        return Some(&value[..end]);
    })
}

fn mentions<T>(line: &[u16], key: &str, pending: &HashMap<Units, T>) -> bool {
    !pending.is_empty() && values(line, key).any(|id| pending.contains_key(id))
}

// ---- Claude ----------------------------------------------------------------------

const EDIT_TOOLS: [&str; 4] = ["Edit", "MultiEdit", "Write", "NotebookEdit"];

fn is_edit_tool(name: &[u16]) -> bool {
    EDIT_TOOLS.iter().any(|t| units(t) == name)
}

/// `text` with `from` replaced by `to` (all of them, or the first); none when `from` is not there.
fn replaced(text: Option<Units>, from: &[u16], to: &[u16], all: bool) -> Option<Units> {
    let text = text.filter(|_| !from.is_empty())?;
    let (bytes, part) = (Bytes::of(&text), Bytes::of(from));
    let mut next = Some(bytes.find(&part, 0)?);
    let (mut out, mut at) = (Units::new(), 0);
    while let Some(found) = next {
        out.extend_from_slice(&text[at..found]);
        out.extend_from_slice(to);
        at = found + from.len();
        next = if all { bytes.find(&part, at) } else { None };
    }
    out.extend_from_slice(&text[at..]);
    Some(out)
}

struct Claude {
    pending: HashMap<Units, (Units, Object)>,
    changes: ChangeSet,
}

impl Claude {
    fn wants(&self, line: &[u16]) -> bool {
        values(line, "name").any(is_edit_tool) || mentions(line, "tool_use_id", &self.pending)
    }

    fn consume(&mut self, record: &Object, at: f64) {
        let content = rec(record, "message").and_then(|m| items(m, "content"));
        let Some(content) = content.filter(|_| !is_true(record, "isSidechain")) else {
            return;
        };
        let blocks = content.iter().filter_map(obj);
        if says(record, "type", "assistant") {
            for b in blocks.filter(|b| says(b, "type", "tool_use")) {
                let input = rec(b, "input").filter(|_| is_edit_tool(str(b, "name")));
                if let Some(input) = input {
                    let call = (str(b, "name").to_vec(), input.clone());
                    self.pending.insert(str(b, "id").to_vec(), call);
                }
            }
        } else if says(record, "type", "user") {
            let results: Vec<&Object> = blocks.filter(|b| says(b, "type", "tool_result")).collect();
            // The record's own result belongs to its tool result only when there is just one.
            let cli = rec(record, "toolUseResult").filter(|_| results.len() == 1);
            for result in results {
                let call = self.pending.remove(str(result, "tool_use_id"));
                if let Some((name, input)) = call.filter(|_| !is_true(result, "is_error")) {
                    self.edit(&lossy(&name), &input, cli, at);
                }
            }
        }
    }

    fn edit(&mut self, name: &str, input: &Object, cli: Option<&Object>, at: f64) {
        let patch = diff::hunks_from(cli.and_then(|c| field(c, "structuredPatch")));
        let patch = patch.filter(|p| !p.is_empty());
        let key = if name == "NotebookEdit" {
            "notebook_path"
        } else {
            "file_path"
        };
        let path = str(input, key);
        if path.is_empty() {
            return;
        }
        let edit = match name {
            "Write" => self.write(path, str(input, "content"), cli, patch),
            "NotebookEdit" => notebook(input),
            _ => self.pieces(path, name, input, cli, patch),
        };
        self.changes.apply(path, edit, at);
    }

    fn pieces(
        &self,
        path: &[u16],
        name: &str,
        input: &Object,
        cli: Option<&Object>,
        patch: Option<Vec<Hunk>>,
    ) -> Edit {
        let edits: Vec<&Object> = match name {
            "Edit" => vec![input],
            _ => {
                let all = items(input, "edits").unwrap_or_default();
                all.iter().filter_map(obj).collect()
            }
        };
        let original = cli.and_then(|c| string(c, "originalFile")).cloned();
        let mut content = original.or_else(|| self.changes.content_of(path));
        for e in &edits {
            let all = is_true(e, "replace_all");
            content = replaced(content, str(e, "old_string"), str(e, "new_string"), all);
        }
        let (mut hunks, mut rewritten) = (patch.unwrap_or_default(), false);
        if hunks.is_empty() {
            for e in &edits {
                let (before, after) = (str(e, "old_string"), str(e, "new_string"));
                let snippet = diff::snippet_hunks(before, after);
                rewritten |= snippet.is_none();
                hunks.extend(snippet.unwrap_or_else(|| diff::rewrite_hunks(before, after, false)));
            }
        }
        Edit {
            hunks,
            replaced: rewritten,
            content: content.into(),
            ..Edit::default()
        }
    }

    fn write(
        &self,
        path: &[u16],
        text: &[u16],
        cli: Option<&Object>,
        patch: Option<Vec<Hunk>>,
    ) -> Edit {
        let edit = |hunks, created, replaced| Edit {
            hunks,
            created,
            replaced,
            deleted: false,
            content: Content::Known(text.to_vec()),
        };
        if let Some(patch) = patch {
            return edit(patch, false, false);
        }
        let original = || cli.and_then(|c| string(c, "originalFile")).cloned();
        if let Some(before) = self.changes.content_of(path).or_else(original) {
            return match diff::content_hunks(&before, text) {
                Some(hunks) => edit(hunks, false, false),
                None => edit(diff::rewrite_hunks(&before, text, true), false, true),
            };
        }
        if cli.is_some_and(|c| says(c, "type", "update")) {
            return edit(Vec::new(), false, false);
        }
        let seen = self.changes.has(path);
        edit(diff::all_added(text), !seen, seen)
    }
}

fn notebook(input: &Object) -> Edit {
    let mode = crate::chat::or(str(input, "edit_mode"), "replace");
    let added = match mode == units("delete") {
        true => Vec::new(),
        false => diff::all_added(str(input, "new_source")),
    };
    let nowhere = |h| Hunk {
        new_start: 0.0,
        ..h
    };
    Edit {
        hunks: added.into_iter().map(nowhere).collect(),
        replaced: mode == units("replace"),
        content: Content::Unknown,
        ..Edit::default()
    }
}

// ---- Codex -----------------------------------------------------------------------

struct Codex {
    pending: HashMap<Units, Units>,
    saw_file_change: bool,
    from_items: ChangeSet,
    from_patches: ChangeSet,
}

impl Codex {
    fn wants(&self, line: &[u16]) -> bool {
        contains(line, "\"FileChange\"")
            || contains(line, "apply_patch")
            || mentions(line, "call_id", &self.pending)
    }

    fn consume(&mut self, record: &Object, at: f64) {
        let Some(p) = rec(record, "payload") else {
            return;
        };
        let item = rec(p, "item").filter(|item| {
            says(record, "type", "event_msg")
                && says(p, "type", "item_completed")
                && says(item, "type", "FileChange")
        });
        if let Some(item) = item {
            self.saw_file_change = true;
            let done = says(item, "status", "completed");
            for (path, change) in rec(item, "changes")
                .filter(|_| done)
                .into_iter()
                .flat_map(Object::iter)
            {
                if let Some(change) = obj(change) {
                    self.file_change(&path, change, at);
                }
            }
        } else if says(record, "type", "response_item") {
            self.response(p, at);
        }
    }

    fn response(&mut self, p: &Object, at: f64) {
        let id = str(p, "call_id").to_vec();
        let is = |kind| says(p, "type", kind);
        if is("custom_tool_call") && says(p, "name", "apply_patch") {
            self.pending.insert(id, str(p, "input").to_vec());
        } else if is("function_call") {
            let args = parse_args(field(p, "arguments"));
            if let Some(patch) = shell_patch(args.as_ref()) {
                self.pending.insert(id, patch);
            }
        } else if is("custom_tool_call_output") || is("function_call_output") {
            let patch = self.pending.remove(&id);
            let Some(patch) = patch.filter(|_| !tool_output(field(p, "output")).1) else {
                return;
            };
            for PatchOp {
                op,
                path,
                moved,
                hunks,
            } in diff::apply_patch(&patch)
            {
                let target = if moved.is_empty() { path } else { moved };
                let edit = Edit {
                    hunks,
                    created: op == Op::Add,
                    deleted: op == Op::Delete,
                    replaced: false,
                    content: Content::Unknown,
                };
                self.from_patches.apply(&target, edit, at);
            }
        }
    }

    fn file_change(&mut self, path: &[u16], change: &Object, at: f64) {
        let is = |kind| says(change, "type", kind);
        let content = str(change, "content");
        let (path, edit) = if is("add") {
            let edit = Edit {
                hunks: diff::all_added(content),
                created: true,
                content: Content::Known(content.to_vec()),
                ..Edit::default()
            };
            (path, edit)
        } else if is("delete") {
            let edit = Edit {
                hunks: diff::all_removed(content),
                deleted: true,
                content: Content::Unknown,
                ..Edit::default()
            };
            (path, edit)
        } else if is("update") {
            let edit = Edit {
                hunks: diff::unified_hunks(str(change, "unified_diff")),
                content: Content::Unknown,
                ..Edit::default()
            };
            let moved = str(change, "move_path");
            (if moved.is_empty() { path } else { moved }, edit)
        } else {
            return;
        };
        self.from_items.apply(path, edit, at);
    }
}

// ---- The tally -------------------------------------------------------------------

enum Scanner {
    Claude(Box<Claude>),
    Codex(Box<Codex>),
}

impl Scanner {
    fn new(cli: Cli, project: &[u16]) -> Self {
        match cli {
            Cli::Claude => Scanner::Claude(Box::new(Claude {
                pending: HashMap::new(),
                changes: ChangeSet::new(project),
            })),
            Cli::Codex => Scanner::Codex(Box::new(Codex {
                pending: HashMap::new(),
                saw_file_change: false,
                from_items: ChangeSet::new(project),
                from_patches: ChangeSet::new(project),
            })),
        }
    }

    fn wants(&self, line: &[u16]) -> bool {
        match self {
            Scanner::Claude(s) => s.wants(line),
            Scanner::Codex(s) => s.wants(line),
        }
    }

    fn consume(&mut self, record: &Object, at: f64) {
        match self {
            Scanner::Claude(s) => s.consume(record, at),
            Scanner::Codex(s) => s.consume(record, at),
        }
    }
}

/// What a session edited, as far as its transcript was read.
pub struct Tally {
    cli: Cli,
    project: Units,
    read: jsonl::Read,
    last_at: f64,
    scanner: Scanner,
}

impl Tally {
    pub fn new(cli: Cli, project: &[u16]) -> Self {
        Tally {
            cli,
            project: project.to_vec(),
            read: jsonl::Read::default(),
            last_at: 0.0,
            scanner: Scanner::new(cli, project),
        }
    }

    /// Reads what was added to the transcript, or all of it when it is another file now; the snapshot
    /// holds the hunks of the files asked for.
    pub fn update(
        &mut self,
        path: &Path,
        with_hunks: &dyn Fn(usize) -> bool,
    ) -> io::Result<Snapshot> {
        let file = jsonl::open(path)?;
        if !self.read.still(&file)? {
            *self = Tally::new(self.cli, &self.project);
        }
        let Tally {
            read,
            last_at,
            scanner,
            ..
        } = self;
        read.on(&file, CHUNK, |line, _| {
            let line = jsonl::decode(line);
            if is_blank(&line) || !scanner.wants(&line) {
                return;
            }
            let Some(record) = liteplus_jsjson::parse(&line) else {
                return;
            };
            *last_at = time_of(&record).unwrap_or(*last_at);
            if let Some(record) = obj(&record) {
                scanner.consume(record, *last_at);
            }
        })?;
        Ok(match &self.scanner {
            Scanner::Claude(s) => s.changes.snapshot(with_hunks),
            Scanner::Codex(s) if s.saw_file_change => s.from_items.snapshot(with_hunks),
            Scanner::Codex(s) => s.from_patches.snapshot(with_hunks),
        })
    }
}
