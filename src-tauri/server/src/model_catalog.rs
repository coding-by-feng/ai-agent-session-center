//! `claudeModelCatalog.ts` and `codexModelCatalog.ts` without the processes: what each CLI's answer means, the
//! rows the dashboard gets, and the catalog's shape. The app runs the probes and keeps the cache.
use liteplus_jsjson::{units, Json, Object};

/// `CLAUDE_MODEL_CACHE_TTL_MS` and `CLAUDE_MODEL_QUERY_TIMEOUT_MS`.
pub const CLAUDE_TTL_MS: f64 = 30.0 * 60.0 * 1000.0;
pub const CLAUDE_TIMEOUT_MS: u64 = 15_000;
/// `CODEX_MODEL_CACHE_TTL_MS` and `CODEX_MODEL_QUERY_TIMEOUT_MS`.
pub const CODEX_TTL_MS: f64 = 5.0 * 60.0 * 1000.0;
pub const CODEX_TIMEOUT_MS: u64 = 8_000;

/// `CLAUDE_PROBE_ARGS`: no settings, hooks, MCP or session file, so the probe never becomes a card.
pub const CLAUDE_PROBE_ARGS: [&str; 13] = [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--setting-sources",
    "",
    "--settings",
    "{\"disableAllHooks\":true}",
    "--no-session-persistence",
    "--strict-mcp-config",
    "--disable-slash-commands",
];

const INITIALIZE_REQUEST_ID: &str = "aasc-models-1";

/// JS `String.prototype.trim` whitespace (WhiteSpace and LineTerminator).
fn js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{B}' | '\u{C}' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200A}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202F}'
                | '\u{205F}'
                | '\u{3000}'
                | '\u{FEFF}'
    )
}

/// `typeof v === 'string' ? v.trim() : ''`.
fn text(o: &Object, key: &str) -> String {
    match o.get(&units(key)) {
        Some(Json::Str(t)) => String::from_utf16_lossy(t)
            .trim_matches(js_space)
            .to_string(),
        _ => String::new(),
    }
}

/// `/^[a-zA-Z0-9._-]+$/` (Claude's also `{1,128}`).
fn safe_id(id: &str, max: usize) -> bool {
    !id.is_empty()
        && id.len() <= max
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn row(fields: Vec<(&str, Json)>) -> Json {
    let mut o = Object::default();
    for (k, v) in fields {
        o.set(units(k), v);
    }
    Json::Obj(o)
}

fn s(t: &str) -> Json {
    Json::Str(units(t))
}

/// The list in `field` of an object, else none.
fn list<'a>(v: &'a Json, field: &str) -> &'a [Json] {
    match v {
        Json::Obj(o) => match o.get(&units(field)) {
            Some(Json::Arr(a)) => a,
            _ => &[],
        },
        _ => &[],
    }
}

/// `normalizeClaudeModelList`: the `initialize` answer's `models`, in the CLI's order, the "default" row left out.
pub fn normalize_claude(response: &Json) -> Vec<Json> {
    let mut seen: Vec<String> = Vec::new();
    let mut out = Vec::new();
    for raw in list(response, "models") {
        let Json::Obj(raw) = raw else { continue };
        let id = text(raw, "value");
        if id == "default" || !safe_id(&id, 128) || seen.contains(&id) {
            continue;
        }
        let resolved = text(raw, "resolvedModel");
        let resolved = if safe_id(&resolved, 128) {
            resolved
        } else {
            id.clone()
        };
        let display = Some(text(raw, "displayName")).filter(|d| !d.is_empty());
        out.push(row(vec![
            ("id", s(&id)),
            ("resolvedModel", s(&resolved)),
            ("displayName", s(&display.unwrap_or_else(|| id.clone()))),
            ("description", s(&text(raw, "description"))),
        ]));
        seen.push(id);
    }
    out
}

