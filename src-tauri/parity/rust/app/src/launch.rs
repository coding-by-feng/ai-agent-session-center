//! Switched mode's `POST /api/terminals`, for plainly local requests: a new session of any kind, here or over SSH.
//! A body the schema refuses is Node's to answer. A central is started as a plain session.
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

use axum::body::Body;
use axum::extract::{Request, State};
use axum::response::{IntoResponse, Response};
use liteplus_jsjson::{Json, Object, Units, parse, units};
use liteplus_server::launch_kinds::strip_central;
use liteplus_server::launch_line as ll;
use liteplus_server::session_store::{Restore, TerminalCard, agent_kind_of_command};
use liteplus_server::ssh::{self, Login, Quoting};
use liteplus_server::{relaunch, text16};

use crate::native::{STORE, json, now_ms};
use crate::original::{self, Original};
use crate::terminals::{self, AfterStart, Fresh, Listed, Typed, str_field};

/// A create's body carries a restored screen.
const MAX_BODY: usize = 50 * 1024 * 1024;
const MAX_PREFILL: usize = 48 * 1024 * 1024;
const GIVE_UP: std::time::Duration = std::time::Duration::from_secs(30);
const LEVELS: [&str; 5] = ["silent", "quiet", "normal", "loud", "urgent"];
const EFFORTS: [&str; 7] = [
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
    "ultracode",
];

/// `projectNameCounters`: the auto-title count per project name (`autoSessionName`).
static NAME_COUNTERS: LazyLock<Mutex<HashMap<String, u64>>> = LazyLock::new(Default::default);

/// `autoSessionName`: `<project> #<n>`, counting launches per project name.
pub fn auto_session_name(work_dir: &str, home: &str) -> String {
    let last = || work_dir.split('/').rfind(|p| !p.is_empty());
    let project = match work_dir == home {
        true => "Home",
        false => last().unwrap_or("Session"),
    };
    let n = NAME_COUNTERS.lock().map_or(1, |mut c| {
        let n = c.entry(project.to_string()).or_insert(0);
        *n += 1;
        *n
    });
    format!("{project} #{n}")
}

fn archived(o: &Object) -> bool {
    !matches!(
        o.get(&units("archived")),
        None | Some(Json::Num(0.0)) | Some(Json::Bool(false)) | Some(Json::Null)
    )
}

fn live(o: &Object) -> bool {
    str_field(o, "status").as_deref() != Some("ended") && !archived(o)
}

/// `findActiveSessionByConfig`: a live card for the same folder, host and command (and title, when one is asked for).
fn active_by_config(
    work_dir: &str,
    host: &str,
    command: &str,
    title: Option<&str>,
) -> Option<(Units, bool)> {
    let store = STORE.lock().ok()?;
    let full = |o: &Object, k: &str| str_field(o, k).filter(|t| !t.is_empty());
    store.ids().into_iter().find_map(|id| {
        let o = store.get(&id)?;
        let same = live(o)
            && str_field(o, "projectPath").as_deref() == Some(work_dir)
            && full(o, "sshHost").as_deref().unwrap_or("localhost") == host
            && full(o, "sshCommand").as_deref().unwrap_or("claude") == command
            && title.is_none_or(|t| str_field(o, "title").as_deref() == Some(t));
        same.then(|| (id.clone(), str_field(o, "terminalId").is_some()))
    })
}

/// `getSession(id)` (aliases followed, as `followSessionAlias`) when the card is live.
fn live_by_id(id: &str) -> Option<(Units, bool)> {
    let aliases = crate::native::ALIASES.lock().ok()?.clone();
    let store = STORE.lock().ok()?;
    let found = liteplus_server::session_alias::follow(
        id,
        |k| store.get(&units(k)).is_some(),
        |k| aliases.get(k).cloned(),
    )?;
    let o = store.get(&units(&found)).filter(|o| live(o))?;
    Some((units(&found), str_field(o, "terminalId").is_some()))
}

