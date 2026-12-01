//! `server/chat/{chatEntries,claudeTranscript,codexTranscript}.ts`: what a transcript's records show in the
//! phone's Chat. A draft is an entry before the pager gives it its key and its time.
use liteplus_jsjson::{parse, stringify, units, Json, Object, Units};

use crate::proceed_request::strip_codex_memory_citation;
use crate::secrets::{claude_calls, Call};
use crate::text16::{
    after, between, contains, date, field, is_blank, is_space, is_true, is_word, items, obj,
    object, put, rec, says, str, string, text, trim, trim_start,
};

pub const TEXT_CAP: usize = 16 * 1024;
/// The most of an answer a reader may ask for.
pub const ASSISTANT_TEXT_CAP_MAX: usize = 20_000;
const TOOL_INPUT_CAP: usize = 2 * 1024;
const EDIT_INPUT_CAP: usize = 64 * 1024;
const QUESTION_INPUT_CAP: usize = 16 * 1024;
const TOOL_OUTPUT_CAP: usize = 4 * 1024;
const NAME_CAP: usize = 256;
const TODO_ITEMS_CAP: usize = 100;
const EDIT_TOOLS: [&str; 5] = ["Edit", "Write", "MultiEdit", "NotebookEdit", "apply_patch"];
const QUESTION_TOOLS: [&str; 3] = [
    "AskUserQuestion",
    "request_user_input",
    "request_user_input_async",
];

// ---- What both CLIs' records share -----------------------------------------------

/// `cut`: never between the halves of a pair; whether it cut.
pub fn cut(t: &[u16], max: usize) -> (&[u16], bool) {
    if t.len() <= max {
        return (t, false);
    }
    let high = (0xD800..=0xDBFF).contains(&t[max - 1]);
    (&t[..max - usize::from(high)], true)
}

pub fn cap_name(t: &[u16]) -> Units {
    cut(t, NAME_CAP).0.to_vec()
}

/// `text || other`.
pub fn or(t: &[u16], other: &str) -> Units {
    match t.is_empty() {
        true => units(other),
        false => t.to_vec(),
    }
}

fn capped(o: &mut Object, t: &[u16], max: usize) {
    let (t, truncated) = cut(t, max);
    put(o, "text", Json::Str(t.to_vec()));
    if truncated {
        put(o, "truncated", Json::Bool(true));
    }
}

fn capped_text(t: &[u16]) -> Json {
    Json::Str(cut(t, TEXT_CAP).0.to_vec())
}

fn draft(kind: &str) -> Object {
    object([("kind", text(kind))])
}

fn spoken(kind: &str, t: &[u16], max: usize) -> Object {
    let mut o = draft(kind);
    capped(&mut o, t, max);
    o
}

fn system(kind: &str, label: &[u16], said: Option<&[u16]>) -> Object {
    let mut o = object([("kind", text("system")), ("system", text(kind))]);
    if !label.is_empty() {
        put(&mut o, "label", Json::Str(cap_name(label)));
    }
    if let Some(said) = said {
        capped(&mut o, said, TEXT_CAP);
    }
    o
}

/// `withStringsCut`.
fn strings_cut(value: &Json, limit: usize, depth: usize) -> Json {
    match value {
        Json::Str(t) => Json::Str(cut(t, limit).0.to_vec()),
        _ if depth > 20 => value.clone(),
        Json::Arr(a) => Json::Arr(a.iter().map(|v| strings_cut(v, limit, depth + 1)).collect()),
        Json::Obj(o) => {
            let mut out = Object::default();
            for (k, v) in o.iter() {
                out.set(k, strings_cut(v, limit, depth + 1));
            }
            Json::Obj(out)
        }
        _ => value.clone(),
    }
}

/// `capInput`: whether it was cut.
pub fn cap_input(value: &Json, max: usize) -> (Json, bool) {
    if stringify(value).len() <= max {
        return (value.clone(), false);
    }
    let mut limit = max / 2;
    while limit >= 64 {
        let smaller = strings_cut(value, limit, 0);
        if stringify(&smaller).len() <= max {
            return (smaller, true);
        }
        limit /= 2;
    }
    let raw = match value {
        Json::Str(t) => t.clone(),
        value => stringify(value),
    };
    (Json::Str(cut(&raw, max).0.to_vec()), true)
}