/// `normalizeCodexModelList`: `model/list`'s `data`, hidden ones left out.
pub fn normalize_codex(result: &Json) -> Vec<Json> {
    let mut seen: Vec<String> = Vec::new();
    let mut out = Vec::new();
    for raw in list(result, "data") {
        let Json::Obj(raw) = raw else { continue };
        if raw.get(&units("hidden")) == Some(&Json::Bool(true)) {
            continue;
        }
        let id = text(raw, "id");
        if !safe_id(&id, usize::MAX) || seen.contains(&id) {
            continue;
        }
        let display = Some(text(raw, "displayName")).filter(|d| !d.is_empty());
        let default = raw.get(&units("isDefault")) == Some(&Json::Bool(true));
        out.push(row(vec![
            ("id", s(&id)),
            ("displayName", s(&display.unwrap_or_else(|| id.clone()))),
            ("description", s(&text(raw, "description"))),
            ("isDefault", Json::Bool(default)),
        ]));
        seen.push(id);
    }
    out
}

/// What a line from a probe means.
#[derive(Debug, PartialEq)]
pub enum Step {
    /// Not for us (a login shell's banner, another message).
    Ignore,
    /// Codex answered `initialize`: send `initialized` and `model/list` (the lines to write).
    Send(Vec<String>),
    /// The list, or why there is none (logged only: the route's error is fixed).
    Done(Result<Vec<Json>, String>),
}

fn parse_obj(line: &str) -> Option<Object> {
    match liteplus_jsjson::parse(&units(line)) {
        Some(Json::Obj(o)) => Some(o),
        _ => None,
    }
}

fn field<'a>(o: &'a Object, k: &str) -> Option<&'a Json> {
    o.get(&units(k))
}

/// The first line written to `claude -p --input-format stream-json`.
pub fn claude_request() -> String {
    format!("{{\"type\":\"control_request\",\"request_id\":\"{INITIALIZE_REQUEST_ID}\",\"request\":{{\"subtype\":\"initialize\"}}}}")
}

/// The lines Node's `readline` makes of one `\n`-ended line: it also ends a line at `\r`, U+2028 and U+2029 (a reply
/// with one raw inside a JSON string is cut, and that answer is never read: kept).
pub fn readline_parts(line: &str) -> impl Iterator<Item = &str> {
    line.split(['\r', '\u{2028}', '\u{2029}'])
}

/// A line from the Claude probe.
pub fn claude_line(line: &str) -> Step {
    let Some(m) = parse_obj(line) else {
        return Step::Ignore;
    };
    let Some(Json::Obj(r)) = field(&m, "response") else {
        return Step::Ignore;
    };
    if field(&m, "type") != Some(&s("control_response"))
        || field(r, "request_id") != Some(&s(INITIALIZE_REQUEST_ID))
    {
        return Step::Ignore;
    }
    if field(r, "subtype") != Some(&s("success")) {
        let why = Some(text(r, "error")).filter(|e| !e.is_empty());
        return Step::Done(Err(format!(
            "claude initialize failed: {}",
            why.as_deref().unwrap_or("unknown error")
        )));
    }
    let models = normalize_claude(field(r, "response").unwrap_or(&Json::Null));
    if models.is_empty() {
        return Step::Done(Err("claude initialize returned no selectable models".into()));
    }
    Step::Done(Ok(models))
}

/// The first line written to `codex app-server`.
pub fn codex_request() -> String {
    "{\"method\":\"initialize\",\"id\":1,\"params\":{\"clientInfo\":{\"name\":\"ai_agent_session_center\",\"title\":\"AI Agent Session Center\",\"version\":\"1.0.0\"}}}".into()
}

/// `String(message.error.message ?? 'unknown error')`, near enough for a log line.
fn error_text(m: &Object) -> Option<String> {
    let Some(Json::Obj(e)) = field(m, "error") else {
        return None;
    };
    Some(match field(e, "message") {
        None | Some(Json::Null) => "unknown error".into(),
        Some(Json::Str(t)) => String::from_utf16_lossy(t),
        Some(v) => String::from_utf16_lossy(&liteplus_jsjson::stringify(v)),
    })
}

