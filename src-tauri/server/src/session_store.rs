//! `server/sessionStore.ts` `handleEvent` + `sessionMatcher.ts`, for hooks that bind no dashboard
//! terminal: a known session id, or a new interactive external card (Priority 5). Sessions are JS
//! objects in JS key order, changed in the TypeScript's order, so `/api/sessions` prints the same.
//!
//! Not ported yet (each needs its own recorded cases first): dashboard terminals and Priorities
//! 0.5–4.5, re-keys and aliases, teams, subagent runs, pending requests (asking tools and
//! PermissionRequest), approval and auto-idle timers, transcript checks, prompt restore from the
//! database, plan usage and runtime readings, `remoteVisible` from the share default.
use std::collections::HashMap;

use liteplus_jsjson::{units, Json, Object, Units};

use crate::session_trim::{
    prompts_to_drop, stale_detail_index, tool_input_detail, trim_current_prompt, truncate_text,
    MAX_PROMPT_CHARS, TOOL_DETAIL_KEEP,
};

/// `AUTO_IDLE_TIMEOUTS` (`server/config.ts`), ms.
const AUTO_IDLE_PROMPTING: f64 = 30_000.0;
const AUTO_IDLE_WAITING: f64 = 300_000.0;
const AUTO_IDLE_WORKING: f64 = 900_000.0;
const AUTO_IDLE_APPROVAL: f64 = 600_000.0;
const AUTO_IDLE_INPUT: f64 = 600_000.0;

/// The SQLite writes one hook asks for: `insertFullPrompt` (UserPromptSubmit), then
/// `upsertSession` on the persisted events.
#[derive(Default, Debug)]
pub struct Persist {
    pub session_id: Units,
    pub full_prompt: Option<(Units, f64)>,
    pub upsert: bool,
}

#[derive(Default)]
pub struct Store {
    order: Vec<Units>,
    sessions: HashMap<Units, Object>,
    counters: HashMap<Units, f64>,
}

fn s(text: &str) -> Json {
    Json::Str(units(text))
}
fn field<'a>(o: &'a Object, key: &str) -> Option<&'a Json> {
    o.get(&units(key))
}
fn put(o: &mut Object, key: &str, value: Json) {
    o.set(units(key), value);
}
/// A non-empty string field (`hookData.x` truthy and a string).
fn text<'a>(o: &'a Object, key: &str) -> Option<&'a Units> {
    match field(o, key) {
        Some(Json::Str(t)) if !t.is_empty() => Some(t),
        _ => None,
    }
}
fn truthy(v: Option<&Json>) -> bool {
    match v {
        None | Some(Json::Null) | Some(Json::Bool(false)) => false,
        Some(Json::Num(n)) => *n != 0.0 && !n.is_nan(),
        Some(Json::Str(t)) => !t.is_empty(),
        _ => true,
    }
}
fn num(o: &Object, key: &str) -> f64 {
    match field(o, key) {
        Some(Json::Num(n)) => *n,
        _ => 0.0,
    }
}
fn arr<'a>(o: &'a mut Object, key: &str) -> &'a mut Vec<Json> {
    if !matches!(field(o, key), Some(Json::Arr(_))) {
        put(o, key, Json::Arr(Vec::new()));
    }
    match o.get_mut(&units(key)) {
        Some(Json::Arr(a)) => a,
        _ => unreachable!("INFALLIBLE: set to an array just above"),
    }
}
fn obj(pairs: Vec<(&str, Json)>) -> Json {
    let mut o = Object::default();
    for (k, v) in pairs {
        put(&mut o, k, v);
    }
    Json::Obj(o)
}
fn lower(u: &[u16]) -> String {
    String::from_utf16_lossy(u).to_lowercase()
}

