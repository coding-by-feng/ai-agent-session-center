//! `server/pendingRequests.ts`: what a waiting session is asking, structured (AASC-43).
//!
//! Node remembers each raised request's input in a WeakMap keyed by the request object (a
//! SHA-256 of `JSON.stringify(tool_input)`); only equality of two keys is ever observable, so a
//! [`Request`] carries the stringified input itself. Identity matters too: Node returns the very
//! `current` object when an event changes nothing, which [`Next::Keep`] stands for.
use liteplus_jsjson::{stringify, units, Json, Object, Units};

pub const PENDING_INPUT_MAX_BYTES: usize = 8 * 1024;
pub const PENDING_EDIT_INPUT_MAX_BYTES: usize = 64 * 1024;
pub const MAX_ANSWERABLE_OPTIONS: usize = 9;
pub const MAX_ANSWERABLE_QUESTIONS: usize = 4;
const MARKER: &str = "… [truncated]";
const EDIT_TOOLS: [&str; 5] = ["Edit", "MultiEdit", "Write", "NotebookEdit", "apply_patch"];
const COMMAND_TOOLS: [&str; 6] = [
    "Bash",
    "shell",
    "exec_command",
    "local_shell",
    "container.exec",
    "unified_exec",
];
const ASKING_TOOLS: [&str; 2] = ["AskUserQuestion", "ExitPlanMode"];
const CLEARING_EVENTS: [&str; 4] = ["UserPromptSubmit", "Stop", "SessionStart", "SessionEnd"];
const CALL_ENDS: [&str; 2] = ["PostToolUse", "PostToolUseFailure"];
const MAX_ID_CHARS: usize = 200;
const MAX_LABEL_CHARS: usize = 200;
const MAX_DESCRIPTION_CHARS: usize = 1_000;
/// `MAX_AGENT_FIELD_CHARS` (`subagentTracker.ts`).
const MAX_AGENT_FIELD_CHARS: usize = 128;

/// A session's pending request: the object the session shows, and its input's key.
#[derive(Clone, Debug, PartialEq)]
pub struct Request {
    pub value: Object,
    key: Option<Units>,
}

/// What an event does to the pending request.
#[derive(Debug, PartialEq)]
pub enum Next {
    /// The same request (Node returns `current` itself).
    Keep,
    /// A different one, or none.
    Set(Option<Request>),
}

fn get<'a>(o: &'a Object, k: &str) -> Option<&'a Json> {
    o.get(&units(k))
}
fn put(o: &mut Object, k: &str, v: Json) {
    o.set(units(k), v);
}
fn str_of(v: Option<&Json>) -> Option<&Units> {
    match v {
        Some(Json::Str(s)) => Some(s),
        _ => None,
    }
}
fn is(v: Option<&Json>, text: &str) -> bool {
    str_of(v).is_some_and(|s| *s == units(text))
}
/// `saneString`: a non-empty string of at most `max` UTF-16 units.
fn sane(v: Option<&Json>, max: usize) -> Option<Units> {
    str_of(v)
        .filter(|s| !s.is_empty() && s.len() <= max)
        .cloned()
}
fn slice(s: &Units, max: usize) -> Units {
    s.iter().take(max).copied().collect()
}
fn bytes(u: &[u16]) -> usize {
    String::from_utf16_lossy(u).len()
}
/// JS `v && typeof v === 'object'` (arrays included).
fn as_object(v: Option<&Json>) -> Option<Option<&Object>> {
    match v {
        Some(Json::Obj(o)) => Some(Some(o)),
        Some(Json::Arr(_)) => Some(None),
        _ => None,
    }
}

/// `subagentIdentity(hook)?.id`.
pub fn subagent_id(hook: &Object) -> Option<Units> {
    let preserved = hook.get(&units("claude_agent_id")).is_some();
    let field = |k: &str| {
        str_of(get(hook, k))
            .filter(|s| !s.is_empty())
            .map(|s| slice(s, MAX_AGENT_FIELD_CHARS))
    };
    let id = field(if preserved {
        "claude_agent_id"
    } else {
        "agent_id"
    })?;
    if preserved && field("agent_id").as_ref() == Some(&id) {
        return None;
    }
    Some(id)
}