/// The schema's checks; a body that fails one is Node's 400 (a name tmux can't have: its 500).
fn valid(o: &Object) -> bool {
    let text = |k: &str, ok: &dyn Fn(&str) -> bool| match o.get(&units(k)) {
        None => true,
        Some(Json::Str(t)) => ok(&String::from_utf16_lossy(t)),
        Some(_) => false,
    };
    let short = |max: usize| move |t: &str| t.encode_utf16().count() <= max;
    let word = |max: usize, extra: &'static str| {
        move |t: &str| {
            (1..=max).contains(&t.len())
                && t.chars()
                    .all(|c| c.is_ascii_alphanumeric() || extra.contains(c))
        }
    };
    let flag = |k: &str| matches!(o.get(&units(k)), None | Some(Json::Bool(_)));
    text("host", &|t| ssh::no_shell_meta(t, 255))
        && text("username", &ssh::valid_username)
        && text("password", &short(256))
        && text("privateKeyPath", &|_| true)
        && text("authMethod", &|t| ["key", "password"].contains(&t))
        && text("workingDir", &|t| {
            short(1024)(t) && ssh::no_shell_meta(t.strip_prefix('~').unwrap_or(t), usize::MAX)
        })
        && text("command", &|t| ssh::no_shell_meta(t, 512))
        && text("apiKey", &short(512))
        && text("tmuxSession", &word(128, "_.-"))
        && text("remoteControlName", &word(100, "_.-"))
        && text("resumeSessionId", &word(200, "_-"))
        && text("label", &|_| true)
        && [
            ("sessionTitle", 500),
            ("originalSessionId", 200),
            ("originSessionId", 200),
            ("startupCommand", 1024),
            ("permissionMode", 100),
            ("accentColor", 50),
            ("characterModel", 100),
            ("remark", 200),
        ]
        .iter()
        .all(|(k, max)| text(k, &short(*max)))
        && match o.get(&units("port")) {
            None => true,
            Some(Json::Num(n)) => n.fract() == 0.0 && (1.0..=65535.0).contains(n),
            Some(_) => false,
        }
        && [
            "useTmux",
            "enableOpsTerminal",
            "forceNew",
            "requireExistingDir",
            "remoteVisible",
            "pinned",
            "muted",
            "handsOff",
            "alerted",
            "isFork",
            "isFloating",
        ]
        .iter()
        .all(|k| flag(k))
        && matches!(
            o.get(&units("autoConfirmTrust")),
            None | Some(Json::Bool(false))
        )
        && match o.get(&units("central")) {
            None => true,
            Some(Json::Obj(c)) => valid_central(c),
            Some(_) => false,
        }
}

/// `centralRequestSchema`.
fn valid_central(c: &Object) -> bool {
    let kind = str_field(c, "kind");
    matches!(kind.as_deref(), Some("global" | "room" | "project"))
        && match c.get(&units("scopeRef")) {
            None | Some(Json::Null) => true,
            Some(Json::Str(t)) => t.len() <= 1024,
            Some(_) => false,
        }
        && match c.get(&units("centralId")) {
            None => true,
            Some(Json::Str(t)) => is_uuid(&String::from_utf16_lossy(t)),
            Some(_) => false,
        }
}

/// Zod's `z.uuid()`: RFC 9562's versions and variants, or all zeros or all f's.
fn is_uuid(t: &str) -> bool {
    let at = |i: usize| t.as_bytes().get(i).map_or(b' ', u8::to_ascii_lowercase);
    let rfc = matches!(at(14), b'1'..=b'8') && matches!(at(19), b'8' | b'9' | b'a' | b'b');
    let all = |c: u8| t.bytes().all(|b| b == b'-' || b == c);
    t.len() == 36 && ll::has_session_uuid(t) && (rfc || all(b'0') || all(b'f'))
}

fn quoted(text: &str) -> String {
    String::from_utf16_lossy(&liteplus_jsjson::stringify(&Json::Str(units(text))))
}

fn refuse(status: axum::http::StatusCode, why: &str) -> Response {
    let body = format!("{{\"success\":false,\"error\":{}}}", quoted(why));
    (status, json(body)).into_response()
}

/// `_lastUsedUsername`, or this computer's own.
static LAST_USERNAME: Mutex<Option<String>> = Mutex::new(None);

fn username_for(asked: Option<String>) -> String {
    // `userInfo().username`: the account, whatever `$USER` says.
    let own = || ssh::account().unwrap_or_else(|| "local".into());
    let Ok(mut last) = LAST_USERNAME.lock() else {
        return asked.unwrap_or_else(own);
    };
    let name = asked.or_else(|| last.clone()).unwrap_or_else(own);
    *last = Some(name.clone());
    name
}