fn tool_use(id: &[u16], name: &[u16], input: Option<&Json>) -> Object {
    let is_one_of = |names: &[&str]| names.iter().any(|n| units(n) == name);
    let max = if is_one_of(&EDIT_TOOLS) {
        EDIT_INPUT_CAP
    } else if is_one_of(&QUESTION_TOOLS) {
        QUESTION_INPUT_CAP
    } else {
        TOOL_INPUT_CAP
    };
    let mut o = draft("tool_use");
    put(&mut o, "id", Json::Str(cap_name(id)));
    put(&mut o, "name", Json::Str(cap_name(name)));
    if let Some(input) = input {
        let (input, truncated) = cap_input(input, max);
        put(&mut o, "input", input);
        if truncated {
            put(&mut o, "inputTruncated", Json::Bool(true));
        }
    }
    o
}

fn tool_result(id: &[u16], output: &[u16], is_error: bool) -> Object {
    let (output, truncated) = cut(output, TOOL_OUTPUT_CAP);
    object([
        ("kind", text("tool_result")),
        ("toolUseId", Json::Str(cap_name(id))),
        ("isError", Json::Bool(is_error)),
        ("output", Json::Str(output.to_vec())),
        ("truncated", Json::Bool(truncated)),
    ])
}

fn todo(id: &[u16], list: Option<&[Json]>, key: &str) -> Object {
    let listed = list.unwrap_or_default().iter();
    // An array in the list counts as an item with no text.
    let none = Object::default();
    let items = listed.filter_map(|t| match t {
        Json::Obj(t) => Some(t),
        Json::Arr(_) => Some(&none),
        _ => None,
    });
    let items = items.take(TODO_ITEMS_CAP).map(|t| {
        let status = cap_name(str(t, "status"));
        let status = or(&status, "pending");
        Json::Obj(object([
            ("text", capped_text(str(t, key))),
            ("status", Json::Str(status)),
        ]))
    });
    let items = Json::Arr(items.collect());
    object([
        ("kind", text("todo")),
        ("id", Json::Str(cap_name(id))),
        ("items", items),
    ])
}

fn subagent(id: &[u16], about: &[u16], kind: &[u16], prompt: &[u16], background: bool) -> Object {
    let mut o = draft("subagent");
    put(&mut o, "id", Json::Str(cap_name(id)));
    put(&mut o, "description", Json::Str(cap_name(about)));
    if !kind.is_empty() {
        put(&mut o, "agentType", Json::Str(cap_name(kind)));
    }
    let (prompt, truncated) = cut(prompt, TEXT_CAP);
    put(&mut o, "prompt", Json::Str(prompt.to_vec()));
    if background {
        put(&mut o, "background", Json::Bool(true));
    }
    if truncated {
        put(&mut o, "truncated", Json::Bool(true));
    }
    o
}

/// `foldCommandOutput`: a command's printed output, its own record, joins the command before it.
pub fn fold_command_output(entries: Vec<Object>) -> Vec<Object> {
    let mut out: Vec<Object> = Vec::new();
    for entry in entries {
        let is_command = says(&entry, "kind", "command");
        if !is_command || !str(&entry, "name").is_empty() {
            out.push(entry);
            continue;
        }
        let output = field(&entry, "output").cloned();
        if let Some(before) = out.last_mut().filter(|p| {
            says(p, "kind", "command") && !str(p, "name").is_empty() && field(p, "output").is_none()
        }) {
            if let Some(output) = output {
                put(before, "output", output);
            }
            continue;
        }
        let Some(output) = output else { continue };
        let mut notice = object([
            ("kind", text("system")),
            ("system", text("info")),
            ("label", text("command output")),
            ("text", output),
        ]);
        for key in ["key", "timestamp"] {
            if let Some(v) = field(&entry, key) {
                put(&mut notice, key, v.clone());
            }
        }
        out.push(notice);
    }
    out
}

// ---- Claude ----------------------------------------------------------------------