/// `detectHookSource`.
fn hook_source(hook: &Object) -> Json {
    if truthy(field(hook, "vscode_pid")) {
        return s("vscode");
    }
    let tp = text(hook, "term_program")
        .map(|t| lower(t))
        .unwrap_or_default();
    let has = |words: &[&str]| words.iter().any(|w| tp.contains(w));
    let named = [
        (&["vscode", "code"][..], "vscode"),
        (
            &[
                "jetbrains",
                "intellij",
                "idea",
                "webstorm",
                "pycharm",
                "goland",
                "clion",
                "phpstorm",
                "rider",
                "rubymine",
                "datagrip",
            ][..],
            "jetbrains",
        ),
        (&["iterm"][..], "iterm"),
        (&["warp"][..], "warp"),
        (&["kitty"][..], "kitty"),
    ];
    if let Some((_, name)) = named.iter().find(|(w, _)| has(w)) {
        return s(name);
    }
    if has(&["ghostty"]) || truthy(field(hook, "is_ghostty")) {
        return s("ghostty");
    }
    if has(&["alacritty"]) {
        return s("alacritty");
    }
    if has(&["wezterm"]) || truthy(field(hook, "wezterm_pane")) {
        return s("wezterm");
    }
    if has(&["hyper"]) {
        return s("hyper");
    }
    if has(&["apple_terminal"]) {
        return s("terminal");
    }
    if truthy(field(hook, "tmux")) {
        return s("tmux");
    }
    if !tp.is_empty() {
        return Json::Str(units(&tp));
    }
    s("terminal")
}

/// `summarizeToolInput`.
fn summarize(input: Option<&Json>, tool: &str) -> Units {
    let Some(Json::Obj(i)) = input else {
        return Vec::new();
    };
    let get = |k: &str| text(i, k).cloned().unwrap_or_default();
    match tool {
        "Read" | "Write" | "Edit" => get("file_path"),
        "Bash" => match field(i, "command") {
            Some(Json::Str(c)) => c.iter().take(120).copied().collect(),
            _ => Vec::new(),
        },
        "Grep" => {
            let path = text(i, "path").cloned().unwrap_or_else(|| units("cwd"));
            [get("pattern"), units(" in "), path].concat()
        }
        "Glob" => get("pattern"),
        "WebFetch" => get("url"),
        "Task" => get("description"),
        _ => liteplus_jsjson::stringify(&Json::Obj(i.clone()))
            .into_iter()
            .take(100)
            .collect(),
    }
}

/// `getToolTimeout(tool) > 0`: tools the approval detector watches.
fn watched(tool: &str) -> bool {
    [
        "Read",
        "Write",
        "Edit",
        "Grep",
        "Glob",
        "NotebookEdit",
        "AskUserQuestion",
        "EnterPlanMode",
        "ExitPlanMode",
        "WebFetch",
        "WebSearch",
        "Bash",
        "Task",
    ]
    .contains(&tool)
}

const STOP_HOOK_ENDS: [&str; 6] = [
    "UserPromptSubmit",
    "PreToolUse",
    "PermissionRequest",
    "SessionStart",
    "SessionEnd",
    "PreCompact",
];
const COMPACTION_ENDS: [&str; 6] = [
    "PostCompact",
    "SessionStart",
    "UserPromptSubmit",
    "PreToolUse",
    "Stop",
    "AgentTurnComplete",
];

impl Store {
    /// `matchSession` for hooks that name no dashboard terminal.
    fn matched(&mut self, hook: &Object, id: &Units, event: &str, now: f64) -> Option<()> {
        if self.sessions.contains_key(id) {
            return Some(());
        }
        let subagent =
            truthy(field(hook, "parent_session_id")) || truthy(field(hook, "agent_name"));
        if subagent || event == "SessionEnd" || event == "Stop" || text(hook, "tty_path").is_none()
        {
            return None;
        }
        let cwd = text(hook, "cwd").cloned().unwrap_or_default();
        let last = cwd
            .split(|c| *c == u16::from(b'/'))
            .rfind(|p| !p.is_empty());
        let name = match (cwd.is_empty(), last) {
            (false, Some(last)) => last.to_vec(),
            _ => units("Unknown"),
        };
        let model = text(hook, "model").cloned().unwrap_or_default();
        let mut o = Object::default();
        for (k, v) in [
            ("sessionId", Json::Str(id.clone())),
            ("projectPath", Json::Str(cwd)),
            ("projectName", Json::Str(name.clone())),
            ("title", s("")),
            ("status", s("idle")),
            ("animationState", s("Idle")),
            ("emote", Json::Null),
            ("startedAt", Json::Num(now)),
            ("lastActivityAt", Json::Num(now)),
            ("endedAt", Json::Null),
            ("currentPrompt", s("")),
            ("promptHistory", Json::Arr(Vec::new())),
            ("toolUsage", Json::Obj(Object::default())),
            ("totalToolCalls", Json::Num(0.0)),
            ("model", Json::Str(model)),
        ] {
            put(&mut o, k, v);
        }
        if let Some(cli) = text(hook, "cli_source") {
            put(&mut o, "cliSource", Json::Str(cli.clone()));
        }
        for (k, v) in [
            ("subagentCount", Json::Num(0.0)),
            ("toolLog", Json::Arr(Vec::new())),
            ("responseLog", Json::Arr(Vec::new())),
            ("events", Json::Arr(Vec::new())),
            ("archived", Json::Num(0.0)),
            ("source", hook_source(hook)),
            ("pendingTool", Json::Null),
            ("waitingDetail", Json::Null),
            ("cachedPid", Json::Null),
            ("queueCount", Json::Num(0.0)),
            ("terminalId", Json::Null),
            ("isExternal", Json::Bool(true)),
        ] {
            put(&mut o, k, v);
        }
        for key in ["transcript_path", "permission_mode"] {
            if let Some(v) = text(hook, key) {
                put(
                    &mut o,
                    if key == "transcript_path" {
                        "transcriptPath"
                    } else {
                        "permissionMode"
                    },
                    Json::Str(v.clone()),
                );
            }
        }
        let count = self.counters.get(&name).copied().unwrap_or(0.0) + 1.0;
        self.counters.insert(name, count);
        self.order.push(id.clone());
        self.sessions.insert(id.clone(), o);
        Some(())
    }