/// `requestKindOf`.
pub fn kind_of(tool: &[u16]) -> &'static str {
    match String::from_utf16_lossy(tool).as_str() {
        "AskUserQuestion" => "question",
        "ExitPlanMode" => "plan",
        _ => "permission",
    }
}

/// `requestCliOf`.
pub fn cli_of(cli_source: Option<&Json>) -> Option<&'static str> {
    match str_of(cli_source) {
        None => Some("claude"),
        Some(c) if c.is_empty() || *c == units("claude") => Some("claude"),
        Some(c) if *c == units("codex") => Some("codex"),
        _ => match cli_source {
            Some(Json::Str(_)) => None,
            // A non-string cliSource is falsy only when null/false/0/""; JS `!cliSource`.
            _ => Some("claude"),
        },
    }
}

fn cut_strings(v: &Json, max: usize) -> Json {
    match v {
        Json::Str(s) if s.len() > max => Json::Str([slice(s, max), units(MARKER)].concat()),
        Json::Arr(a) => Json::Arr(a.iter().map(|x| cut_strings(x, max)).collect()),
        Json::Obj(o) => {
            let mut out = Object::default();
            for (k, x) in o.iter() {
                out.set(k.clone(), cut_strings(x, max));
            }
            Json::Obj(out)
        }
        other => other.clone(),
    }
}

/// `capRequestInput`: `(input, truncated)`, `None` for no input.
pub fn cap_input(tool: &[u16], input: Option<&Json>) -> Option<(Json, bool)> {
    let input = input?;
    let json = stringify(input);
    let name = String::from_utf16_lossy(tool);
    let max = if EDIT_TOOLS.contains(&name.as_str()) || COMMAND_TOOLS.contains(&name.as_str()) {
        PENDING_EDIT_INPUT_MAX_BYTES
    } else {
        PENDING_INPUT_MAX_BYTES
    };
    if bytes(&json) <= max {
        return Some((input.clone(), false));
    }
    let mut limit = max / 2;
    while limit >= 64 {
        let cut = cut_strings(input, limit);
        if bytes(&stringify(&cut)) <= max {
            return Some((cut, true));
        }
        limit /= 2;
    }
    let marker = units(MARKER);
    let wrapped = |p: &Units| {
        let mut o = Object::default();
        put(
            &mut o,
            "preview",
            Json::Str([p.clone(), marker.clone()].concat()),
        );
        Json::Obj(o)
    };
    let mut preview = slice(&json, max);
    while !preview.is_empty() && bytes(&stringify(&wrapped(&preview))) > max {
        preview.truncate((preview.len() as f64 * 0.8).floor() as usize);
    }
    Some((wrapped(&preview), true))
}

/// `questionsOf`.
fn questions_of(input: Option<&Json>) -> Vec<Json> {
    let Some(o) = as_object(input) else {
        return Vec::new();
    };
    let Some(o) = o else { return Vec::new() };
    if let Some(Json::Arr(q)) = get(o, "questions") {
        return q.clone();
    }
    match (get(o, "question"), get(o, "options")) {
        (Some(Json::Str(_)), Some(Json::Arr(_))) => vec![Json::Obj(o.clone())],
        _ => Vec::new(),
    }
}

/// `optionOf`.
fn option_of(raw: &Json) -> Option<Json> {
    let mut out = Object::default();
    match raw {
        Json::Str(label) if !label.is_empty() => {
            put(&mut out, "label", Json::Str(slice(label, MAX_LABEL_CHARS)))
        }
        Json::Obj(o) => {
            let label = str_of(get(o, "label")).filter(|l| !l.is_empty())?;
            put(&mut out, "label", Json::Str(slice(label, MAX_LABEL_CHARS)));
            if let Some(d) = str_of(get(o, "description")).filter(|d| !d.is_empty()) {
                put(
                    &mut out,
                    "description",
                    Json::Str(slice(d, MAX_DESCRIPTION_CHARS)),
                );
            }
        }
        _ => return None,
    }
    Some(Json::Obj(out))
}