/// What the body asks for, read as the schema and the route read it.
struct Ask {
    login: Login,
    remote: bool,
    /// As given (`~` kept), and expanded.
    working_dir: String,
    work_dir: String,
    password: Option<String>,
    api_key: Option<String>,
    /// `config.command`: empty for a plain shell or a startup command.
    command: String,
    startup: Option<String>,
    resume: Option<String>,
    original: Option<String>,
    /// A central was asked for: a card that only runs the same command is not it.
    central: bool,
    title: Option<String>,
    permission_mode: Option<String>,
    model: Option<String>,
    effort: Option<String>,
    remote_control: Option<String>,
    tmux_session: Option<String>,
    use_tmux: bool,
    force: bool,
    paced: bool,
    ops: bool,
    prefill: Option<String>,
    fork_of: Option<String>,
    floating: bool,
    character_model: Option<String>,
    restore: Restore,
}

fn ask(o: &Object) -> Ask {
    let text = |k: &str| str_field(o, k);
    let full = |k: &str| text(k).filter(|t| !t.is_empty());
    let on = |k: &str| matches!(o.get(&units(k)), Some(Json::Bool(true)));
    let host = text("host").filter(|h| !ssh::is_this_computer(h));
    let remote = host.is_some();
    let working_dir = full("workingDir").unwrap_or_else(|| "~".into());
    let work_dir = match working_dir.strip_prefix('~') {
        Some(rest) => format!("{}{rest}", terminals::home()),
        None => working_dir.clone(),
    };
    let model = full("model").filter(|m| {
        m.len() <= 100
            && m.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    });
    let level = text("alertLevel").filter(|l| LEVELS.contains(&l.as_str()));
    // `ownAlertLevel`: its own level, else the older switches as one.
    let level = level
        .or_else(|| on("alerted").then(|| "loud".into()))
        .or_else(|| on("muted").then(|| "silent".into()));
    let pin_order = match o.get(&units("pinOrder")) {
        Some(Json::Num(n)) if n.fract() == 0.0 && (1.0..=100_000.0).contains(n) => Some(*n),
        _ => None,
    };
    Ask {
        login: Login {
            host: host.unwrap_or_else(|| "localhost".into()),
            port: match o.get(&units("port")) {
                Some(Json::Num(n)) => *n,
                _ => 22.0,
            },
            username: username_for(text("username")),
            auth_method: text("authMethod").unwrap_or_else(|| "key".into()),
            key_path: text("privateKeyPath"),
        },
        remote,
        working_dir,
        work_dir,
        password: text("password"),
        api_key: full("apiKey"),
        command: text("command").unwrap_or_else(|| "claude".into()),
        startup: full("startupCommand")
            .map(|c| strip_central(&ll::edited_start(&c, None, ll::sanitize_model_in_command)))
            .filter(|c| !c.is_empty()),
        resume: full("resumeSessionId"),
        original: full("originalSessionId"),
        title: full("sessionTitle").map(|t| ll::without_marks(&t)),
        permission_mode: full("permissionMode"),
        model,
        effort: text("effortLevel").filter(|e| EFFORTS.contains(&e.as_str())),
        remote_control: text("remoteControlName"),
        tmux_session: text("tmuxSession"),
        use_tmux: on("useTmux"),
        force: on("forceNew"),
        central: o.get(&units("central")).is_some(),
        paced: on("restoreBatch"),
        ops: on("enableOpsTerminal"),
        prefill: full("prefillOutput").filter(|p| p.len() <= MAX_PREFILL),
        fork_of: full("originSessionId").filter(|_| on("isFork")),
        floating: on("isFloating"),
        character_model: full("characterModel"),
        restore: Restore {
            ops_terminal: None,
            ask_trust: o.get(&units("autoConfirmTrust")).is_some(),
            pinned: on("pinned"),
            pin_order,
            alert_level: level,
            hands_off: on("handsOff"),
            lite: text("hookLevel").as_deref() == Some("lite"),
            accent_color: full("accentColor"),
            remark: full("remark"),
            fork: on("isFork"),
            remote_visible: match o.get(&units("remoteVisible")) {
                Some(Json::Bool(b)) => Some(*b),
                _ => None,
            },
        },
    }
}

/// The card `buildResumeCommand` is given.
fn resumed_card(a: &Ask) -> Object {
    let command = match a.command.as_str() {
        "" => "claude",
        command => command,
    };
    let mut card = text16::object([
        ("sshCommand", text16::text(command)),
        (
            "sshConfig",
            Json::Obj(text16::object([("command", text16::text(command))])),
        ),
    ]);
    for (key, value) in [
        ("startupCommand", &a.startup),
        ("permissionMode", &a.permission_mode),
        ("model", &a.model),
        ("effortLevel", &a.effort),
    ] {
        if let Some(v) = value {
            text16::put(&mut card, key, text16::text(v));
        }
    }
    card
}

