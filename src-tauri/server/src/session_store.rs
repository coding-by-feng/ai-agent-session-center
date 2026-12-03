//! `server/sessionStore.ts` `handleEvent`; which card a hook belongs to is `session_matcher.rs`.
//! Sessions are JS objects in JS key order, changed in the TypeScript's order, so `/api/sessions`
//! prints the same.
//!
//! Not ported yet: `stripCentralLaunch` (a start-up command that names a central's flags is not kept at all).
use std::collections::HashMap;

use liteplus_jsjson::{units, Json, Object, Units};

use crate::pending_requests::{self as requests, Next, Request};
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
    /// `replacesId`: the card's old id when this event re-keyed it (alias it, migrate its rows).
    pub replaces: Option<Units>,
    /// Other cards of the hook's terminal whose `startHeard: false` it cleared (`hearTerminal` announces them).
    pub also_changed: Vec<Units>,
    /// Cards that went (`session_removed`): the connecting one a re-keyed card absorbed.
    pub removed: Vec<Units>,
    /// The session's team, announced after its update (`team_update`).
    pub team: Option<Json>,
    /// The reads of the transcript this hook asks for.
    pub checks: Vec<crate::turns::Check>,
    /// Whose plan limits the card shows (`attachPlanUsage`).
    pub plan: Option<crate::plan_usage::Cli>,
    /// The terminal whose turn ended, to watch for Claude's suggested next prompt.
    pub turn_ended: Option<Units>,
}

/// A plain local terminal launch, as `createTerminalSession` reads its config.
pub struct TerminalCard {
    pub terminal_id: String,
    pub host: String,
    pub username: String,
    /// The rest of the login (`sshConfig`): a local launch carries what it was given too.
    pub port: f64,
    pub auth_method: String,
    pub key_path: Option<String>,
    /// The launch folder as given (`~` kept), for `sshConfig.workingDir`.
    pub working_dir: String,
    /// The same folder with `~` expanded, for `projectPath`.
    pub work_dir: String,
    pub home: String,
    pub title: Option<Units>,
    pub command: String,
    /// `config.permissionMode`, `config.model` and `config.effortLevel`, as the route accepted them.
    pub permission_mode: Option<String>,
    pub model: Option<String>,
    pub effort_level: Option<String>,
    /// `config.startupCommand` (a workspace restore's raw line), kept on the card as `startupCommand`.
    pub startup_command: Option<String>,
    /// A fork's or clone's origin, as it was asked for.
    pub fork_of: Option<String>,
    /// An AI popup, with the look it takes from its origin.
    pub floating: bool,
    pub character_model: Option<String>,
    pub restore: Restore,
}

/// What a workspace restore (or a phone) says about the new card.
#[derive(Default)]
pub struct Restore {
    pub ops_terminal: Option<String>,
    /// A phone's new folder: the person answers its trust question on every relaunch.
    pub ask_trust: bool,
    pub pinned: bool,
    pub pin_order: Option<f64>,
    /// `ownAlertLevel`.
    pub alert_level: Option<String>,
    pub hands_off: bool,
    pub lite: bool,
    pub accent_color: Option<String>,
    pub remark: Option<String>,
    pub fork: bool,
    pub remote_visible: Option<bool>,
}

#[derive(Default)]
pub struct Store {
    pub(crate) order: Vec<Units>,
    pub(crate) sessions: HashMap<Units, Object>,
    pub(crate) counters: HashMap<Units, f64>,
    pub teams: crate::team_manager::Teams,
    /// Each session's `pendingRequest` with its input key (Node's WeakMap).
    pub(crate) requests: HashMap<Units, Request>,
    /// `statusUnderSubagentDialog`: the status a session returns to when a subagent's dialog closes.
    pub under_dialog: HashMap<Units, Json>,
    /// `pendingBySession`: Agent/Task descriptions waiting for their SubagentStart.
    pub(crate) spawns: HashMap<Units, crate::subagent_tracker::Pending>,
    /// `pendingToolTimers`: when each session's approval guess fires.
    pub(crate) approval_due: HashMap<Units, f64>,
    /// `getPromptsForSession`: a session's saved prompts (text, time), oldest first, when SQLite is on.
    pub prompt_source: Option<PromptSource>,
    /// `restartedAwayTerminals`: a terminal a restart closed → its card, and until when its hooks drop.
    pub(crate) restarted_away: HashMap<Units, (Units, f64)>,
    /// `heardTerminals`: the terminals whose CLI sent a hook.
    heard: std::collections::HashSet<Units>,
    /// `getTerminalOutputTail`: what a terminal last printed.
    pub output_tail: Option<OutputTail>,
    /// `terminalLastOutputAt`: when it last printed.
    pub last_output: Option<LastOutput>,
    /// What `matchSession` keeps beside the cards (`session_matcher.rs`).
    pub matching: crate::session_matcher::MatchState,
    /// The running turn of each card.
    pub(crate) turns: crate::turns::Turns,
    /// Each CLI's plan limits.
    pub plans: crate::plan_usage::Plans,
}

pub type OutputTail = Box<dyn Fn(&[u16]) -> Option<String> + Send>;
pub type LastOutput = Box<dyn Fn(&[u16]) -> Option<f64> + Send>;

/// Reads a session's saved prompts, for the restore on `SessionStart`.
pub type PromptSource = Box<dyn Fn(&[u16]) -> Vec<(Units, f64)> + Send>;

/// `TOOL_CATEGORIES` → (timeout ms, waiting status), for `getToolTimeout` / `getWaitingStatus`.
fn tool_category(tool: &str) -> Option<(f64, &'static str)> {
    match tool {
        "Read" | "Write" | "Edit" | "Grep" | "Glob" | "NotebookEdit" => Some((3000.0, "approval")),
        "AskUserQuestion" | "EnterPlanMode" | "ExitPlanMode" => Some((3000.0, "input")),
        "WebFetch" | "WebSearch" => Some((15000.0, "approval")),
        "Bash" | "Task" => Some((8000.0, "approval")),
        _ => None,
    }
}

/// `getWaitingLabel`.
fn waiting_label(tool: &str, detail: &Units) -> Option<Units> {
    let (_, status) = tool_category(tool)?;
    let label = match (status, tool) {
        ("approval", _) if detail.is_empty() => format!("Approve {tool}"),
        ("approval", _) => {
            return Some([units(&format!("Approve {tool}: ")), detail.clone()].concat())
        }
        (_, "AskUserQuestion") => "Waiting for your answer".into(),
        (_, "EnterPlanMode") => "Review plan mode request".into(),
        (_, "ExitPlanMode") => "Review plan".into(),
        _ => format!("Waiting for input on {tool}"),
    };
    Some(units(&label))
}

/// `mayAwaitApproval`: modes that never prompt arm no timer for approval-type tools.
fn may_await_approval(tool: &str, mode: Option<&Units>) -> bool {
    let never = mode
        .is_some_and(|m| [units("bypassPermissions"), units("dontAsk"), units("auto")].contains(m));
    !never || tool_category(tool).map(|(_, st)| st) != Some("approval")
}