    /// `handleEvent`. `now` is the event's clock (ms). Returns what to write to SQLite.
    pub fn handle(&mut self, hook: &Object, now: f64) -> Persist {
        let mut persist = Persist::default();
        self.apply(hook, now, &mut persist);
        persist
    }

    /// Replaces every session (the auto-idle comparison feeds recorded states).
    pub fn load(&mut self, sessions: &Object) {
        self.order.clear();
        self.sessions.clear();
        for (id, v) in sessions.iter() {
            if let Json::Obj(o) = v {
                self.order.push(id.clone());
                self.sessions.insert(id, o.clone());
            }
        }
    }

    /// The session as last handled, for `db::upsert_session`.
    pub fn get(&self, id: &[u16]) -> Option<&Object> {
        self.sessions.get(id)
    }

    fn apply(&mut self, hook: &Object, now: f64, persist: &mut Persist) {
        let Some(id) = text(hook, "session_id").cloned() else {
            return;
        };
        let event = text(hook, "hook_event_name")
            .map(|e| String::from_utf16_lossy(e))
            .unwrap_or_default();
        if self.matched(hook, &id, &event, now).is_none() {
            return;
        }
        let counters = &self.counters;
        let Some(o) = self.sessions.get_mut(&id) else {
            return;
        };
        put(o, "lastActivityAt", Json::Num(now));
        if let Some(cli) = text(hook, "cli_source") {
            put(o, "cliSource", Json::Str(cli.clone()));
        }
        let mut detail = Vec::new();
        if event != "PreToolUse" {
            let runs = field(o, "subagents")
                .cloned()
                .unwrap_or(Json::Arr(Vec::new()));
            put(o, "subagents", runs);
        }
        let event_is = |names: &[&str]| names.contains(&event.as_str());
        if event == "PreCompact" {
            let trigger = match field(hook, "trigger") {
                Some(Json::Str(t)) if *t == units("auto") || *t == units("manual") => {
                    Json::Str(t.clone())
                }
                _ => Json::Null,
            };
            put(
                o,
                "compacting",
                obj(vec![("since", Json::Num(now)), ("trigger", trigger)]),
            );
        } else if truthy(field(o, "compacting")) && event_is(&COMPACTION_ENDS) {
            put(o, "compacting", Json::Null);
        }
        let cli = field(o, "cliSource").and_then(|c| {
            if let Json::Str(c) = c {
                Some(lower(c))
            } else {
                None
            }
        });
        if event == "Stop" {
            let claude = cli.as_deref().is_none_or(|c| c.is_empty() || c == "claude");
            let next = if claude { Json::Num(now) } else { Json::Null };
            if field(o, "stopHooksSince").unwrap_or(&Json::Null) != &next {
                put(o, "stopHooksSince", next);
            }
        } else if truthy(field(o, "stopHooksSince")) && event_is(&STOP_HOOK_ENDS) {
            put(o, "stopHooksSince", Json::Null);
        }
        if let Some(path) = text(hook, "transcript_path").cloned() {
            if field(o, "transcriptPath") != Some(&Json::Str(path.clone())) {
                put(o, "transcriptPath", Json::Str(path));
            }
        }
        if let Some(mode) = text(hook, "permission_mode").cloned() {
            if mode != units("plan") && field(o, "permissionMode") != Some(&Json::Str(mode.clone()))
            {
                put(o, "permissionMode", Json::Str(mode));
            }
        }
        let clear_tool = |o: &mut Object| {
            for k in ["pendingTool", "pendingToolDetail", "waitingDetail"] {
                put(o, k, Json::Null);
            }
        };
        match event.as_str() {
            "SessionStart" => {
                put(o, "status", s("idle"));
                put(o, "subagentCount", Json::Num(0.0));
                put(o, "backgroundTaskCount", Json::Num(0.0));
                put(o, "backgroundTasks", Json::Null);
                put(o, "animationState", s("Idle"));
                if let Some(m) = text(hook, "model") {
                    put(o, "model", Json::Str(m.clone()));
                }
                if let Some(m) = text(hook, "permission_mode") {
                    put(o, "permissionMode", Json::Str(m.clone()));
                }
                let source = text(hook, "source").cloned();
                if source.as_deref() != Some(&units("resume")[..])
                    && source.as_deref() != Some(&units("compact")[..])
                {
                    put(o, "pendingProceedAt", Json::Null);
                }
                let source = source.unwrap_or_else(|| units("startup"));
                detail = [units("Session started ("), source, units(")")].concat();
            }
            "UserPromptSubmit" => {
                put(o, "status", s("prompting"));
                put(o, "animationState", s("Walking"));
                put(o, "emote", s("Wave"));
                put(o, "pendingProceedAt", Json::Null);
                let prompt = text(hook, "prompt").cloned().unwrap_or_default();
                put(o, "currentPrompt", Json::Str(trim_current_prompt(&prompt)));
                persist.full_prompt = Some((prompt.clone(), now));
                let history = arr(o, "promptHistory");
                let entry = obj(vec![
                    ("text", Json::Str(truncate_text(&prompt, MAX_PROMPT_CHARS))),
                    ("timestamp", Json::Num(now)),
                ]);
                history.push(entry);
                let lengths: Vec<usize> = history
                    .iter()
                    .map(|p| match p {
                        Json::Obj(p) => text(p, "text").map_or(0, Vec::len),
                        _ => 0,
                    })
                    .collect();
                history.drain(..prompts_to_drop(&lengths));
                detail = prompt.iter().take(80).copied().collect();
                let title = text(o, "title").cloned().unwrap_or_default();
                let template =
                    title.starts_with(&units("Clone of ")) || title.starts_with(&units("Fork of "));
                if title.is_empty() || template {
                    let name = text(o, "projectName").cloned().unwrap_or_default();
                    let n = counters.get(&name).copied().unwrap_or(1.0);
                    put(
                        o,
                        "title",
                        Json::Str(crate::session_title::build_auto_title(&name, n, &prompt)),
                    );
                }
            }
            "PreToolUse" => {
                put(o, "status", s("working"));
                put(o, "animationState", s("Running"));
                let tool = text(hook, "tool_name")
                    .map(|t| String::from_utf16_lossy(t))
                    .unwrap_or_else(|| "Unknown".into());
                if let Some(Json::Obj(usage)) = o.get_mut(&units("toolUsage")) {
                    let n = match usage.get(&units(&tool)) {
                        Some(Json::Num(n)) => *n,
                        _ => 0.0,
                    };
                    usage.set(units(&tool), Json::Num(n + 1.0));
                }
                put(
                    o,
                    "totalToolCalls",
                    Json::Num(num(o, "totalToolCalls") + 1.0),
                );
                let input = field(hook, "tool_input");
                let summary = summarize(input, &tool);
                let full = input.and_then(|i| tool_input_detail(&tool, i, &summary));
                let runs = field(o, "subagents")
                    .cloned()
                    .unwrap_or(Json::Arr(Vec::new()));
                put(o, "subagents", runs);
                let mut entry = vec![
                    ("tool", s(&tool)),
                    ("input", Json::Str(summary.clone())),
                    ("timestamp", Json::Num(now)),
                ];
                if let Some(full) = full {
                    entry.push(("detail", Json::Str(full)));
                }
                let log = arr(o, "toolLog");
                log.push(obj(entry));
                if let Some(Json::Obj(stale)) =
                    stale_detail_index(log.len(), TOOL_DETAIL_KEEP).and_then(|i| log.get_mut(i))
                {
                    stale.remove(&units("detail"));
                }
                if log.len() > 200 {
                    log.remove(0);
                }
                detail = units(&tool);
                if watched(&tool) {
                    put(o, "pendingTool", s(&tool));
                    put(o, "pendingToolDetail", Json::Str(summary));
                } else {
                    put(o, "pendingTool", Json::Null);
                    put(o, "pendingToolDetail", Json::Null);
                }
            }
            "PostToolUse" => {
                clear_tool(o);
                put(o, "status", s("working"));
                let tool = text(hook, "tool_name")
                    .cloned()
                    .unwrap_or_else(|| units("Tool"));
                detail = [tool, units(" completed")].concat();
            }
            "Stop" => {
                clear_tool(o);
                let heavy =
                    num(o, "totalToolCalls") > 10.0 && field(o, "status") == Some(&s("working"));
                put(o, "status", s("waiting"));
                put(
                    o,
                    "animationState",
                    s(if heavy { "Dance" } else { "Waiting" }),
                );
                put(o, "emote", if heavy { Json::Null } else { s("ThumbsUp") });
                detail = units(if heavy {
                    "Heavy work done — ready for input"
                } else {
                    "Ready for your input"
                });
                let response = [
                    "response",
                    "last_assistant_message",
                    "message",
                    "stop_reason_str",
                ]
                .iter()
                .find_map(|k| text(hook, k))
                .cloned()
                .unwrap_or_default();
                put(o, "pendingProceedAt", Json::Null); // asksForProceed: not ported (no recorded case)
                if !response.is_empty() {
                    let log = arr(o, "responseLog");
                    log.push(obj(vec![
                        (
                            "text",
                            Json::Str(response.iter().take(2000).copied().collect()),
                        ),
                        ("timestamp", Json::Num(now)),
                    ]));
                    if log.len() > 50 {
                        log.remove(0);
                    }
                }
                put(o, "totalToolCalls", Json::Num(0.0));
                if let Some(Json::Arr(raw)) = field(hook, "background_tasks") {
                    let (subagents, shells) = crate::background_tasks::counts(raw);
                    put(o, "subagentCount", Json::Num(subagents as f64));
                    put(o, "backgroundTaskCount", Json::Num(shells as f64));
                    let listed = crate::background_tasks::to_background_tasks(
                        raw,
                        field(o, "backgroundTasks"),
                        now,
                    );
                    put(o, "backgroundTasks", listed);
                }
            }
            "SubagentStop" => {
                put(
                    o,
                    "subagentCount",
                    Json::Num((num(o, "subagentCount") - 1.0).max(0.0)),
                );
                detail = units("Subagent finished");
            }
            "PostToolUseFailure" => {
                clear_tool(o);
                put(o, "status", s("working"));
                let tool = text(hook, "tool_name")
                    .cloned()
                    .unwrap_or_else(|| units("Tool"));
                let error = text(hook, "error").cloned();
                let reason = error
                    .clone()
                    .or_else(|| text(hook, "message").cloned())
                    .unwrap_or_else(|| units("Failed"));
                if let Some(Json::Obj(entry)) = arr(o, "toolLog").iter_mut().rev().find(|e| matches!(e, Json::Obj(e) if text(e, "tool") == Some(&tool) && field(e, "agentId").is_none())) {
                    if !truthy(field(entry, "failed")) {
                        put(entry, "failed", Json::Bool(true));
                        put(entry, "error", Json::Str(reason));
                    }
                }
                let suffix = error
                    .map(|e| [units(": "), e.into_iter().take(80).collect()].concat())
                    .unwrap_or_default();
                detail = [tool, units(" failed"), suffix].concat();
            }
            "PreCompact" => detail = units("Context compaction starting"),
            "PostCompact" => detail = units("Context compaction completed"),
            "Notification" => {
                // The permission_prompt branch needs a tool call in flight in `events`: not ported.
                detail = text(hook, "message")
                    .or_else(|| text(hook, "title"))
                    .cloned()
                    .unwrap_or_else(|| units("Notification"));
            }
            "SessionEnd" => {
                let reason = text(hook, "reason").cloned();
                if reason.as_deref() == Some(&units("clear")[..]) {
                    put(o, "status", s("idle"));
                    put(o, "animationState", s("Idle"));
                    put(o, "waitingDetail", Json::Null);
                    put(o, "pendingProceedAt", Json::Null);
                    put(o, "subagentCount", Json::Num(0.0));
                    put(o, "backgroundTaskCount", Json::Num(0.0));
                    put(o, "backgroundTasks", Json::Null);
                    detail = units("Conversation cleared (/clear)");
                } else {
                    put(o, "status", s("ended"));
                    put(
                        o,
                        "animationState",
                        s(if truthy(field(o, "asleepAt")) {
                            "Idle"
                        } else {
                            "Death"
                        }),
                    );
                    put(o, "endedAt", Json::Num(now));
                    put(o, "pendingProceedAt", Json::Null);
                    put(o, "subagentCount", Json::Num(0.0));
                    put(o, "backgroundTaskCount", Json::Num(0.0));
                    put(o, "backgroundTasks", Json::Null);
                    detail = [
                        units("Session ended ("),
                        reason.unwrap_or_else(|| units("unknown")),
                        units(")"),
                    ]
                    .concat();
                    put(o, "cachedPid", Json::Null);
                }
            }
            _ => {}
        }
        let events = arr(o, "events");
        events.push(obj(vec![
            ("type", Json::Str(units(&event))),
            ("timestamp", Json::Num(now)),
            ("detail", Json::Str(detail)),
        ]));
        if events.len() > 50 {
            events.remove(0);
        }
        // DB_PERSIST_EVENTS
        persist.upsert =
            ["SessionStart", "UserPromptSubmit", "Stop", "SessionEnd"].contains(&event.as_str());
        persist.session_id = id;
    }