/// What the terminal types, and what it types once Claude Code shows.
fn launch(a: &Ask, id: &str) -> (Typed, Vec<String>) {
    let home = terminals::home();
    // `createTerminal` names every launch, a resume too, so the folder's count moves on either way.
    let name = a.title.clone();
    let name = name.unwrap_or_else(|| auto_session_name(&a.work_dir, &home));
    let name = ll::without_marks(&name);
    let later = |line: String| match a.remote {
        true => {
            let prefix = ssh::prefix(id, &a.working_dir, Quoting::Escaped);
            Typed::After(prefix, line)
        }
        false => Typed::Line(line),
    };
    if let Some(resume) = &a.resume {
        let line = relaunch::resume_line(&resumed_card(a), resume, std::path::Path::new(&home));
        // `maybeInjectUltracode`.
        let ultra = a.effort.as_deref() == Some("ultracode") && line.starts_with("claude");
        let commands = ultra.then(|| "/effort ultracode".to_string());
        return (later(line), commands.into_iter().collect());
    }
    if a.command.is_empty() {
        // `buildStartupLaunchCommand`: the title only, no flags.
        let line = a.startup.as_deref();
        let title = a.title.as_deref();
        let line = line.map(|l| ll::edited_start(l, title, |l| ll::append_session_name(l, title)));
        return (line.map_or(Typed::Nothing, later), Vec::new());
    }
    let flags = |l: &str| ll::apply_claude_launch_flags(l, a.model.as_deref(), a.effort.as_deref());
    let command = ll::edited_start(&a.command, Some(&name), |c| {
        ll::append_session_name(&flags(c), Some(&name))
    });
    let command = match a.remote {
        true => command,
        false => terminals::tapped(command, &home),
    };
    let fresh = Fresh {
        command: strip_central(&command),
        work_dir: a.work_dir.clone(),
        tmux_session: a.tmux_session.clone(),
        use_tmux: a.use_tmux,
        lite: a.restore.lite,
        api_key: a.api_key.clone(),
    };
    let commands =
        ll::after_start_commands(&a.command, a.effort.as_deref(), a.remote_control.as_deref());
    (Typed::Fresh(Box::new(fresh)), commands)
}

fn after_start(a: &Ask, fresh: bool, commands: Vec<String>, ops: bool) -> AfterStart {
    AfterStart {
        commands,
        give_up: Some(GIVE_UP),
        from_gate: fresh,
        tmux: a.tmux_session.is_some() || a.use_tmux,
        remote_control: a.remote_control.clone(),
        api_key: a.api_key.clone(),
        lite: a.restore.lite && !ops,
        ops,
        confirm_trust: !a.restore.ask_trust,
        listed: Listed {
            host: a.login.host.clone(),
            work_dir: a.work_dir.clone(),
            command: match fresh && !ops {
                true => a.command.clone(),
                false => String::new(),
            },
            ..Listed::default()
        },
        login: a.remote.then(|| a.login.clone()),
        password: a.password.clone(),
    }
}

fn new_id() -> String {
    format!("term-{}-{}", now_ms() as u64, terminals::random_tail())
}

/// The folder a local shell starts in: home when its own is not there.
fn cwd(a: &Ask) -> String {
    match std::path::Path::new(&a.work_dir).exists() {
        true => a.work_dir.clone(),
        false => terminals::home(),
    }
}