/// The session's runs as a list (`session.subagents ?? []`).
pub(crate) fn runs_of(o: &Object) -> Vec<Json> {
    match field(o, "subagents") {
        Some(Json::Arr(a)) => a.clone(),
        _ => Vec::new(),
    }
}

pub(crate) fn new_uuid() -> Units {
    units(&uuid::Uuid::new_v4().to_string())
}

/// `toolCallInFlight(session.events)`.
fn tool_call_in_flight(events: Option<&Json>) -> bool {
    let Some(Json::Arr(events)) = events else {
        return false;
    };
    for e in events.iter().rev() {
        let t = match e {
            Json::Obj(e) => text(e, "type")
                .map(|t| String::from_utf16_lossy(t))
                .unwrap_or_default(),
            _ => String::new(),
        };
        if t == "PreToolUse" || t == "PermissionRequest" {
            return true;
        }
        if [
            "PostToolUse",
            "PostToolUseFailure",
            "Stop",
            "UserPromptSubmit",
            "SessionStart",
            "SessionEnd",
        ]
        .contains(&t.as_str())
        {
            return false;
        }
    }
    false
}

pub(crate) fn s(text: &str) -> Json {
    Json::Str(units(text))
}
pub(crate) fn field<'a>(o: &'a Object, key: &str) -> Option<&'a Json> {
    o.get(&units(key))
}
pub(crate) fn put(o: &mut Object, key: &str, value: Json) {
    o.set(units(key), value);
}
/// A non-empty string field (`hookData.x` truthy and a string).
pub(crate) fn text<'a>(o: &'a Object, key: &str) -> Option<&'a Units> {
    match field(o, key) {
        Some(Json::Str(t)) if !t.is_empty() => Some(t),
        _ => None,
    }
}
pub(crate) fn truthy(v: Option<&Json>) -> bool {
    match v {
        None | Some(Json::Null) | Some(Json::Bool(false)) => false,
        Some(Json::Num(n)) => *n != 0.0 && !n.is_nan(),
        Some(Json::Str(t)) => !t.is_empty(),
        _ => true,
    }
}
pub(crate) fn num(o: &Object, key: &str) -> f64 {
    match field(o, key) {
        Some(Json::Num(n)) => *n,
        _ => 0.0,
    }
}
pub(crate) fn arr<'a>(o: &'a mut Object, key: &str) -> &'a mut Vec<Json> {
    if !matches!(field(o, key), Some(Json::Arr(_))) {
        put(o, key, Json::Arr(Vec::new()));
    }
    match o.get_mut(&units(key)) {
        Some(Json::Arr(a)) => a,
        _ => unreachable!("INFALLIBLE: set to an array just above"),
    }
}
pub(crate) fn obj(pairs: Vec<(&str, Json)>) -> Json {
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
pub(crate) fn hook_source(hook: &Object) -> Json {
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
    let i = match input {
        Some(Json::Obj(i)) => i,
        // A truthy non-object reads as an object with no fields; the default branch prints it.
        Some(v) if truthy(Some(v)) => {
            return match tool {
                "Grep" => units(" in cwd"),
                "Read" | "Write" | "Edit" | "Bash" | "Glob" | "WebFetch" | "Task" => Vec::new(),
                _ => liteplus_jsjson::stringify(v)
                    .into_iter()
                    .take(100)
                    .collect(),
            };
        }
        _ => return Vec::new(),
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
const COMPACTION_ENDS: [&str; 7] = [
    "PostCompact",
    "SessionStart",
    "UserPromptSubmit",
    "PreToolUse",
    "Stop",
    "SessionEnd",
    "AgentTurnComplete",
];

impl Store {
    /// `clearPendingRequest`: the card no longer waits on this request; false when it waits on another or none.
    pub fn clear_pending_request(&mut self, id: &[u16], request: &[u16]) -> bool {
        let Some(o) = self.sessions.get_mut(id) else {
            return false;
        };
        let waits = match o.get(&units("pendingRequest")) {
            Some(Json::Obj(p)) => matches!(p.get(&units("id")), Some(Json::Str(r)) if r == request),
            _ => false,
        };
        if waits {
            put(o, "pendingRequest", Json::Null);
            // Node's WeakMap entry goes with the object it was keyed on.
            self.requests.remove(id);
        }
        waits
    }

    /// `terminalHeard`: a hook has come from this terminal.
    pub fn is_heard(&self, terminal: &[u16]) -> bool {
        self.heard.contains(terminal)
    }

    /// The terminal-exit callback: the card that owns the terminal (its id is the terminal's), else
    /// the first card using it as its agent or ops terminal, lets it go. Returns that card's id.
    pub fn terminal_exited(&mut self, terminal_id: &str) -> Option<Units> {
        let tid = units(terminal_id);
        let is = |o: &Object, k: &str| text(o, k).is_some_and(|v| *v == tid);
        let mut fallback: Option<(Units, bool)> = None;
        let mut owner: Option<Units> = None;
        for id in self.ids() {
            let Some(o) = self.sessions.get(&id) else {
                continue;
            };
            if is(o, "terminalId") {
                if is(o, "sessionId") {
                    owner = Some(id);
                    break;
                }
                fallback.get_or_insert((id, false));
            } else if is(o, "opsTerminalId") {
                fallback.get_or_insert((id, true));
            }
        }
        let (id, ops) = owner.map(|id| (id, false)).or(fallback)?;
        let o = self.sessions.get_mut(&id)?;
        if ops {
            put(o, "opsTerminalId", Json::Null);
        } else {
            put(o, "lastTerminalId", Json::Str(tid));
            put(o, "terminalId", Json::Null);
            put(o, "pendingRequest", Json::Null);
            self.requests.remove(&id);
        }
        Some(id)
    }

    /// A new card's optional fields, in Node's order (`model` keeps its place).
    fn put_restored(&self, o: &mut Object, t: &TerminalCard) {
        let r = &t.restore;
        let on = Json::Bool(true);
        let level = r.alert_level.as_deref();
        let pin = || {
            r.pin_order
                .unwrap_or_else(|| crate::session_edits::next_pin_order(self))
        };
        let fork = r.fork || t.fork_of.is_some();
        let origin = t.fork_of.as_deref().filter(|id| fork && !id.is_empty());
        let full = |v: &Option<String>| v.as_deref().filter(|t| !t.is_empty()).map(s);
        let shared = r.remote_visible.map(Json::Bool);
        let shared = shared.or_else(|| self.matching.share_new.then(|| on.clone()));
        for (key, value) in [
            ("pinned", r.pinned.then(|| on.clone())),
            ("pinOrder", r.pinned.then(|| Json::Num(pin()))),
            ("alertLevel", level.map(s)),
            ("muted", (level == Some("silent")).then(|| on.clone())),
            (
                "alerted",
                matches!(level, Some("loud" | "urgent")).then(|| on.clone()),
            ),
            ("handsOff", r.hands_off.then(|| on.clone())),
            ("hookLevel", r.lite.then(|| s("lite"))),
            ("accentColor", full(&r.accent_color)),
            ("characterModel", full(&t.character_model)),
            ("remark", full(&r.remark)),
            ("effortLevel", full(&t.effort_level)),
            ("model", full(&t.model)),
            ("isFork", fork.then(|| on.clone())),
            ("originSessionId", origin.map(s)),
            ("isFloating", t.floating.then(|| on.clone())),
            ("remoteVisible", shared),
        ] {
            if let Some(value) = value {
                put(o, key, value);
            }
        }
    }

    /// `createTerminalSession` for a new card (no session owns the terminal yet): the `connecting`
    /// card a dashboard terminal shows until its agent's first hook (Priority 1) re-keys it.
    pub fn create_terminal_session(&mut self, t: &TerminalCard, now: f64) -> &Object {
        let work_dir = units(&t.work_dir);
        let project = if t.work_dir == t.home {
            units("Home")
        } else {
            t.work_dir
                .split('/')
                .rfind(|p| !p.is_empty())
                .map_or_else(|| units("SSH Session"), units)
        };
        let title = t
            .title
            .clone()
            .unwrap_or_else(|| units(&format!("{}:{}", t.host, t.work_dir)));
        let mut event = Object::default();
        put(&mut event, "type", s("TerminalCreated"));
        put(&mut event, "detail", s(&format!("SSH \u{2192} {}", t.host)));
        put(&mut event, "timestamp", Json::Num(now));
        let mut o = Object::default();
        let id = units(&t.terminal_id);
        for (k, v) in [
            ("sessionId", Json::Str(id.clone())),
            ("projectPath", Json::Str(work_dir)),
            ("projectName", Json::Str(project)),
            ("title", Json::Str(title)),
            ("status", s("connecting")),
            ("animationState", s("Walking")),
            ("emote", s("Wave")),
            ("startedAt", Json::Num(now)),
            ("lastActivityAt", Json::Num(now)),
            ("endedAt", Json::Null),
            ("currentPrompt", s("")),
            ("promptHistory", Json::Arr(Vec::new())),
            ("toolUsage", Json::Obj(Object::default())),
            ("totalToolCalls", Json::Num(0.0)),
            ("model", s("")),
            ("subagentCount", Json::Num(0.0)),
            ("toolLog", Json::Arr(Vec::new())),
            ("responseLog", Json::Arr(Vec::new())),
            ("events", Json::Arr(vec![Json::Obj(event)])),
            ("archived", Json::Num(0.0)),
            ("source", s("ssh")),
            ("pendingTool", Json::Null),
            ("waitingDetail", Json::Null),
            ("cachedPid", Json::Null),
            ("queueCount", Json::Num(0.0)),
            ("terminalId", Json::Str(id.clone())),
            (
                "opsTerminalId",
                t.restore.ops_terminal.as_deref().map_or(Json::Null, s),
            ),
            (
                "hadOpsTerminal",
                Json::Bool(t.restore.ops_terminal.is_some()),
            ),
            ("sshHost", s(&t.host)),
            ("sshCommand", s(&t.command)),
        ] {
            put(&mut o, k, v);
        }
        if let Some(cli) = agent_kind_of_command(&t.command) {
            put(&mut o, "cliSource", s(cli));
        }
        if let Some(startup) = &t.startup_command {
            put(&mut o, "startupCommand", s(startup));
        }
        put(
            &mut o,
            "permissionMode",
            t.permission_mode
                .as_deref()
                .filter(|m| !m.is_empty())
                .map_or(Json::Null, s),
        );
        let mut ssh = Object::default();
        for (k, v) in [
            ("host", s(&t.host)),
            ("port", Json::Num(if t.port == 0.0 { 22.0 } else { t.port })),
            ("username", s(&t.username)), // undefined on a copy of a card with no login
            (
                "authMethod",
                s(if t.auth_method.is_empty() {
                    "key"
                } else {
                    &t.auth_method
                }),
            ),
            ("workingDir", s(&t.working_dir)),
            ("command", s(&t.command)),
        ] {
            if k != "username" || !t.username.is_empty() {
                put(&mut ssh, k, v);
            }
            if let (Some(key), "authMethod") = (&t.key_path, k) {
                put(&mut ssh, "privateKeyPath", s(key));
            }
        }
        if t.restore.ask_trust {
            put(&mut ssh, "autoConfirmTrust", Json::Bool(false));
        }
        put(&mut o, "sshConfig", Json::Obj(ssh));
        self.put_restored(&mut o, t);
        self.order.retain(|x| *x != id);
        self.order.push(id.clone());
        self.sessions.insert(id.clone(), o);
        self.attach_plan(&id, now);
        &self.sessions[&id]
    }

    /// `handleEvent`. `now` is the event's clock (ms). Returns what to write to SQLite.
    pub fn handle(&mut self, hook: &Object, now: f64) -> Persist {
        let mut persist = Persist::default();
        self.apply(hook, now, &mut persist);
        if !persist.session_id.is_empty() {
            self.hear(hook, &mut persist);
            persist.team = self.teams.of(&persist.session_id);
        }
        persist
    }

    /// `matchSession` alone, for its comparison with Node's: the card's id and the id it replaced.
    pub fn match_only(&mut self, hook: &Object, now: f64) -> Option<(Units, Option<Units>)> {
        let id = text(hook, "session_id").cloned()?;
        let event = text(hook, "hook_event_name").map(|e| String::from_utf16_lossy(e))?;
        self.matched(hook, &id, &event, now)
    }

    /// The per-project title counters.
    pub fn counters(&self) -> HashMap<Units, f64> {
        self.counters.clone()
    }

    /// `hearTerminal`, as `handleEvent` calls it: a hook from the card's own terminal (or one naming none,
    /// unless it names only a tty) hears that terminal, and no card of it keeps `startHeard: false`.
    fn hear(&mut self, hook: &Object, persist: &mut Persist) {
        let Some(o) = self.sessions.get(&persist.session_id) else {
            return;
        };
        let truthy = |j: Option<&Json>| match j {
            None | Some(Json::Null) | Some(Json::Bool(false)) => false,
            Some(Json::Str(t)) => !t.is_empty(),
            Some(Json::Num(n)) => *n != 0.0 && !n.is_nan(),
            Some(_) => true,
        };
        let hook_terminal = field(hook, "agent_terminal_id");
        let tty_only = !truthy(hook_terminal)
            && matches!(field(hook, "tty_path"), Some(Json::Str(t)) if !t.is_empty());
        let card_terminal = field(o, "terminalId");
        let same = match (hook_terminal, card_terminal) {
            (Some(Json::Str(h)), Some(Json::Str(c))) => h == c,
            _ => false,
        };
        if tty_only || !(!truthy(hook_terminal) || !truthy(card_terminal) || same) {
            return;
        }
        // `session.terminalId ?? hookTerminal`.
        let terminal = match card_terminal {
            None | Some(Json::Null) => hook_terminal,
            other => other,
        };
        let Some(Json::Str(terminal)) = terminal.filter(|t| truthy(Some(t))).cloned() else {
            return;
        };
        self.heard.insert(terminal.clone());
        for (id, s) in self.sessions.iter_mut() {
            let of_terminal =
                matches!(field(s, "terminalId"), Some(Json::Str(t)) if *t == terminal);
            if of_terminal && matches!(field(s, "startHeard"), Some(Json::Bool(false))) {
                s.remove(&units("startHeard"));
                if *id != persist.session_id {
                    persist.also_changed.push(id.clone());
                }
            }
        }
    }

    /// `leaveConnecting`: the card a terminal launch made, still `connecting` when its timeout fires,
    /// turns idle. A claude/codex card whose terminal sent no hook is marked `startHeard: false`
    /// unless `at_input`: a Codex known to wait at its input is heard. A card with no model
    /// takes the one in its command's `--model`. Returns whether the card changed.
    pub fn leave_connecting(&mut self, terminal_id: &str, command: &str, at_input: bool) -> bool {
        let key = units(terminal_id);
        let heard = self.heard.contains(&key);
        let Some(o) = self.sessions.get_mut(&key) else {
            return false;
        };
        if !matches!(field(o, "status"), Some(Json::Str(s)) if *s == units("connecting")) {
            return false;
        }
        put(o, "status", Json::Str(units("idle")));
        if is_agent_cli_command(command) && !heard {
            match at_input {
                true => drop(self.heard.insert(key.clone())),
                false => put(o, "startHeard", Json::Bool(false)),
            }
        }
        put(o, "animationState", Json::Str(units("Idle")));
        put(o, "emote", Json::Null);
        let has_model = matches!(field(o, "model"), Some(Json::Str(m)) if !m.is_empty());
        if !has_model {
            let model = crate::launch_line::extract_model_from_command(command);
            put(o, "model", Json::Str(units(&model)));
        }
        true
    }

    /// Replaces every session with these, in this order (a restart's saved cards).
    pub fn load_ordered(&mut self, cards: Vec<(Units, Object)>) {
        self.order.clear();
        self.sessions.clear();
        for (id, o) in cards {
            self.order.push(id.clone());
            self.sessions.insert(id, o);
        }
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

    /// A session to change in place (the setters in `session_edits.rs`).
    pub fn get_mut(&mut self, id: &[u16]) -> Option<&mut Object> {
        self.sessions.get_mut(id)
    }

    /// `deleteSessionFromMemory`: the card and everything kept for it (its dialog, approval timer,
    /// pending request and waiting subagent spawns). The project's title counter stays, as in Node.
    pub fn remove(&mut self, id: &[u16]) -> bool {
        if self.sessions.remove(id).is_none() {
            return false;
        }
        self.order.retain(|x| x != id);
        self.requests.remove(id);
        self.under_dialog.remove(id);
        self.turns.forget(id);
        self.spawns.remove(id);
        self.approval_due.remove(id);
        true
    }

    /// `killSession` (its agent terminal is closed, its id still on the card): the card stays, ended and archived. Returns
    /// the ops terminal to close.
    pub fn kill_session(&mut self, id: &Units, now: f64) -> Option<Units> {
        let o = self.sessions.get_mut(id)?;
        let ops = text(o, "opsTerminalId").cloned();
        if ops.is_some() {
            put(o, "opsTerminalId", Json::Null);
        }
        put(o, "status", s("ended"));
        put(o, "animationState", s("Death"));
        put(o, "archived", Json::Num(1.0));
        put(o, "pendingRequest", Json::Null);
        put(o, "lastActivityAt", Json::Num(now));
        put(o, "endedAt", Json::Num(now));
        let runs = crate::subagent_tracker::end_all(runs_of(o), now);
        put(o, "subagents", Json::Arr(runs));
        let pid = num(o, "cachedPid");
        if pid != 0.0 {
            put(o, "cachedPid", Json::Null);
        }
        if field(o, "source") == Some(&s("ssh")) {
            let terminal = field(o, "terminalId").cloned().unwrap_or(Json::Null);
            put(o, "isHistorical", Json::Bool(true));
            put(o, "lastTerminalId", terminal);
            put(o, "terminalId", Json::Null);
        }
        self.requests.remove(id);
        self.approval_due.remove(id);
        if pid != 0.0 {
            let heir = self.order.iter().find(|k| {
                self.sessions.get(*k).is_some_and(|o| {
                    num(o, "cachedPid") == pid && field(o, "status") != Some(&s("ended"))
                })
            });
            match heir {
                Some(heir) => self
                    .matching
                    .pid_to_session
                    .insert(pid as i64, heir.clone()),
                None => self.matching.pid_to_session.remove(&(pid as i64)),
            };
        }
        ops
    }

    /// `deleteSessionFromMemory` (the aliases are the caller's).
    pub fn delete_session(&mut self, id: &Units, now: f64) -> bool {
        let pid = self.sessions.get(id).map_or(0.0, |o| num(o, "cachedPid"));
        if pid != 0.0 {
            self.matching.pid_to_session.remove(&(pid as i64));
        }
        if self.sessions.contains_key(id) {
            self.leave_team(id, now);
        }
        self.remove(id)
    }

    /// `clearAllSessions`: every card; returns how many there were.
    pub fn clear(&mut self) -> usize {
        let n = self.sessions.len();
        for id in self.ids() {
            let pid = self.sessions.get(&id).map_or(0.0, |o| num(o, "cachedPid"));
            self.matching.pid_to_session.remove(&(pid as i64));
            self.remove(&id);
        }
        self.order.clear();
        n
    }

    /// Every session id, in insertion order (Node's `sessions.values()` order).
    pub fn ids(&self) -> Vec<Units> {
        self.order
            .iter()
            .filter(|id| self.sessions.contains_key(*id))
            .cloned()
            .collect()
    }

    fn apply(&mut self, hook: &Object, now: f64, persist: &mut Persist) {
        let Some(id) = text(hook, "session_id").cloned() else {
            return;
        };
        let event = text(hook, "hook_event_name")
            .map(|e| String::from_utf16_lossy(e))
            .unwrap_or_default();
        let Some((id, replaces)) = self.matched(hook, &id, &event, now) else {
            return;
        };
        persist.replaces = replaces;
        if let (Some(_), Some(cwd)) = (&persist.replaces, text(hook, "cwd")) {
            persist.removed.extend(self.absorb_orphan(&id, cwd));
        }
        if let Some(o) = self.sessions.get_mut(&id) {
            Self::auto_revive(o, &event, now);
        }
        let counters = &self.counters;
        let prompt_source = &self.prompt_source;
        let Some(o) = self.sessions.get_mut(&id) else {
            return;
        };
        put(o, "lastActivityAt", Json::Num(now));
        // First occurrence wins; a subagent session's own command is meaningless.
        let no_parent = !truthy(field(hook, "parent_session_id"));
        if let Some(command) = text(hook, "startup_command").filter(|_| no_parent) {
            let command = String::from_utf16_lossy(command);
            let central =
                command.contains("AASC_MCP_TOKEN") || command.contains("mcp_servers.aasc.");
            if !central && !truthy(field(o, "startupCommand")) {
                let kept = crate::launch_line::sanitize_model_in_command(&command);
                let kept = crate::launch_line::typable_args(&kept);
                put(o, "startupCommand", s(&kept));
            }
        }
        if let Some(cli) = text(hook, "cli_source") {
            put(o, "cliSource", Json::Str(cli.clone()));
        } else if text(o, "cliSource").is_none() {
            match agent_kind_of_command(&launch_command(o)) {
                Some(kind) => put(o, "cliSource", s(kind)),
                None => {
                    o.remove(&units("cliSource"));
                }
            }
        }
        let resets = |key: &str| match key {
            "interruption" => [
                "UserPromptSubmit",
                "PreToolUse",
                "PostToolUse",
                "SessionStart",
            ]
            .contains(&event.as_str()),
            "promptSuggestion" => [
                "UserPromptSubmit",
                "PreToolUse",
                "SessionStart",
                "Stop",
                "SessionEnd",
            ]
            .contains(&event.as_str()),
            _ => ["UserPromptSubmit", "SessionStart"].contains(&event.as_str()),
        };
        for key in ["interruption", "promptSuggestion", "userCancelledAt"] {
            if truthy(field(o, key)) && resets(key) {
                put(o, key, Json::Null);
            }
        }
        self.turns.note(&id, &event, hook, now);
        let mut said = false;
        let mut detail = Vec::new();
        if event != "PreToolUse" {
            let pending = self.spawns.entry(id.clone()).or_default();
            let (runs, _) =
                crate::subagent_tracker::track(runs_of(o), pending, &event, hook, None, now);
            put(o, "subagents", Json::Arr(runs));
        }
        // nextPendingRequest
        let request_before = self.requests.get(&id).cloned();
        let req_cli = requests::cli_of(field(o, "cliSource"));
        if let Next::Set(r) = requests::next(
            request_before.as_ref(),
            &event,
            hook,
            req_cli,
            now,
            &mut new_uuid,
        ) {
            put(
                o,
                "pendingRequest",
                r.as_ref()
                    .map_or(Json::Null, |r| Json::Obj(r.value.clone())),
            );
            match r {
                Some(r) => self.requests.insert(id.clone(), r),
                None => self.requests.remove(&id),
            };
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
            let claude = !is_codex_session(o)
                && cli.as_deref().is_none_or(|c| c.is_empty() || c == "claude");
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
        let status_before = field(o, "status").cloned().unwrap_or(Json::Null);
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
                // An SSH card's folder is the one its agent reports (the launch's `~` was this Mac's).
                if let Some(cwd) = text(hook, "cwd").cloned() {
                    if field(o, "source") == Some(&s("ssh")) && text(o, "projectPath") != Some(&cwd)
                    {
                        let name = cwd
                            .split(|u| *u == u16::from(b'/'))
                            .rfind(|p| !p.is_empty());
                        let name = name.map(<[u16]>::to_vec);
                        put(o, "projectPath", Json::Str(cwd));
                        if let Some(name) = name {
                            put(o, "projectName", Json::Str(name));
                        }
                    }
                }
                // A card whose history was cleared (a workspace restore's clear-all, a deleted card
                // coming back) gets its prompts back from SQLite, through the live prompt caps.
                let empty = arr(o, "promptHistory").is_empty();
                if let Some(read) = prompt_source.as_ref().filter(|_| empty) {
                    // By the id the hook named: a fork's first hook carries its origin's.
                    let named = text(hook, "session_id").unwrap_or(&id);
                    let saved = read(named);
                    if !saved.is_empty() {
                        let history: Vec<Json> = saved
                            .into_iter()
                            .map(|(t, at)| {
                                obj(vec![
                                    ("text", Json::Str(truncate_text(&t, MAX_PROMPT_CHARS))),
                                    ("timestamp", Json::Num(at)),
                                ])
                            })
                            .collect();
                        let lengths: Vec<usize> = history
                            .iter()
                            .map(|p| match p {
                                Json::Obj(p) => text(p, "text").map_or(0, Vec::len),
                                _ => 0,
                            })
                            .collect();
                        let keep = history[prompts_to_drop(&lengths)..].to_vec();
                        put(o, "promptHistory", Json::Arr(keep));
                    }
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
                let pending = self.spawns.entry(id.clone()).or_default();
                let (runs, agent) = crate::subagent_tracker::track(
                    runs_of(o),
                    pending,
                    &event,
                    hook,
                    Some(&summary),
                    now,
                );
                put(o, "subagents", Json::Arr(runs));
                let mut entry = vec![
                    ("tool", s(&tool)),
                    ("input", Json::Str(summary.clone())),
                    ("timestamp", Json::Num(now)),
                ];
                if let Some(full) = full {
                    entry.push(("detail", Json::Str(full)));
                }
                if let Some(agent) = agent {
                    entry.push(("agentId", Json::Str(agent)));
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
                self.approval_due.remove(&id);
                if watched(&tool) {
                    let mode = text(hook, "permission_mode")
                        .or_else(|| text(o, "permissionMode"))
                        .cloned();
                    if may_await_approval(&tool, mode.as_ref()) {
                        let (timeout, _) = tool_category(&tool).unwrap_or((0.0, "approval"));
                        self.approval_due.insert(id.clone(), now + timeout);
                    }
                    put(o, "pendingTool", s(&tool));
                    put(o, "pendingToolDetail", Json::Str(summary));
                } else {
                    put(o, "pendingTool", Json::Null);
                    put(o, "pendingToolDetail", Json::Null);
                }
            }
            "PostToolUse" => {
                self.approval_due.remove(&id);
                clear_tool(o);
                put(o, "status", s("working"));
                let tool = text(hook, "tool_name")
                    .cloned()
                    .unwrap_or_else(|| units("Tool"));
                detail = [tool, units(" completed")].concat();
            }
            "Stop" => {
                self.approval_due.remove(&id);
                clear_tool(o);
                let heavy =
                    num(o, "totalToolCalls") > 10.0 && field(o, "status") == Some(&s("working"));
                put(o, "status", s("waiting"));
                let shown = text(o, "terminalId").filter(|t| !t.is_empty());
                persist.turn_ended = shown.filter(|_| !is_codex_session(o)).cloned();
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
                let response = match is_codex_session(o) {
                    true => crate::proceed_request::strip_codex_memory_citation(&response),
                    false => response,
                };
                let asks = crate::proceed_request::asks_for_proceed(&response);
                let at = if asks { Json::Num(now) } else { Json::Null };
                put(o, "pendingProceedAt", at);
                said = !response.is_empty();
                if said {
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
            "SubagentStart" => {
                put(o, "subagentCount", Json::Num(num(o, "subagentCount") + 1.0));
                put(o, "emote", s("Jump"));
                let spawned = crate::subagent_tracker::identity(hook);
                let kind = spawned
                    .as_ref()
                    .and_then(|i| i.kind.clone())
                    .or_else(|| text(hook, "agent_type").cloned())
                    .unwrap_or_else(|| units("unknown"));
                let sid = spawned
                    .map(|i| i.id)
                    .or_else(|| text(hook, "agent_id").cloned());
                let name = text(hook, "agent_name").cloned();
                let mut d = [units("Subagent spawned ("), kind].concat();
                if let Some(n) = &name {
                    d.extend(units(" "));
                    d.extend(n);
                }
                if let Some(sid) = sid {
                    d.extend(units(" #"));
                    d.extend(sid.iter().take(8));
                }
                d.extend(units(")"));
                detail = d;
                if let Some(n) = name {
                    put(o, "lastSubagentName", Json::Str(n));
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
                self.approval_due.remove(&id);
                clear_tool(o);
                put(o, "status", s("working"));
                let tool = text(hook, "tool_name")
                    .cloned()
                    .unwrap_or_else(|| units("Tool"));
                let failed_by = crate::subagent_tracker::identity(hook).map(|i| i.id);
                let error = text(hook, "error").cloned();
                let reason = error
                    .clone()
                    .or_else(|| text(hook, "message").cloned())
                    .unwrap_or_else(|| units("Failed"));
                if let Some(Json::Obj(entry)) = arr(o, "toolLog").iter_mut().rev().find(|e| matches!(e, Json::Obj(e) if text(e, "tool") == Some(&tool) && field(e, "agentId").cloned() == failed_by.clone().map(Json::Str))) {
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
            "PermissionRequest" => {
                self.approval_due.remove(&id);
                clear_tool(o);
                let tool = text(hook, "tool_name")
                    .cloned()
                    .unwrap_or_else(|| units("Unknown"));
                put(o, "status", s("approval"));
                put(o, "approvalSource", s("permission_request"));
                put(o, "animationState", s("Waiting"));
                let wait = match field(hook, "tool_input") {
                    Some(input) if truthy(Some(input)) => {
                        let name = String::from_utf16_lossy(&tool);
                        [
                            units("Approve "),
                            tool.clone(),
                            units(": "),
                            summarize(Some(input), &name),
                        ]
                        .concat()
                    }
                    _ => [units("Approve "), tool.clone()].concat(),
                };
                put(o, "waitingDetail", Json::Str(wait));
                detail = [units("Permission request: "), tool].concat();
            }
            "PreCompact" => detail = units("Context compaction starting"),
            "PostCompact" => detail = units("Context compaction completed"),
            "Notification" => {
                let message = text(hook, "message").cloned();
                detail = message
                    .clone()
                    .or_else(|| text(hook, "title").cloned())
                    .unwrap_or_else(|| units("Notification"));
                if field(hook, "notification_type") == Some(&s("permission_prompt"))
                    && field(o, "status") == Some(&s("working"))
                    && tool_call_in_flight(field(o, "events"))
                {
                    self.approval_due.remove(&id);
                    put(o, "status", s("approval"));
                    put(o, "approvalSource", s("notification"));
                    let tool =
                        text(o, "pendingTool")
                            .cloned()
                            .or_else(|| match field(o, "toolLog") {
                                Some(Json::Arr(log)) => match log.last() {
                                    Some(Json::Obj(e)) => text(e, "tool").cloned(),
                                    _ => None,
                                },
                                _ => None,
                            });
                    let tool = tool.unwrap_or_else(|| units("Unknown"));
                    let current = self.requests.get(&id);
                    match requests::guess(
                        current,
                        &tool,
                        "notification",
                        req_cli,
                        now,
                        &mut new_uuid,
                    ) {
                        Some(r) => {
                            put(o, "pendingRequest", Json::Obj(r.value.clone()));
                            self.requests.insert(id.clone(), r);
                        }
                        None => put(
                            o,
                            "pendingRequest",
                            current.map_or(Json::Null, |r| Json::Obj(r.value.clone())),
                        ),
                    }
                    put(o, "animationState", s("Waiting"));
                    put(
                        o,
                        "waitingDetail",
                        Json::Str(message.unwrap_or_else(|| units("Approval needed"))),
                    );
                }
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
                    let pid = num(o, "cachedPid");
                    if pid != 0.0 {
                        self.matching.pid_to_session.remove(&(pid as i64));
                    }
                    put(o, "cachedPid", Json::Null);
                    // A dashboard terminal's card stays; the PTY shell outlives the agent.
                    if text(o, "source").is_some_and(|v| *v == units("ssh")) {
                        let terminal = field(o, "terminalId").cloned().unwrap_or(Json::Null);
                        put(o, "isHistorical", Json::Bool(true));
                        put(o, "lastTerminalId", terminal);
                    }
                }
            }
            _ => {}
        }
        detail.extend(self.team_step(&id, &event, hook, now));
        self.hold_for_subagent_dialog(&id, &event, request_before.as_ref(), status_before);
        let Some(o) = self.sessions.get_mut(&id) else {
            return;
        };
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
        persist.checks = self.turns.checks(&id, o, &event, hook, said);
        persist.plan = self.attach_plan(&id, now);
        persist.session_id = id;
    }

    /// One pass of `startAutoIdle`'s 10 s interval at `now` (`server/autoIdleManager.ts`): at most one
    /// decay per session. Returns the ids whose change is announced (`onChange`). A
    /// prompt whose terminal still prints is a live turn, and a working spinner undoes a timer's guess.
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
            let screen = || {
                let terminal = text(o, "terminalId")?;
                self.output_tail.as_ref()?(terminal)
            };
            let guessed = status == "approval" && field(o, "approvalSource") == Some(&s("timer"));
            let disproved =
                guessed && screen().is_some_and(|t| crate::screen::dialog_closed_and_busy(&t));
            let printed = text(o, "terminalId").and_then(|t| self.last_output.as_ref()?(t));
            let quiet = printed.map_or(f64::INFINITY, |at| now - at);
            match status.as_str() {
                "approval" if disproved => {
                    put(o, "status", s("working"));
                    put(o, "animationState", s("Running"));
                    for k in ["approvalSource", "pendingRequest", "waitingDetail"] {
                        put(o, k, Json::Null);
                    }
                    self.requests.remove(id);
                    announce.push(id.clone());
                }
                "approval" if elapsed > AUTO_IDLE_APPROVAL && !dialog_open => to_idle_quiet(o),
                "input" if elapsed > AUTO_IDLE_INPUT => to_idle_quiet(o),
                "prompting" => {
                    if elapsed > AUTO_IDLE_PROMPTING && quiet > AUTO_IDLE_PROMPTING {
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

    /// `startApprovalTimer`'s timer, alone.
    pub fn arm_approval(&mut self, id: Units, at: f64) {
        self.approval_due.insert(id, at);
    }

    /// The approval timers due at `now` (`startApprovalTimer`'s callback): a session still working
    /// on the same pending tool becomes approval / input with a guessed request. Returns the
    /// sessions changed (Node broadcasts them). A busy spinner, or a
    /// Bash/Task whose agent's pid is known, is left alone: Node's `hasChildProcesses` is true with and
    /// without children, since `pgrep` exits 1 when it finds none.
    pub fn fire_approval_timers(&mut self, now: f64) -> Vec<Units> {
        let due: Vec<Units> = self
            .approval_due
            .iter()
            .filter(|(_, at)| **at <= now)
            .map(|(id, _)| id.clone())
            .collect();
        let mut changed = Vec::new();
        for id in due {
            self.approval_due.remove(&id);
            let Some(o) = self.sessions.get_mut(&id) else {
                continue;
            };
            let Some(tool) = text(o, "pendingTool").cloned() else {
                continue;
            };
            if field(o, "status") != Some(&s("working")) {
                continue;
            }
            let shown = text(o, "terminalId").and_then(|t| self.output_tail.as_ref()?(t));
            if shown.is_some_and(|t| crate::screen::agent_busy(&t)) {
                continue;
            }
            let name = String::from_utf16_lossy(&tool);
            if ["Bash", "Task"].contains(&name.as_str()) && num(o, "cachedPid") > 0.0 {
                continue;
            }
            let status = tool_category(&name).map_or("approval", |(_, st)| st);
            put(o, "status", s(status));
            put(o, "approvalSource", s("timer"));
            let cli = requests::cli_of(field(o, "cliSource"));
            let current = self.requests.get(&id);
            match requests::guess(current, &tool, "timer", cli, now, &mut new_uuid) {
                Some(r) => {
                    put(o, "pendingRequest", Json::Obj(r.value.clone()));
                    self.requests.insert(id.clone(), r);
                }
                None => put(
                    o,
                    "pendingRequest",
                    current.map_or(Json::Null, |r| Json::Obj(r.value.clone())),
                ),
            }
            put(o, "animationState", s("Waiting"));
            let detail = text(o, "pendingToolDetail").cloned().unwrap_or_default();
            put(
                o,
                "waitingDetail",
                waiting_label(&name, &detail).map_or(Json::Null, Json::Str),
            );
            changed.push(id);
        }
        changed
    }

    /// `holdForSubagentDialog`: a background subagent's open dialog keeps the session in approval;
    /// when it closes, the status it held back comes back.
    pub(crate) fn hold_for_subagent_dialog(
        &mut self,
        id: &Units,
        event: &str,
        before: Option<&Request>,
        status_before: Json,
    ) {
        let Some(o) = self.sessions.get_mut(id) else {
            return;
        };
        if field(o, "status") == Some(&s("ended")) {
            return;
        }
        let asking = self
            .requests
            .get(id)
            .filter(|r| r.value.get(&units("agentId")).is_some());
        if let Some(asking) = asking {
            if Some(asking) != before && status_before != s("approval") {
                self.under_dialog.insert(id.clone(), status_before);
            }
            if field(o, "status") != Some(&s("approval")) {
                self.under_dialog.insert(
                    id.clone(),
                    field(o, "status").cloned().unwrap_or(Json::Null),
                );
                put(o, "status", s("approval"));
                put(o, "approvalSource", s("permission_request"));
                put(o, "animationState", s("Waiting"));
                if !truthy(field(o, "waitingDetail")) {
                    let tool = text(&asking.value, "tool").cloned().unwrap_or_default();
                    put(
                        o,
                        "waitingDetail",
                        Json::Str([units("Approve "), tool].concat()),
                    );
                }
            }
            return;
        }
        let from_subagent = before.is_some_and(|r| r.value.get(&units("agentId")).is_some());
        if from_subagent
            && field(o, "status") == Some(&s("approval"))
            && status_before == s("approval")
            && event != "PermissionRequest"
        {
            let under = self
                .under_dialog
                .get(id)
                .cloned()
                .unwrap_or_else(|| s("working"));
            let animation = if under == s("working") {
                "Running"
            } else if under == s("idle") {
                "Idle"
            } else {
                "Waiting"
            };
            put(o, "status", under);
            put(o, "animationState", s(animation));
            put(o, "waitingDetail", Json::Null);
        }
        self.under_dialog.remove(id);
    }

    /// Every card.
    pub fn list(&self) -> impl Iterator<Item = (&Units, &Object)> {
        self.sessions.iter()
    }

    /// `getSessionIdByTerminalId`.
    pub fn on_terminal(&self, terminal: &Units) -> Option<Units> {
        let is = |o: &Object, key: &str| text(o, key) == Some(terminal);
        let on = |o: &&Object| is(o, "terminalId") || is(o, "opsTerminalId");
        let cards = self.order.iter().filter_map(|id| self.sessions.get(id));
        let card = cards.into_iter().find(on)?;
        text(card, "sessionId").cloned()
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

/// `agentKindOfCommand`: the agent a launch line starts (its first word, path and case dropped).
/// `/^(?:\S*\/)?(?:claude|codex)(?:\s|$)/`: the launches that wait 30 s for a hook (others 3 s).
pub fn is_agent_cli_command(command: &str) -> bool {
    let word: String = command
        .chars()
        .take_while(|c| !crate::launch_line::is_js_space(*c))
        .collect();
    let base = word.rsplit('/').next().unwrap_or(&word);
    base == "claude" || base == "codex"
}

/// `CODEX_COMMAND_RE`.
pub fn is_codex_command(command: &str) -> bool {
    is_agent_cli_command(command) && {
        let word = command.split(crate::launch_line::is_js_space).next();
        word.is_some_and(|w| w.ends_with("codex"))
    }
}

/// `startupCommand || sshCommand || sshConfig?.command`.
pub(crate) fn launch_command(o: &Object) -> String {
    let nested = match field(o, "sshConfig") {
        Some(Json::Obj(c)) => text(c, "command"),
        _ => None,
    };
    text(o, "startupCommand")
        .or_else(|| text(o, "sshCommand"))
        .or(nested)
        .map(|t| String::from_utf16_lossy(t))
        .unwrap_or_default()
}

/// `isCodexSession`.
pub(crate) fn is_codex_session(o: &Object) -> bool {
    let first = launch_command(o).to_lowercase();
    let first = first.split_whitespace().next().unwrap_or_default();
    text(o, "cliSource").is_some_and(|c| lower(c) == "codex")
        || first == "codex"
        || first.ends_with("/codex")
}

pub fn agent_kind_of_command(command: &str) -> Option<&'static str> {
    let first = command
        .split(crate::launch_line::is_js_space)
        .find(|w| !w.is_empty())?;
    let word = first.rsplit('/').next().unwrap_or(first).to_lowercase();
    [
        ("claude", "claude"),
        ("codex", "codex"),
        ("opencode", "opencode"),
        ("agy", "antigravity"),
    ]
    .into_iter()
    .find(|(cmd, _)| *cmd == word)
    .map(|(_, id)| id)
}

#[cfg(test)]
mod terminal_tests {
    use super::*;

    fn card(id: &str, command: &str, model: Option<&str>) -> TerminalCard {
        TerminalCard {
            terminal_id: id.into(),
            host: "localhost".into(),
            username: "local".into(),
            port: 22.0,
            auth_method: "key".into(),
            key_path: None,
            working_dir: "/w/p".into(),
            work_dir: "/w/p".into(),
            home: "/h".into(),
            title: None,
            command: command.into(),
            permission_mode: None,
            model: model.map(str::to_string),
            effort_level: None,
            startup_command: None,
            fork_of: None,
            floating: false,
            character_model: None,
            restore: Restore::default(),
        }
    }

    #[test]
    fn leaving_connecting_marks_an_unheard_agent_and_a_hook_clears_it() {
        let mut store = Store::default();
        store.create_terminal_session(&card("term-a", "claude --model opus", None), 1.0);
        store.create_terminal_session(&card("term-b", "bash -l", None), 1.0);
        store.create_terminal_session(&card("term-c", "/x/claude", Some("sonnet")), 1.0);
        assert!(store.leave_connecting("term-a", "claude --model opus", false));
        assert!(
            !store.leave_connecting("term-a", "claude --model opus", false),
            "only once"
        );
        let a = store.get(&units("term-a")).expect("card");
        assert_eq!(text(a, "status"), Some(&units("idle")));
        assert_eq!(field(a, "startHeard"), Some(&Json::Bool(false)));
        assert_eq!(text(a, "model"), Some(&units("opus")));
        assert_eq!(field(a, "emote"), Some(&Json::Null));
        // A shell is never marked; a card with a model keeps it.
        assert!(store.leave_connecting("term-b", "bash -l", false));
        assert_eq!(
            field(store.get(&units("term-b")).expect("card"), "startHeard"),
            None
        );
        // A terminal already heard is not marked.
        store.handle(&hook(r#"{"session_id":"term-c","hook_event_name":"Notification","agent_terminal_id":"term-c"}"#), 2.0);
        assert!(store.leave_connecting("term-c", "/x/claude", false));
        let c = store.get(&units("term-c")).expect("card");
        assert_eq!(field(c, "startHeard"), None);
        assert_eq!(text(c, "model"), Some(&units("sonnet")));
        // The marked card's own terminal's hook clears its mark; a tty-only hook does not.
        store.handle(&hook(r#"{"session_id":"term-a","hook_event_name":"Notification","tty_path":"/dev/ttys9"}"#), 3.0);
        assert_eq!(
            field(store.get(&units("term-a")).expect("card"), "startHeard"),
            Some(&Json::Bool(false))
        );
        store.handle(&hook(r#"{"session_id":"term-a","hook_event_name":"Notification","agent_terminal_id":"term-a"}"#), 4.0);
        assert_eq!(
            field(store.get(&units("term-a")).expect("card"), "startHeard"),
            None
        );
    }

    fn hook(json: &str) -> Object {
        match liteplus_jsjson::parse(&units(json)) {
            Some(Json::Obj(o)) => o,
            _ => Object::default(),
        }
    }

    #[test]
    fn priority_one_takes_over_the_connecting_card() {
        let mut store = Store::default();
        let card = TerminalCard {
            terminal_id: "term-1-a".into(),
            host: "localhost".into(),
            username: "local".into(),
            port: 22.0,
            auth_method: "key".into(),
            key_path: None,
            working_dir: "/w/proj".into(),
            work_dir: "/w/proj".into(),
            home: "/h".into(),
            title: Some(units("Alpha")),
            command: "claude".into(),
            permission_mode: None,
            model: None,
            effort_level: None,
            startup_command: None,
            fork_of: None,
            floating: false,
            character_model: None,
            restore: Restore::default(),
        };
        let o = store.create_terminal_session(&card, 5.0);
        assert_eq!(text(o, "status"), Some(&units("connecting")));
        assert_eq!(text(o, "cliSource"), Some(&units("claude")));
        // A teardown leaves the card alone (any other hook would adopt it: Priority 4.5).
        let p = store.handle(&hook(r#"{"session_id":"u1","hook_event_name":"Stop","agent_terminal_id":"term-1-a","tty_path":"/dev/ttys1","cwd":"/w/proj"}"#), 6.0);
        assert_eq!(p.replaces, None);
        assert!(store.get(&units("term-1-a")).is_some());
        let p = store.handle(&hook(r#"{"session_id":"u2","hook_event_name":"SessionStart","agent_terminal_id":"term-1-a","tty_path":"/dev/ttys2","cwd":"/w/proj"}"#), 7.0);
        assert_eq!(p.replaces, Some(units("term-1-a")));
        assert!(store.get(&units("term-1-a")).is_none());
        let o = store.get(&units("u2")).expect("re-keyed");
        assert_eq!(text(o, "sessionId"), Some(&units("u2")));
        assert_eq!(text(o, "title"), Some(&units("Alpha")));
        assert_eq!(store.ids().last(), Some(&units("u2")));
    }

    #[test]
    fn terminal_exit_unlinks_the_owner_first() {
        let mut store = Store::default();
        let card = |id: &str| TerminalCard {
            terminal_id: id.into(),
            host: "localhost".into(),
            username: "u".into(),
            port: 22.0,
            auth_method: "key".into(),
            key_path: None,
            working_dir: "/w".into(),
            work_dir: "/w".into(),
            home: "/h".into(),
            title: None,
            command: "claude".into(),
            permission_mode: None,
            model: None,
            effort_level: None,
            startup_command: None,
            fork_of: None,
            floating: false,
            character_model: None,
            restore: Restore::default(),
        };
        store.create_terminal_session(&card("term-2"), 1.0);
        store.create_terminal_session(&card("term-3"), 1.0);
        // A later card that took term-3 over (not its owner) is only the fallback.
        if let Some(o) = store.get_mut(&units("term-2")) {
            put(o, "terminalId", s("term-3"));
        }
        assert_eq!(store.terminal_exited("term-3"), Some(units("term-3")));
        let o = store.get(&units("term-3")).expect("card");
        assert_eq!(field(o, "terminalId"), Some(&Json::Null));
        assert_eq!(text(o, "lastTerminalId"), Some(&units("term-3")));
        assert_eq!(store.terminal_exited("term-3"), Some(units("term-2")));
        assert_eq!(store.terminal_exited("term-9"), None);
    }

    #[test]
    fn kinds_from_the_first_word() {
        assert_eq!(
            agent_kind_of_command("/usr/bin/Claude --resume x"),
            Some("claude")
        );
        assert_eq!(agent_kind_of_command("agy"), Some("antigravity"));
        assert_eq!(agent_kind_of_command("bash"), None);
        assert_eq!(agent_kind_of_command("  "), None);
    }
}
