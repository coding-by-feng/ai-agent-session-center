//! `server/hookProcessor.ts` validation and `server/mqReader.ts` line handling (no I/O here).
use liteplus_jsjson::{number_to_string, parse, units, Json, Object, Units};

pub const TRUNCATE_THRESHOLD: u64 = 1024 * 1024;

const KNOWN_EVENTS: [&str; 16] = [
    "SessionStart",
    "UserPromptSubmit",
    "PreToolUse",
    "PostToolUse",
    "PostToolUseFailure",
    "PermissionRequest",
    "Stop",
    "Notification",
    "SubagentStart",
    "SubagentStop",
    "TeammateIdle",
    "TaskCompleted",
    "PreCompact",
    "SessionEnd",
    "agent-turn-complete",
    "PostCompact",
];

fn truthy(v: Option<&Json>) -> bool {
    match v {
        None | Some(Json::Null) | Some(Json::Bool(false)) => false,
        Some(Json::Num(n)) => *n != 0.0 && !n.is_nan(),
        Some(Json::Str(t)) => !t.is_empty(),
        _ => true,
    }
}

fn is_space(c: u16) -> bool {
    matches!(c, 0x09..=0x0D | 0x20 | 0xA0 | 0x1680 | 0x2000..=0x200A)
        || matches!(c, 0x2028 | 0x2029 | 0x202F | 0x205F | 0x3000 | 0xFEFF)
}

pub fn trim(u: &[u16]) -> &[u16] {
    let start = u.iter().position(|c| !is_space(*c)).unwrap_or(u.len());
    let end = u
        .iter()
        .rposition(|c| !is_space(*c))
        .map_or(start, |e| e + 1);
    &u[start..end]
}

/// JS `Number(v)` for decimal text, numbers, booleans, null and `[]`/`[x]`; other text is NaN
/// (hex, binary and octal literals are not ported: no recorded case).
fn js_number(v: &Json) -> f64 {
    match v {
        Json::Num(n) => *n,
        Json::Bool(b) => f64::from(u8::from(*b)),
        Json::Null => 0.0,
        Json::Str(t) => {
            let t = String::from_utf16_lossy(trim(t));
            match t.as_str() {
                "" => 0.0,
                "Infinity" | "+Infinity" => f64::INFINITY,
                "-Infinity" => f64::NEG_INFINITY,
                _ if t.chars().all(|c| c.is_ascii_digit() || "+-.eE".contains(c)) => {
                    t.parse().unwrap_or(f64::NAN)
                }
                _ => f64::NAN,
            }
        }
        Json::Arr(a) if a.is_empty() => 0.0,
        Json::Arr(a) if a.len() == 1 => js_number(&a[0]),
        _ => f64::NAN,
    }
}

/// `String(v).substring(0, 64)` for an event name that is not a known one.
fn js_string(v: Option<&Json>) -> String {
    match v {
        None => "undefined".into(),
        Some(Json::Null) => "null".into(),
        Some(Json::Str(t)) => {
            String::from_utf16_lossy(&t.iter().take(64).copied().collect::<Vec<_>>())
        }
        Some(Json::Num(n)) => number_to_string(*n),
        Some(Json::Bool(b)) => b.to_string(),
        Some(Json::Arr(_)) => "[array]".into(), // JS joins the items: no recorded case
        Some(Json::Obj(_)) => "[object Object]".into(),
    }
}

/// `validateHookPayload`: the payload as an object, or the TypeScript's error text.
pub fn validate(payload: &Json) -> Result<&Object, String> {
    let data = match payload {
        Json::Obj(data) => data,
        // A list is an object too, without these fields.
        Json::Arr(_) => return Err("missing session_id".into()),
        _ => return Err("payload must be a JSON object".into()),
    };
    let get = |k: &str| data.get(&units(k));
    if !truthy(get("session_id")) {
        return Err("missing session_id".into());
    }
    let Some(Json::Str(id)) = get("session_id") else {
        return Err("session_id must be a string".into());
    };
    if id.len() > 256 {
        return Err("session_id too long (max 256 chars)".into());
    }
    let event = if truthy(get("hook_event_name")) {
        get("hook_event_name")
    } else {
        get("event")
    };
    if !truthy(event) {
        return Err("missing hook_event_name".into());
    }
    let known = matches!(event, Some(Json::Str(e)) if KNOWN_EVENTS.iter().any(|k| units(k) == *e));
    if !known {
        return Err(format!("unknown event type: {}", js_string(event)));
    }
    if let Some(pid) = get("claude_pid").filter(|p| **p != Json::Null) {
        let pid = js_number(pid);
        if !pid.is_finite() || pid <= 0.0 || pid.floor() != pid {
            return Err("claude_pid must be a positive integer".into());
        }
    }
    if let Some(ts) = get("timestamp").filter(|t| **t != Json::Null) {
        if !js_number(ts).is_finite() {
            return Err("timestamp must be a valid number".into());
        }
    }
    Ok(data)
}