fn is_multi(raw: &Json) -> bool {
    matches!(raw, Json::Obj(o) if get(o, "multiSelect") == Some(&Json::Bool(true)))
}

/// `choicesOf`.
fn choices_of(raw: &Json) -> Option<Vec<Json>> {
    let Json::Obj(o) = raw else { return None };
    let Some(Json::Arr(options)) = get(o, "options") else {
        return None;
    };
    if options.is_empty() || options.len() > MAX_ANSWERABLE_OPTIONS {
        return None;
    }
    options.iter().map(option_of).collect()
}

/// `answerableQuestions`.
pub fn answerable_questions(input: Option<&Json>) -> Option<Vec<Json>> {
    let questions = questions_of(input);
    if questions.is_empty() || questions.len() > MAX_ANSWERABLE_QUESTIONS {
        return None;
    }
    if questions.len() == 1 && !is_multi(&questions[0]) {
        return None;
    }
    let mut out = Vec::new();
    for raw in &questions {
        let options = choices_of(raw)?;
        let Json::Obj(o) = raw else { return None };
        let question = str_of(get(o, "question")).filter(|q| !q.is_empty())?;
        let mut q = Object::default();
        put(
            &mut q,
            "question",
            Json::Str(slice(question, MAX_DESCRIPTION_CHARS)),
        );
        if let Some(h) = str_of(get(o, "header")).filter(|h| !h.is_empty()) {
            put(&mut q, "header", Json::Str(slice(h, MAX_LABEL_CHARS)));
        }
        put(&mut q, "options", Json::Arr(options));
        if is_multi(raw) {
            put(&mut q, "multiSelect", Json::Bool(true));
        }
        out.push(Json::Obj(q));
    }
    Some(out)
}

/// `answerableOptions`.
pub fn answerable_options(input: Option<&Json>) -> Option<Vec<Json>> {
    let questions = questions_of(input);
    if questions.len() != 1 || is_multi(&questions[0]) {
        return None;
    }
    choices_of(&questions[0])
}

/// `raisedRequest`.
fn raised(
    hook: &Object,
    source: &str,
    cli: &str,
    now: f64,
    ambiguous: bool,
    new_id: &mut dyn FnMut() -> Units,
) -> Request {
    let tool = sane(get(hook, "tool_name"), MAX_ID_CHARS).unwrap_or_else(|| units("Unknown"));
    let tool_use_id = sane(get(hook, "tool_use_id"), MAX_ID_CHARS);
    let kind = kind_of(&tool);
    let tool_input = get(hook, "tool_input");
    let capped = cap_input(&tool, tool_input);
    let options = if kind == "question" {
        answerable_options(tool_input)
    } else {
        None
    };
    let questions = if kind == "question" && options.is_none() {
        answerable_questions(tool_input)
    } else {
        None
    };
    let always = source == "permission_request"
        && matches!(get(hook, "permission_suggestions"), Some(Json::Arr(a)) if !a.is_empty());
    let agent = subagent_id(hook);
    let mut o = Object::default();
    put(
        &mut o,
        "id",
        Json::Str(tool_use_id.clone().unwrap_or_else(new_id)),
    );
    if let Some(t) = &tool_use_id {
        put(&mut o, "toolUseId", Json::Str(t.clone()));
    }
    if let Some(a) = agent {
        put(&mut o, "agentId", Json::Str(a));
    }
    put(&mut o, "kind", Json::Str(units(kind)));
    put(&mut o, "cli", Json::Str(units(cli)));
    put(&mut o, "tool", Json::Str(tool));
    let truncated = capped.as_ref().is_some_and(|(_, t)| *t);
    if let Some((input, _)) = capped.clone() {
        put(&mut o, "input", input);
    }
    if truncated {
        put(&mut o, "inputTruncated", Json::Bool(true));
    }
    let answerable = options.is_some() || questions.is_some();
    if let Some(opts) = options {
        put(&mut o, "options", Json::Arr(opts));
    }
    if let Some(qs) = questions {
        put(&mut o, "questions", Json::Arr(qs));
    }
    if cli == "claude" && answerable {
        put(&mut o, "canType", Json::Bool(true));
    }
    if always {
        put(&mut o, "canAlwaysAllow", Json::Bool(true));
    }
    if ambiguous {
        put(&mut o, "ambiguous", Json::Bool(true));
    }
    put(&mut o, "raisedAt", Json::Num(now));
    put(&mut o, "source", Json::Str(units(source)));
    let key = capped.and(tool_input).map(stringify);
    Request { value: o, key }
}