/// A line from `codex app-server`.
pub fn codex_line(line: &str) -> Step {
    let Some(m) = parse_obj(line) else {
        return Step::Ignore;
    };
    let id = field(&m, "id");
    if id == Some(&Json::Num(1.0)) {
        if let Some(why) = error_text(&m) {
            return Step::Done(Err(format!("Codex app-server initialize failed: {why}")));
        }
        return Step::Send(vec![
            "{\"method\":\"initialized\",\"params\":{}}".into(),
            "{\"method\":\"model/list\",\"id\":2,\"params\":{\"includeHidden\":false,\"limit\":100}}".into(),
        ]);
    }
    if id == Some(&Json::Num(2.0)) {
        if let Some(why) = error_text(&m) {
            return Step::Done(Err(format!("Codex model/list failed: {why}")));
        }
        let models = normalize_codex(field(&m, "result").unwrap_or(&Json::Null));
        if models.is_empty() {
            return Step::Done(Err("Codex model/list returned no selectable models".into()));
        }
        return Step::Done(Ok(models));
    }
    Step::Ignore
}

/// `catalogFromCache`.
pub fn catalog(models: &[Json], refreshed_ms: f64, source: &str, stale: bool) -> Json {
    row(vec![
        ("models", Json::Arr(models.to_vec())),
        ("refreshedAt", s(&crate::agenda::iso(refreshed_ms))),
        ("source", s(source)),
        ("stale", Json::Bool(stale)),
    ])
}

/// `'…'` for a POSIX shell.
pub fn shell_quote(arg: &str) -> String {
    format!("'{}'", arg.replace('\'', "'\\''"))
}

/// The login-shell line that starts the Claude probe.
pub fn claude_probe_line() -> String {
    let args: Vec<String> = CLAUDE_PROBE_ARGS.iter().map(|a| shell_quote(a)).collect();
    format!("exec claude {}", args.join(" "))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn j(t: &str) -> Json {
        liteplus_jsjson::parse(&units(t)).unwrap_or(Json::Null)
    }

    fn text_of(v: &[Json]) -> String {
        String::from_utf16_lossy(&liteplus_jsjson::stringify(&Json::Arr(v.to_vec())))
    }

    #[test]
    fn claude_rows_as_the_picker_lists_them() {
        let rows = normalize_claude(&j(
            r#"{"models":[{"value":"default"},{"value":" opus ","resolvedModel":"claude-opus-5-5","displayName":"Opus"},{"value":"opus"},{"value":"x[1m]"},{"value":"fable","resolvedModel":"bad id"},5]}"#,
        ));
        assert_eq!(
            text_of(&rows),
            r#"[{"id":"opus","resolvedModel":"claude-opus-5-5","displayName":"Opus","description":""},{"id":"fable","resolvedModel":"fable","displayName":"fable","description":""}]"#
        );
    }

    #[test]
    fn codex_talks_in_two_steps() {
        assert!(matches!(codex_line("banner"), Step::Ignore));
        assert!(matches!(codex_line(r#"{"id":1,"result":{}}"#), Step::Send(l) if l.len() == 2));
        let Step::Done(Ok(rows)) = codex_line(
            r#"{"id":2,"result":{"data":[{"id":"gpt-6","isDefault":true},{"id":"h","hidden":true}]}}"#,
        ) else {
            panic!("no list")
        };
        assert_eq!(
            text_of(&rows),
            r#"[{"id":"gpt-6","displayName":"gpt-6","description":"","isDefault":true}]"#
        );
        assert!(matches!(
            codex_line(r#"{"id":2,"error":{"message":"no"}}"#),
            Step::Done(Err(_))
        ));
    }
}