/// `path.resolve` on an absolute path: `.`, `..` and repeated slashes folded.
fn resolve(path: &str, base: &str) -> String {
    let joined = if path.starts_with('/') {
        path.to_string()
    } else {
        format!("{base}/{path}")
    };
    let mut parts: Vec<&str> = Vec::new();
    for p in joined.split('/') {
        match p {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            p => parts.push(p),
        }
    }
    format!("/{}", parts.join("/"))
}

/// `isCodexInternalAgentHook`: a hook from a folder under `<codex home>/memories`.
pub fn is_codex_internal(hook: &Object, codex_home: &str, cwd_base: &str) -> bool {
    let Some(Json::Str(cwd)) = hook.get(&units("cwd")) else {
        return false;
    };
    if cwd.is_empty() {
        return false;
    }
    let memories = resolve(&format!("{codex_home}/memories"), cwd_base);
    let dir = resolve(&String::from_utf16_lossy(cwd), cwd_base);
    dir == memories || dir.starts_with(&format!("{memories}/"))
}

/// What one queue line did, for the reader's counters.
pub enum Line {
    /// Parsed (processed, even when validation rejected it): the hook when it is to be applied.
    Processed(Option<Object>),
    /// `JSON.parse` threw.
    Errored,
}

/// `JSON.parse(trimmed)` then `processHookEvent` up to `handleEvent`.
pub fn read_line(line: &[u16], codex_home: &str, cwd_base: &str) -> Option<Line> {
    let trimmed = trim(line);
    if trimmed.is_empty() {
        return None;
    }
    let Some(payload) = parse(trimmed) else {
        return Some(Line::Errored);
    };
    let hook = validate(&payload)
        .ok()
        .filter(|h| !is_codex_internal(h, codex_home, cwd_base));
    Some(Line::Processed(hook.cloned()))
}

/// The reader's split of new bytes, as `mqReader.ts` does it: the chunk is decoded alone (a torn
/// UTF-8 character becomes U+FFFD, as Node's `toString`), joined to the kept partial line, split on
/// `\n`; the last piece is kept. Returns the lines and how far the byte offset moves.
pub fn split(partial: &mut Units, chunk: &[u8]) -> (Vec<Units>, u64) {
    let text: Units = String::from_utf8_lossy(chunk).encode_utf16().collect();
    let combined = [partial.as_slice(), &text].concat();
    let mut lines: Vec<Units> = combined
        .split(|c| *c == 0x0A)
        .map(<[u16]>::to_vec)
        .collect();
    *partial = lines.pop().unwrap_or_default();
    let partial_bytes = String::from_utf16_lossy(partial).len() as u64;
    (lines, (chunk.len() as u64).saturating_sub(partial_bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check(text: &str) -> Result<(), String> {
        validate(&parse(&units(text)).unwrap_or(Json::Null)).map(|_| ())
    }

    #[test]
    fn validates_as_node() {
        assert_eq!(check("[]"), Err("missing session_id".into()));
        assert_eq!(
            check(r#"{"session_id":0}"#),
            Err("missing session_id".into())
        );
        assert_eq!(
            check(r#"{"session_id":5}"#),
            Err("session_id must be a string".into())
        );
        assert_eq!(
            check(r#"{"session_id":"s"}"#),
            Err("missing hook_event_name".into())
        );
        assert_eq!(
            check(r#"{"session_id":"s","event":"Nope"}"#),
            Err("unknown event type: Nope".into())
        );
        assert_eq!(
            check(r#"{"session_id":"s","hook_event_name":"Stop","claude_pid":"12"}"#),
            Ok(())
        );
        assert_eq!(
            check(r#"{"session_id":"s","hook_event_name":"Stop","claude_pid":1.5}"#),
            Err("claude_pid must be a positive integer".into())
        );
        assert_eq!(
            check(r#"{"session_id":"s","hook_event_name":"Stop","timestamp":"x"}"#),
            Err("timestamp must be a valid number".into())
        );
    }

    #[test]
    fn codex_memory_agent() {
        let hook = |cwd: &str| match parse(&units(&format!(r#"{{"cwd":"{cwd}"}}"#))) {
            Some(Json::Obj(o)) => o,
            _ => Object::default(),
        };
        assert!(is_codex_internal(
            &hook("/h/.codex/memories/x"),
            "/h/.codex",
            "/"
        ));
        assert!(is_codex_internal(
            &hook("/h/.codex/a/../memories"),
            "/h/.codex",
            "/"
        ));
        assert!(!is_codex_internal(
            &hook("/h/.codex/memories2"),
            "/h/.codex",
            "/"
        ));
    }

    #[test]
    fn splits_like_the_reader() {
        let mut partial = Vec::new();
        let (lines, moved) = split(&mut partial, b"{\"a\":1}\n{\"b\"");
        assert_eq!((lines.len(), moved), (1, 8));
        let (lines, moved) = split(&mut partial, b":2}\n");
        assert_eq!((lines.len(), moved, partial.is_empty()), (1, 4, true));
    }
}