/// `lastSegment`.
fn last_segment(path: &[u16]) -> &[u16] {
    let slash = |u: &u16| matches!(*u, 0x2F | 0x5C);
    let end = path.iter().rposition(|u| !slash(u)).map_or(0, |i| i + 1);
    let last = path[..end].rsplit(slash).next().unwrap_or_default();
    match last.is_empty() {
        true => path,
        false => last,
    }
}

/// `commandOutput`.
fn command_output(t: &[u16]) -> Option<Json> {
    let out = between(t, "<local-command-stdout>", "</local-command-stdout>")
        .or_else(|| between(t, "<local-command-stderr>", "</local-command-stderr>"));
    let out = trim(out?);
    (!out.is_empty()).then(|| capped_text(out))
}

/// `RE_TASK_STATUS`.
fn task_status(t: &[u16]) -> Option<&[u16]> {
    let mut from = 0;
    while let Some(at) = crate::text16::find(t, "<status>", from) {
        let rest = &t[at + 8..];
        let end = rest.iter().position(|u| *u == 0x3C)?;
        if after(&rest[end..], "</status>").is_some() {
            return Some(&rest[..end]);
        }
        from = at + 1;
    }
    None
}

/// `RE_SKILL_BODY`.
fn skill_body(t: &[u16]) -> Option<&[u16]> {
    let path = trim_start(after(trim_start(t), "Base directory for this skill:")?);
    let end = path.iter().position(|u| is_space(*u)).unwrap_or(path.len());
    (end > 0).then(|| &path[..end])
}

/// `userText`: a prompt, or the harness text it really is.
fn user_text(t: &[u16], is_meta: bool) -> Option<Object> {
    let start = trim_start(t);
    if start.is_empty() || after(start, "<local-command-caveat>").is_some() {
        return None;
    }
    if after(start, "[Request interrupted by user").is_some() {
        return Some(system("cancelled", &[], None));
    }
    let name = between(t, "<command-name>", "</command-name>").map(trim);
    if let Some(name) = name.filter(|n| !n.is_empty()) {
        let mut o = draft("command");
        put(&mut o, "name", Json::Str(cap_name(name)));
        let args = between(t, "<command-args>", "</command-args>").map(trim);
        if let Some(args) = args.filter(|a| !a.is_empty()) {
            put(&mut o, "args", capped_text(args));
        }
        if let Some(output) = command_output(t) {
            put(&mut o, "output", output);
        }
        return Some(o);
    }
    if between(t, "<local-command-stdout>", "</local-command-stdout>").is_some()
        || between(t, "<local-command-stderr>", "</local-command-stderr>").is_some()
    {
        let mut o = object([("kind", text("command")), ("name", text(""))]);
        put(&mut o, "output", command_output(t)?);
        return Some(o);
    }
    if after(start, "<task-notification>").is_some() {
        let status = trim(task_status(t).unwrap_or_default());
        return Some(system(
            "notification",
            &or(status, "background task"),
            Some(t),
        ));
    }
    if after(start, "<system-reminder>").is_some() {
        return Some(system("context", &units("system reminder"), Some(t)));
    }
    if let Some(skill) = skill_body(t) {
        return Some(system("context", last_segment(skill), Some(t)));
    }
    Some(match is_meta {
        true => system("context", &units("harness"), Some(t)),
        false => spoken("user", t, TEXT_CAP),
    })
}

/// `toolResultText`.
fn result_text(content: Option<&Json>) -> Units {
    match content {
        Some(Json::Str(t)) => t.clone(),
        Some(Json::Arr(blocks)) => {
            let lines = blocks.iter().map(|b| {
                let o = obj(b);
                match o
                    .filter(|o| says(o, "type", "text"))
                    .and_then(|o| string(o, "text"))
                {
                    Some(t) => t.clone(),
                    None => {
                        let kind = cap_name(o.map_or(&[], |o| str(o, "type")));
                        [&[0x5B], &or(&kind, "block")[..], &[0x5D]].concat()
                    }
                }
            });
            lines.collect::<Vec<Units>>().join(&0x0A)
        }
        None | Some(Json::Null) => Units::new(),
        Some(other) => stringify(other),
    }
}