fn is_guess(r: &Request) -> bool {
    is(get(&r.value, "source"), "timer") || is(get(&r.value, "source"), "notification")
}

/// `sameCall`.
fn same_call(a: &Request, b: &Request) -> bool {
    if get(&a.value, "tool") != get(&b.value, "tool")
        || get(&a.value, "kind") != get(&b.value, "kind")
    {
        return false;
    }
    if let (Some(x), Some(y)) = (get(&a.value, "toolUseId"), get(&b.value, "toolUseId")) {
        return x == y;
    }
    a.key.is_some() && a.key == b.key
}

/// `endsCall`.
fn ends_call(current: &Request, hook: &Object) -> bool {
    let id = sane(get(hook, "tool_use_id"), MAX_ID_CHARS);
    if let (Some(Json::Str(c)), Some(id)) = (get(&current.value, "toolUseId"), &id) {
        return c == id;
    }
    match sane(get(hook, "tool_name"), MAX_ID_CHARS) {
        None => true,
        Some(t) => Some(&Json::Str(t)) == get(&current.value, "tool"),
    }
}

/// `isCallOf`.
fn is_call_of(current: &Request, hook: &Object) -> bool {
    let id = sane(get(hook, "tool_use_id"), MAX_ID_CHARS);
    if let (Some(Json::Str(c)), Some(id)) = (get(&current.value, "toolUseId"), &id) {
        return c == id;
    }
    if sane(get(hook, "tool_name"), MAX_ID_CHARS)
        .map(Json::Str)
        .as_ref()
        != get(&current.value, "tool")
    {
        return false;
    }
    match (&current.key, get(hook, "tool_input")) {
        (Some(k), Some(input)) => *k == stringify(input),
        _ => false,
    }
}

fn asking(event: &str, hook: &Object) -> bool {
    let tool = sane(get(hook, "tool_name"), MAX_ID_CHARS).map(|t| String::from_utf16_lossy(&t));
    event == "PermissionRequest"
        || (event == "PreToolUse" && tool.is_some_and(|t| ASKING_TOOLS.contains(&t.as_str())))
}

/// `nextForSubagent`: `None` for "apply the ordinary rules".
fn next_for_subagent(current: &Request, event: &str, hook: &Object) -> Option<Next> {
    if event == "SessionStart" || event == "SessionEnd" {
        return Some(Next::Set(None));
    }
    if subagent_id(hook).map(Json::Str).as_ref() != get(&current.value, "agentId") {
        return if asking(event, hook) {
            None
        } else {
            Some(Next::Keep)
        };
    }
    if event == "SubagentStop" || (event == "PreToolUse" && !is_call_of(current, hook)) {
        return Some(Next::Set(None));
    }
    None
}

fn set(current: Option<&Request>, next: Option<Request>) -> Next {
    if current.is_none() && next.is_none() {
        Next::Keep
    } else {
        Next::Set(next)
    }
}

/// `nextPendingRequest`. `new_id` stands for `randomUUID()`.
pub fn next(
    current: Option<&Request>,
    event: &str,
    hook: &Object,
    cli: Option<&str>,
    now: f64,
    new_id: &mut dyn FnMut() -> Units,
) -> Next {
    if event == "SessionStart" && is(get(hook, "source"), "compact") {
        return Next::Keep;
    }
    if let Some(c) = current.filter(|c| get(&c.value, "agentId").is_some()) {
        match next_for_subagent(c, event, hook) {
            Some(Next::Set(None)) => {
                return match next(None, event, hook, cli, now, new_id) {
                    Next::Keep => Next::Set(None),
                    other => other,
                };
            }
            Some(n) => return n,
            None => {}
        }
    }
    if CLEARING_EVENTS.contains(&event) {
        return set(current, None);
    }
    if CALL_ENDS.contains(&event) {
        return match current {
            Some(c) if ends_call(c, hook) => Next::Set(None),
            _ => Next::Keep,
        };
    }
    let Some(cli) = cli else { return Next::Keep };
    if !asking(event, hook) {
        return Next::Keep;
    }
    let open = current.filter(|c| !is_guess(c));
    let source = if event == "PermissionRequest" {
        "permission_request"
    } else {
        "pre_tool_use"
    };
    let r = raised(hook, source, cli, now, open.is_some(), new_id);
    match open {
        Some(c) if same_call(c, &r) => Next::Keep,
        _ => Next::Set(Some(r)),
    }
}