/// `POST /api/terminals`.
pub async fn create(State(node): State<Original>, req: Request) -> Response {
    if !*terminals::SWITCHED || !crate::local::is_plain_local(&req) {
        return original::proxy(State(node), req).await;
    }
    let (parts, body) = req.into_parts();
    let Ok(bytes) = crate::gate::read(body, MAX_BODY).await else {
        return axum::http::StatusCode::PAYLOAD_TOO_LARGE.into_response();
    };
    // A large body (saved output, at most 50 MB) is several times that while it is read: two at a time.
    let _slot = match bytes.len() > LARGE {
        true => BODIES.acquire().await.ok(),
        false => None,
    };
    let parsed = crate::closing::json_text(&parts.headers, &bytes).and_then(|t| parse(&units(t)));
    let Some(Json::Obj(body)) = parsed.filter(|j| matches!(j, Json::Obj(o) if valid(o))) else {
        return original::proxy(State(node), Request::from_parts(parts, Body::from(bytes))).await;
    };
    drop(bytes);
    terminals::enter_runtime();
    let central = parts.headers.get("x-aasc-client-id");
    if central.is_some_and(|v| v.as_bytes().starts_with(b"mcp:"))
        && body.get(&units("central")).is_some()
    {
        let body = "{\"ok\":false,\"code\":\"CENTRAL_FROM_CENTRAL\",\"error\":\"A central session cannot start another central.\"}";
        return (axum::http::StatusCode::FORBIDDEN, json(body.into())).into_response();
    }
    // Opening a terminal blocks.
    let creator = crate::hub::client_id(&parts.headers);
    match tokio::task::spawn_blocking(move || start(&body, &creator)).await {
        Ok(answer) => answer,
        Err(_) => failed(),
    }
}

const LARGE: usize = 1024 * 1024;
static BODIES: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);

fn failed() -> Response {
    refuse(
        axum::http::StatusCode::INTERNAL_SERVER_ERROR,
        "Failed to create terminal",
    )
}

fn start(body: &Object, creator: &liteplus_jsjson::Units) -> Response {
    let wants_ops = matches!(
        body.get(&units("enableOpsTerminal")),
        Some(Json::Bool(true))
    );
    // Held until the card is there: two requests for one session must not both find none.
    let _opening = terminals::opening();
    if let Err(why) = terminals::capacity(1, usize::from(wants_ops)) {
        return refuse(axum::http::StatusCode::TOO_MANY_REQUESTS, &why);
    }
    let dir = str_field(body, "workingDir").filter(|d| !d.is_empty());
    let exists = |d: &str| match d.strip_prefix('~') {
        Some(rest) => std::path::Path::new(&format!("{}{rest}", terminals::home())).is_dir(),
        None => std::path::Path::new(d).is_dir(),
    };
    let here = str_field(body, "host").is_none_or(|h| ssh::is_this_computer(&h));
    let required = body.get(&units("requireExistingDir")) == Some(&Json::Bool(true));
    if let Some(dir) = dir.filter(|d| required && here && !exists(d)) {
        let why = format!("Directory not found: {dir}");
        return refuse(axum::http::StatusCode::BAD_REQUEST, &why);
    }
    let a = ask(body);
    if let Some(found) = already_open(&a) {
        return found;
    }
    let id = new_id();
    let (typed, commands) = launch(&a, &id);
    let fresh = matches!(typed, Typed::Fresh(_));
    // A resume or a startup command carries its line later (`deferredLaunch`); a plain shell registers no link.
    let deferred = matches!(typed, Typed::Line(_) | Typed::After(..));
    // Nothing is typed before the card is there for its hooks to find.
    let (gate, opens) = tokio::sync::oneshot::channel();
    let after = after_start(&a, fresh, commands, false);
    if let Err(e) = terminals::spawn(&id, &cwd(&a), typed, after, Some(opens)) {
        eprintln!("[front door] terminal {id} failed: {e}");
        return failed();
    }
    if let Some(saved) = &a.prefill {
        terminals::prefill(&id, saved);
    }
    let Ok(ops) = open_ops(&a) else {
        terminals::close(&id);
        return failed();
    };
    let command = [Some(&a.command), a.startup.as_ref()];
    let command = command.into_iter().flatten().find(|c| !c.is_empty());
    let card = TerminalCard {
        terminal_id: id.clone(),
        host: a.login.host.clone(),
        username: a.login.username.clone(),
        port: a.login.port,
        auth_method: a.login.auth_method.clone(),
        key_path: a.login.key_path.clone(),
        working_dir: a.working_dir.clone(),
        work_dir: a.work_dir.clone(),
        home: terminals::home(),
        title: a.title.as_deref().map(units),
        command: command.cloned().unwrap_or_else(|| "claude".into()),
        startup_command: a.startup.clone(),
        fork_of: a.fork_of.clone(),
        floating: a.floating,
        character_model: a.character_model.clone(),
        permission_mode: a.permission_mode.clone(),
        model: a.model.clone(),
        effort_level: a.effort.clone(),
        restore: Restore {
            ops_terminal: ops,
            ..a.restore
        },
    };
    // `addPendingLink`: of the line's agent, as `createTerminal` was given it (a resume's is spawned blank).
    let said = match (fresh, &a.startup) {
        (true, _) => Some(a.command.as_str()),
        (false, startup) => startup.as_deref(),
    };
    let cli = said.and_then(agent_kind_of_command).map(units);
    crate::copies::register(&card, (fresh || deferred).then_some(cli));
    crate::hub::note(&units(&id), creator, true);
    if let Some(orig) = a.original.filter(|o| *o != id)
        && let Ok(mut aliases) = crate::native::ALIASES.lock()
    {
        aliases.insert(orig, id.clone());
    }
    // `setLaunchResumeId`: the card remembers which conversation its launch resumed.
    if let Some(r) = a.resume.filter(|r| *r != id) {
        if let Ok(mut store) = STORE.lock()
            && let Some(o) = store.get_mut(&units(&id))
        {
            o.set(units("launchResumeId"), Json::Str(units(&r)));
        }
        crate::broadcast::now(&units(&id));
    }
    // `restoreBatch` paces only the lines a restore types.
    match a.paced && deferred {
        true => terminals::pace(&id, gate),
        false => drop(gate.send(None)),
    }
    json(format!("{{\"ok\":true,\"terminalId\":\"{id}\"}}"))
}