fn claude_tool_use(block: &Object) -> Object {
    let (id, name) = (str(block, "id"), or(str(block, "name"), "tool"));
    let input = field(block, "input");
    if let Some(o) = input.and_then(obj) {
        if name == units("TodoWrite") {
            return todo(id, items(o, "todos"), "content");
        }
        if name == units("Agent") || name == units("Task") {
            return subagent(
                id,
                str(o, "description"),
                str(o, "subagent_type"),
                str(o, "prompt"),
                is_true(o, "run_in_background"),
            );
        }
    }
    tool_use(id, &name, input)
}

fn claude_assistant(record: &Object, content: Option<&Json>, max: usize) -> Vec<Object> {
    if is_true(record, "isApiErrorMessage") {
        let said = match content {
            Some(Json::Str(t)) => t.clone(),
            Some(Json::Arr(a)) => {
                let texts = a.iter().filter_map(obj).map(|b| str(b, "text"));
                texts.collect::<Vec<&[u16]>>().join(&0x0A)
            }
            _ => Units::new(),
        };
        let error = || system("info", &units("API error"), Some(&said));
        return (!is_blank(&said)).then(error).into_iter().collect();
    }
    let blocks = match content {
        Some(Json::Str(t)) if !is_blank(t) => return vec![spoken("assistant", t, max)],
        Some(Json::Arr(a)) => a,
        _ => return Vec::new(),
    };
    let mut took = field(record, "thinkingDurationMs").filter(|d| matches!(d, Json::Num(_)));
    let mut out = Vec::new();
    for block in blocks.iter().filter_map(obj) {
        if says(block, "type", "text") && !is_blank(str(block, "text")) {
            out.push(spoken("assistant", str(block, "text"), max));
        } else if says(block, "type", "thinking") || says(block, "type", "redacted_thinking") {
            let mut o = draft("thinking");
            put(
                &mut o,
                "length",
                Json::Num(str(block, "thinking").len() as f64),
            );
            if let Some(took) = took.take() {
                put(&mut o, "durationMs", took.clone());
            }
            out.push(o);
        } else if says(block, "type", "tool_use") {
            out.push(claude_tool_use(block));
        }
    }
    out
}

fn claude_user(record: &Object, content: Option<&Json>) -> Vec<Object> {
    let is_meta = is_true(record, "isMeta");
    if is_true(record, "isCompactSummary") {
        let said = result_text(content);
        return vec![system("context", &units("compact summary"), Some(&said))];
    }
    let blocks = match content {
        Some(Json::Str(t)) => return user_text(t, is_meta).into_iter().collect(),
        Some(Json::Arr(a)) => a,
        _ => return Vec::new(),
    };
    let mut out = Vec::new();
    let mut images = 0.0;
    for block in blocks.iter().filter_map(obj) {
        if says(block, "type", "tool_result") {
            let said = result_text(field(block, "content"));
            let is_error = is_true(block, "is_error");
            out.push(tool_result(str(block, "tool_use_id"), &said, is_error));
        } else if says(block, "type", "text") {
            out.extend(user_text(str(block, "text"), is_meta));
        } else if says(block, "type", "image") {
            images += 1.0;
        }
    }
    if images > 0.0 {
        if !out.iter().any(|e| says(e, "kind", "user")) {
            out.push(spoken("user", &[], TEXT_CAP));
        }
        if let Some(said) = out.iter_mut().find(|e| says(e, "kind", "user")) {
            put(said, "images", Json::Num(images));
        }
    }
    out
}

fn claude_system(record: &Object) -> Option<Object> {
    let said = str(record, "content");
    match crate::text16::lossy(string(record, "subtype")?).as_str() {
        "compact_boundary" => {
            let trigger = rec(record, "compactMetadata").map_or(&[][..], |m| str(m, "trigger"));
            Some(system("compacted", trigger, None))
        }
        "local_command" => user_text(said, false).filter(|e| !says(e, "kind", "user")),
        "informational" if !is_blank(said) => {
            Some(system("info", str(record, "level"), Some(said)))
        }
        _ => None,
    }
}