    /// One pass of `startAutoIdle`'s 10 s interval at `now` (`server/autoIdleManager.ts`): at most one
    /// decay per session. Returns the ids whose change is announced (`onChange`). Not ported: the
    /// timer-approval spinner check (no Rust session has `approvalSource: 'timer'` yet) and the
    /// terminal's last output (no Rust session has a dashboard terminal yet: always quiet).
    pub fn tick(&mut self, now: f64) -> Vec<Units> {
        let mut announce = Vec::new();
        for id in &self.order {
            let Some(o) = self.sessions.get_mut(id) else {
                continue;
            };
            let status = text(o, "status")
                .map(|t| String::from_utf16_lossy(t))
                .unwrap_or_default();
            if status == "ended" || status == "idle" {
                continue;
            }
            // JS `now - lastActivityAt`: null counts as 0, anything else non-numeric is NaN.
            let elapsed = now
                - match field(o, "lastActivityAt") {
                    Some(Json::Num(n)) => *n,
                    Some(Json::Null) => 0.0,
                    _ => f64::NAN,
                };
            let dialog_open = match field(o, "pendingRequest") {
                Some(Json::Obj(r)) => matches!(
                    text(r, "source")
                        .map(|t| String::from_utf16_lossy(t))
                        .as_deref(),
                    Some("permission_request" | "pre_tool_use")
                ),
                _ => false,
            };
            let to_idle_quiet = |o: &mut Object| {
                put(o, "status", s("idle"));
                put(o, "animationState", s("Idle"));
                put(o, "emote", Json::Null);
                for k in ["pendingTool", "pendingToolDetail", "waitingDetail"] {
                    put(o, k, Json::Null);
                }
            };
            match status.as_str() {
                "approval" if elapsed > AUTO_IDLE_APPROVAL && !dialog_open => to_idle_quiet(o),
                "input" if elapsed > AUTO_IDLE_INPUT => to_idle_quiet(o),
                "prompting" => {
                    if elapsed > AUTO_IDLE_PROMPTING {
                        put(o, "status", s("waiting"));
                        put(o, "animationState", s("Waiting"));
                        put(o, "emote", Json::Null);
                        announce.push(id.clone());
                    }
                }
                "waiting" => {
                    if elapsed > AUTO_IDLE_WAITING {
                        put(o, "status", s("idle"));
                        put(o, "animationState", s("Idle"));
                        put(o, "emote", Json::Null);
                        announce.push(id.clone());
                    }
                }
                "approval" | "input" | "connecting" => {}
                _ if elapsed > AUTO_IDLE_WORKING => {
                    put(o, "status", s("idle"));
                    put(o, "animationState", s("Idle"));
                    put(o, "emote", Json::Null);
                }
                _ => {}
            }
        }
        announce
    }

    /// `getAllSessions()`: every session keyed by its id, in insertion order.
    pub fn all(&self) -> Json {
        let mut out = Object::default();
        for id in &self.order {
            if let Some(o) = self.sessions.get(id) {
                out.set(id.clone(), Json::Obj(o.clone()));
            }
        }
        Json::Obj(out)
    }
}