/// `openCliLoginTerminal` for this computer: a plain shell in the home folder, its card, the asking dashboard
/// in control, and the fixed login line typed as is once the shell is ready. `Err`: 429 with Node's capacity
/// message, or none for a failed start. Not `createTerminal`'s request path: no dedup, and the last username stays.
pub fn open_login(line: String, creator: &Units) -> Result<String, Option<String>> {
    let _opening = terminals::opening();
    terminals::capacity(1, 0).map_err(Some)?;
    let home = terminals::home();
    let id = new_id();
    terminals::enter_runtime();
    // `createTerminal` names every launch, so the folder's count moves on.
    let _ = auto_session_name(&home, &home);
    let after = AfterStart {
        commands: Vec::new(),
        give_up: Some(GIVE_UP),
        from_gate: false,
        tmux: false,
        remote_control: None,
        api_key: None,
        lite: false,
        ops: false,
        confirm_trust: true,
        listed: Listed {
            host: "localhost".into(),
            work_dir: home.clone(),
            ..Listed::default()
        },
        login: None,
        password: None,
    };
    let (gate, opens) = tokio::sync::oneshot::channel();
    if let Err(e) = terminals::spawn(&id, &home, Typed::Raw(line), after, Some(opens)) {
        eprintln!("[front door] terminal {id} failed: {e}");
        return Err(None);
    }
    let card = TerminalCard {
        terminal_id: id.clone(),
        host: "localhost".into(),
        username: String::new(),
        port: 0.0,
        auth_method: String::new(),
        key_path: None,
        working_dir: home.clone(),
        work_dir: home.clone(),
        home,
        title: None,
        command: "claude".into(),
        startup_command: None,
        fork_of: None,
        floating: false,
        character_model: None,
        permission_mode: None,
        model: None,
        effort_level: None,
        restore: Restore::default(),
    };
    crate::copies::register(&card, None);
    crate::hub::note(&units(&id), creator, true);
    let _ = gate.send(None);
    Ok(id)
}

/// Node's deduplication: a live card answers the request.
fn already_open(a: &Ask) -> Option<Response> {
    if a.force {
        return None;
    }
    let found = match &a.original {
        Some(original) => live_by_id(original),
        None if a.central => None,
        None => {
            let command = match a.command.as_str() {
                "" => "claude",
                command => command,
            };
            active_by_config(&a.work_dir, &a.login.host, command, a.title.as_deref())
        }
    };
    let (id, has_terminal) = found?;
    let id = quoted(&String::from_utf16_lossy(&id));
    Some(json(format!(
        "{{\"ok\":true,\"terminalId\":{id},\"deduplicated\":true,\"hasTerminal\":{has_terminal}}}"
    )))
}

/// The card's extra shell, when it was asked for.
fn open_ops(a: &Ask) -> Result<Option<String>, ()> {
    if !a.ops {
        return Ok(None);
    }
    let id = new_id();
    let _ = auto_session_name(&a.work_dir, &terminals::home());
    let after = after_start(a, false, Vec::new(), true);
    match terminals::spawn(&id, &cwd(a), Typed::Nothing, after, None) {
        Ok(_) => Ok(Some(id)),
        Err(e) => {
            eprintln!("[front door] terminal {id} failed: {e}");
            Err(())
        }
    }
}