/// `claudeRecordEntries`.
fn claude_entries(record: &Json, max: usize) -> Vec<Object> {
    let Some(record) = obj(record).filter(|r| !is_true(r, "isSidechain")) else {
        return Vec::new();
    };
    let given = |v: &&Json| **v != Json::Null;
    let content = rec(record, "message")
        .and_then(|m| field(m, "content"))
        .filter(given)
        .or_else(|| field(record, "content"));
    if says(record, "type", "assistant") {
        claude_assistant(record, content, max)
    } else if says(record, "type", "user") {
        claude_user(record, content)
    } else if says(record, "type", "system") {
        claude_system(record).into_iter().collect()
    } else {
        Vec::new()
    }
}

// ---- Codex -----------------------------------------------------------------------

/// Not a word character next (`\b` after one).
fn ends_a_word(t: &[u16]) -> bool {
    !t.first().is_some_and(|u| is_word(*u))
}

/// `contextLabel`.
fn context_label(t: &[u16]) -> Option<Units> {
    let start = trim_start(t);
    let heading = after(start, "#").and_then(|r| after(trim_start(r), "AGENTS.md"));
    if heading.is_some_and(ends_a_word) {
        return Some(units("AGENTS.md"));
    }
    let tag = after(start, "<")?;
    let first = u8::try_from(*tag.first()?).ok()?;
    let end = tag.iter().position(|u| !is_word(*u) && *u != 0x2D)?;
    let closed = is_space(tag[end]) || tag[end] == 0x3E;
    (first.is_ascii_alphabetic() && closed).then(|| tag[..end].to_vec())
}

/// `RE_IMAGE_WRAPPER`.
fn image_wrapper(t: &[u16]) -> bool {
    let Some(tag) = after(trim(t), "<") else {
        return false;
    };
    let Some(rest) = after(after(tag, "/").unwrap_or(tag), "image") else {
        return false;
    };
    let first = rest.iter().position(|u| *u == 0x3E);
    ends_a_word(rest) && first.is_some_and(|at| at + 1 == rest.len())
}

fn script_failed(t: &[u16]) -> bool {
    after(trim_start(t), "Script failed").is_some_and(ends_a_word)
}

fn codex_user(content: Option<&[Json]>) -> Vec<Object> {
    let mut out = Vec::new();
    let mut typed: Vec<&[u16]> = Vec::new();
    let mut images = 0.0;
    for block in content.unwrap_or_default().iter().filter_map(obj) {
        if says(block, "type", "input_image") {
            images += 1.0;
            continue;
        }
        let said = str(block, "text");
        if is_blank(said) || image_wrapper(said) {
            continue;
        }
        match context_label(said) {
            Some(label) => out.push(system("context", &label, Some(said))),
            None => typed.push(said),
        }
    }
    if !typed.is_empty() || images > 0.0 {
        let mut o = spoken("user", &typed.join(&0x0A), TEXT_CAP);
        if images > 0.0 {
            put(&mut o, "images", Json::Num(images));
        }
        out.push(o);
    }
    out
}

fn codex_assistant(content: Option<&[Json]>, max: usize) -> Option<Object> {
    let texts = content?.iter().filter_map(obj).map(|b| str(b, "text"));
    let said: Vec<&[u16]> = texts.filter(|t| !is_blank(t)).collect();
    let said = strip_codex_memory_citation(&said.join(&0x0A));
    (!is_blank(&said)).then(|| spoken("assistant", &said, max))
}

/// `parseArgs`.
pub fn parse_args(raw: Option<&Json>) -> Option<Json> {
    match raw {
        Some(Json::Str(t)) => parse(t).or_else(|| raw.cloned()),
        raw => raw.cloned(),
    }
}

/// `shellPatch`.
pub fn shell_patch(args: Option<&Json>) -> Option<Units> {
    match items(args.and_then(obj)?, "command")? {
        [Json::Str(run), Json::Str(patch), ..] if *run == units("apply_patch") => {
            Some(patch.clone())
        }
        _ => None,
    }
}