/// `guessPendingRequest`: `None` keeps `current`.
pub fn guess(
    current: Option<&Request>,
    tool: &Units,
    source: &str,
    cli: Option<&str>,
    now: f64,
    new_id: &mut dyn FnMut() -> Units,
) -> Option<Request> {
    let cli = cli.filter(|_| current.is_none())?;
    let mut o = Object::default();
    put(&mut o, "id", Json::Str(new_id()));
    put(&mut o, "kind", Json::Str(units(kind_of(tool))));
    put(&mut o, "cli", Json::Str(units(cli)));
    put(&mut o, "tool", Json::Str(tool.clone()));
    put(&mut o, "raisedAt", Json::Num(now));
    put(&mut o, "source", Json::Str(units(source)));
    Some(Request {
        value: o,
        key: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use liteplus_jsjson::parse;

    fn hook(s: &str) -> Object {
        match parse(&units(s)) {
            Some(Json::Obj(o)) => o,
            _ => panic!("test hook is not an object"),
        }
    }
    fn id() -> impl FnMut() -> Units {
        let mut n = 0;
        move || {
            n += 1;
            units(&format!("uuid-{n}"))
        }
    }

    #[test]
    fn raises_keeps_and_clears() {
        let mut ids = id();
        let pre = hook(r#"{"tool_name":"ExitPlanMode","tool_input":{"plan":"a"}}"#);
        let Next::Set(Some(r)) = next(None, "PreToolUse", &pre, Some("claude"), 1.0, &mut ids)
        else {
            panic!("no request")
        };
        assert_eq!(get(&r.value, "id"), Some(&Json::Str(units("uuid-1"))));
        assert_eq!(
            next(
                Some(&r),
                "PermissionRequest",
                &pre,
                Some("claude"),
                2.0,
                &mut ids
            ),
            Next::Keep
        );
        let other = hook(r#"{"tool_name":"ExitPlanMode","tool_input":{"plan":"b"}}"#);
        let Next::Set(Some(b)) = next(
            Some(&r),
            "PermissionRequest",
            &other,
            Some("claude"),
            3.0,
            &mut ids,
        ) else {
            panic!("kept")
        };
        assert_eq!(get(&b.value, "ambiguous"), Some(&Json::Bool(true)));
        assert_eq!(
            next(
                Some(&b),
                "PostToolUse",
                &hook(r#"{"tool_name":"ExitPlanMode"}"#),
                Some("claude"),
                4.0,
                &mut ids
            ),
            Next::Set(None)
        );
        assert_eq!(
            next(None, "Stop", &hook("{}"), Some("claude"), 5.0, &mut ids),
            Next::Keep
        );
    }

    #[test]
    fn caps_large_input() {
        let big = hook(&format!(r#"{{"command":"{}"}}"#, "y".repeat(70_000)));
        let (cut, truncated) =
            cap_input(&units("Bash"), Some(&Json::Obj(big))).unwrap_or((Json::Null, false));
        assert!(truncated);
        assert!(bytes(&stringify(&cut)) <= PENDING_EDIT_INPUT_MAX_BYTES);
    }

    #[test]
    fn teammate_is_not_a_subagent() {
        assert_eq!(
            subagent_id(&hook(r#"{"claude_agent_id":"a","agent_id":"a"}"#)),
            None
        );
        assert_eq!(
            subagent_id(&hook(r#"{"claude_agent_id":"a","agent_id":null}"#)),
            Some(units("a"))
        );
        assert_eq!(subagent_id(&hook(r#"{"agent_id":"b"}"#)), Some(units("b")));
    }
}