fn function_call(p: &Object) -> Object {
    let (id, name) = (str(p, "call_id"), or(str(p, "name"), "tool"));
    let args = parse_args(field(p, "arguments"));
    if let Some(o) = args.as_ref().and_then(obj) {
        if name == units("update_plan") {
            return todo(id, items(o, "plan"), "step");
        }
        if name == units("spawn_agent") {
            return subagent(id, str(o, "task_name"), &[], str(o, "message"), false);
        }
    }
    match shell_patch(args.as_ref()) {
        Some(patch) => tool_use(id, &units("apply_patch"), Some(&Json::Str(patch))),
        None => tool_use(id, &name, args.as_ref()),
    }
}

fn blocks_text(blocks: &[Json]) -> Units {
    let image = units("[image]");
    let texts = blocks.iter().filter_map(obj).map(|b| {
        match says(b, "type", "input_image") || says(b, "type", "image") {
            true => &image[..],
            false => str(b, "text"),
        }
    });
    texts.collect::<Vec<&[u16]>>().join(&0x0A)
}

/// `toolOutput`: its text, and whether it failed.
pub fn tool_output(output: Option<&Json>) -> (Units, bool) {
    match output {
        Some(Json::Arr(blocks)) => {
            let said = blocks_text(blocks);
            let failed = script_failed(&said);
            (said, failed)
        }
        Some(Json::Obj(o)) => {
            let said = match field(o, "content") {
                Some(Json::Str(t)) => t.clone(),
                Some(Json::Arr(blocks)) => blocks_text(blocks),
                _ => stringify(&Json::Obj(o.clone())),
            };
            (said, field(o, "success") == Some(&Json::Bool(false)))
        }
        Some(Json::Str(raw)) => {
            let parsed = raw.starts_with(&[0x7B]).then(|| parse(raw)).flatten();
            if let Some(o) = parsed.as_ref().and_then(obj) {
                if let (Some(said), Some(meta)) = (string(o, "output"), rec(o, "metadata")) {
                    let code = field(meta, "exit_code");
                    let failed = matches!(code, Some(Json::Num(n)) if *n != 0.0);
                    return (said.clone(), failed);
                }
            }
            (raw.clone(), script_failed(raw))
        }
        _ => (Units::new(), false),
    }
}

/// `str(p.call_id) || str(p.id)`.
fn shell_id(p: &Object) -> &[u16] {
    match str(p, "call_id") {
        [] => str(p, "id"),
        id => id,
    }
}

fn response_item(p: &Object, max: usize) -> Option<Object> {
    let id = str(p, "call_id");
    match crate::text16::lossy(string(p, "type")?).as_str() {
        "reasoning" => {
            let summary = items(p, "summary").unwrap_or_default().iter();
            let length: usize = summary.filter_map(obj).map(|s| str(s, "text").len()).sum();
            let mut o = draft("thinking");
            put(&mut o, "length", Json::Num(length as f64));
            Some(o)
        }
        "message" if says(p, "role", "assistant") => codex_assistant(items(p, "content"), max),
        "function_call" => Some(function_call(p)),
        "custom_tool_call" => {
            let input = Json::Str(str(p, "input").to_vec());
            Some(tool_use(id, &or(str(p, "name"), "tool"), Some(&input)))
        }
        "local_shell_call" => Some(tool_use(shell_id(p), &units("shell"), field(p, "action"))),
        "function_call_output" | "custom_tool_call_output" => {
            let (said, failed) = tool_output(field(p, "output"));
            Some(tool_result(id, &said, failed))
        }
        _ => None,
    }
}

/// The item of an `item_completed` FileChange.
fn file_change(p: &Object) -> Option<&Object> {
    let item = rec(p, "item").filter(|_| says(p, "type", "item_completed"))?;
    says(item, "type", "FileChange").then_some(item)
}

fn changes_of(item: &Object) -> Json {
    let changes = rec(item, "changes").cloned().unwrap_or_default();
    Json::Obj(object([("changes", Json::Obj(changes))]))
}

fn event_msg(p: &Object) -> Vec<Object> {
    if says(p, "type", "turn_aborted") {
        return vec![system("cancelled", &[], None)];
    }
    let Some(item) = file_change(p) else {
        return Vec::new();
    };
    let id = str(item, "id");
    let failed = !says(item, "status", "completed");
    let from = [
        ("stderr", failed),
        ("stdout", true),
        ("stderr", true),
        ("status", true),
    ];
    let output = from
        .into_iter()
        .filter(|(_, read)| *read)
        .map(|(key, _)| str(item, key))
        .find(|t| !t.is_empty());
    vec![
        tool_use(id, &units("apply_patch"), Some(&changes_of(item))),
        tool_result(id, output.unwrap_or_default(), failed),
    ]
}

/// `codexRecordEntries`; `offset` is where its line starts.
fn codex_entries(record: &Json, offset: u64, max: usize) -> Vec<Object> {
    let Some((record, p)) = obj(record).and_then(|r| Some((r, rec(r, "payload")?))) else {
        return Vec::new();
    };
    let kind = string(record, "type").map(|t| crate::text16::lossy(t));
    match kind.as_deref() {
        Some("response_item") if says(p, "type", "message") && says(p, "role", "user") => {
            codex_user(items(p, "content"))
        }
        Some("response_item") => response_item(p, max).into_iter().collect(),
        Some("event_msg") => event_msg(p),
        Some("turn_context") => {
            let parts = [str(p, "model"), str(p, "effort")];
            let parts: Vec<&[u16]> = parts.into_iter().filter(|t| !t.is_empty()).collect();
            let label = parts.join(&units(" · ")[..]);
            let model = || system("model", &label, None);
            (!label.is_empty()).then(model).into_iter().collect()
        }
        Some("compacted") => vec![system("compacted", &[], None)],
        Some("session_meta") if offset > 0 => vec![system("resumed", &[], None)],
        _ => Vec::new(),
    }
}

/// `codexRecordCalls`.
fn codex_calls(record: &Json) -> Vec<Call> {
    let Some((record, p)) = obj(record).and_then(|r| Some((r, rec(r, "payload")?))) else {
        return Vec::new();
    };
    if says(record, "type", "event_msg") {
        let call = file_change(p).map(|item| Call {
            id: cap_name(str(item, "id")),
            name: units("apply_patch"),
            input: Some(changes_of(item)),
        });
        return call.into_iter().collect();
    }
    if !says(record, "type", "response_item") {
        return Vec::new();
    }
    let (id, name) = (str(p, "call_id"), or(str(p, "name"), "tool"));
    let kind = string(p, "type").map(|t| crate::text16::lossy(t));
    let (id, name, input) = match kind.as_deref() {
        Some("function_call") => {
            let args = parse_args(field(p, "arguments"));
            match shell_patch(args.as_ref()) {
                Some(patch) => (id, units("apply_patch"), Some(Json::Str(patch))),
                None => (id, name, args),
            }
        }
        Some("custom_tool_call") => (id, name, Some(Json::Str(str(p, "input").to_vec()))),
        Some("local_shell_call") => (shell_id(p), units("shell"), field(p, "action").cloned()),
        _ => return Vec::new(),
    };
    vec![Call {
        id: cap_name(id),
        name,
        input,
    }]
}

// ---- A CLI's records -------------------------------------------------------------

/// `LineReader`: how one CLI's records become entries.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Cli {
    Claude,
    Codex,
}

impl Cli {
    pub fn name(self) -> &'static str {
        match self {
            Cli::Claude => "claude",
            Cli::Codex => "codex",
        }
    }

    pub fn entries(self, record: &Json, offset: u64, assistant_cap: usize) -> Vec<Object> {
        match self {
            Cli::Claude => claude_entries(record, assistant_cap),
            Cli::Codex => codex_entries(record, offset, assistant_cap),
        }
    }

    pub fn calls(self, record: &Json) -> Vec<Call> {
        match self {
            Cli::Claude => claude_calls(record),
            Cli::Codex => codex_calls(record),
        }
    }
}

/// A record's own time.
pub fn time_of(record: &Json) -> Option<f64> {
    obj(record)
        .and_then(|r| string(r, "timestamp"))
        .and_then(|t| date(t))
}

/// Could this line hold a tool call of Claude's?
pub fn may_hold_a_call(line: &[u16]) -> bool {
    contains(line, "\"tool_use\"")
}
