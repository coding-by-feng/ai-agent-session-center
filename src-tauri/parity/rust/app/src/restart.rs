//! Switched mode's restart, resume and reconnect of a card (`sessionRestart.ts`, `/resume`,
//! `reconnectCardTerminal`), for plainly local requests. A central's card comes back as a plain one.
use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex};

use axum::body::Body;
use axum::extract::{Request, State};
use axum::response::{IntoResponse, Response};
use liteplus_jsjson::{Json, Object, parse, units};
use liteplus_server::relaunch;
use liteplus_server::session_edits::{self, Edit};
use liteplus_server::ssh::{self, Quoting};

use crate::closing::{card, error, path_id, resolve, text};
use crate::native::{STORE, json, now_ms};
use crate::original::{self, Original};
use crate::terminals::{self, Keeps, Opened};

const MAX_BODY: usize = 1024 * 1024;
const JOIN: std::time::Duration = std::time::Duration::from_secs(15);
const GIVE_UP: std::time::Duration = std::time::Duration::from_secs(30);

/// Cards with a restart in flight, and cards a kill is in the middle of (counted).
static RESTARTING: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);
static CLOSING: LazyLock<Mutex<HashMap<String, usize>>> = LazyLock::new(Default::default);

/// Holds a card in one of the two sets until dropped.
pub struct Closing(String);
pub fn hold_closing(id: &str) -> Closing {
    if let Ok(mut c) = CLOSING.lock() {
        *c.entry(id.to_string()).or_default() += 1;
    }
    Closing(id.to_string())
}
impl Drop for Closing {
    fn drop(&mut self) {
        if let Ok(mut c) = CLOSING.lock()
            && let Some(n) = c.get_mut(&self.0)
        {
            *n -= 1;
            if *n == 0 {
                c.remove(&self.0);
            }
        }
    }
}
struct Restarting(String);
impl Drop for Restarting {
    fn drop(&mut self) {
        if let Ok(mut r) = RESTARTING.lock() {
            r.remove(&self.0);
        }
    }
}

/// `refuseWhileRestarting`.
pub fn refuse_while_restarting(asked: &str) -> Option<Response> {
    let id = resolve(asked).unwrap_or_else(|| asked.to_string());
    let busy = RESTARTING.lock().is_ok_and(|r| r.contains(&id));
    busy.then(|| {
        error(409, "{\"ok\":false,\"success\":false,\"error\":\"This session is restarting \u{2014} try again in a moment\"}")
    })
}

pub fn home() -> std::path::PathBuf {
    std::env::var_os("HOME").map_or_else(|| "/".into(), Into::into)
}
fn truthy(o: &Object, key: &str) -> bool {
    matches!(o.get(&units(key)), Some(Json::Bool(true)))
}
fn refuse(status: u16, why: &str) -> Response {
    let why = why.replace('"', "\\\"");
    error(status, &format!("{{\"ok\":false,\"error\":\"{why}\"}}"))
}
fn broadcast(id: &str) {
    crate::broadcast::now(&units(id));
}

/// Nothing that can be typed back keeps what holds the agent back.
pub const NO_LINE: &str = "{\"error\":\"This session\u{2019}s command cannot be typed again safely. Start a new session in its folder.\"}";

/// `validateWorkingDir`.
pub fn safe_dir(dir: &str) -> Option<&str> {
    let bad = dir.len() > 1024
        || dir
            .strip_prefix('~')
            .unwrap_or(dir)
            .contains(|c| ";|&$`\\!><()\n\r{}[]".contains(c));
    (!bad).then_some(dir)
}

/// A terminal in `dir`, on the card's own computer, that types `line`, then `commands` once Claude Code shows.
pub fn open_line(
    dir: &str,
    card: &Object,
    line: &str,
    commands: Vec<String>,
    keeps: Keeps,
    quoting: Quoting,
) -> Option<Opened> {
    let keeps = Keeps {
        ask_trust: asks_trust(card),
        ..keeps
    };
    let place = relaunch::login(card)
        .filter(|l| ssh::is_remote(&l.host))
        .map(|login| terminals::Place { login, quoting });
    terminals::open(safe_dir(dir)?, line, commands, GIVE_UP, keeps, place)
}

/// `open_line` with what the card's relaunch injects.
pub fn open_in(
    dir: &str,
    card: &Object,
    line: &str,
    keeps: Keeps,
    quoting: Quoting,
) -> Option<Opened> {
    let mut commands = Vec::new();
    if line.starts_with("claude") {
        if text(card, "effortLevel").as_deref() == Some("ultracode") {
            commands.push("/effort ultracode".to_string());
        }
        commands.extend(
            keeps
                .remote_control
                .as_ref()
                .map(|n| format!("/remote-control {n}")),
        );
    }
    open_line(dir, card, line, commands, keeps, quoting)
}

/// A stored login that says the person answers its trust question (a phone's new folder).
pub fn asks_trust(card: &Object) -> bool {
    matches!(card.get(&units("sshConfig")), Some(Json::Obj(c))
        if text(c, "username").is_some_and(|u| !u.is_empty())
            && c.get(&units("autoConfirmTrust")) == Some(&Json::Bool(false)))
}

/// The Automation mark, which a relaunch keeps and a copy does not.
fn marked(card: &Object) -> Keeps {
    Keeps {
        lite: text(card, "hookLevel").as_deref() == Some("lite"),
        ..Keeps::default()
    }
}

/// `reconnectSessionTerminal`: false when the card is gone.
fn relink(id: &str, terminal: &str, archived: bool) -> bool {
    STORE
        .lock()
        .is_ok_and(|mut s| s.reconnect(&units(id), &units(terminal), archived, now_ms()))
}

/// The folder a resume or a reconnect starts in; a login stored on the card names its own.
pub fn relaunch_dir(card: &Object) -> String {
    let home = || "~".to_string();
    match card.get(&units("sshConfig")) {
        Some(Json::Obj(c)) if text(c, "username").is_some() => {
            text(c, "workingDir").unwrap_or_else(home)
        }
        _ => text(card, "projectPath").unwrap_or_else(home),
    }
}

/// `consumePendingLink(dir)`: Node drops the front link of that folder, whoever's it is.
pub fn consume_link(dir: &str) {
    if let Ok(mut s) = STORE.lock() {
        s.matching.consume(&units(dir), None);
    }
}

fn plain_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// `POST /api/sessions/:id/resume`.
pub async fn resume(State(node): State<Original>, req: Request) -> Response {
    let asked = path_id(&req).filter(|id| crate::closing::served(&req) && plain_id(id));
    if let Some(busy) = asked.as_deref().and_then(refuse_while_restarting) {
        return busy;
    }
    // A split card resumes its twin's thread, as one card.
    let asked = asked.map(|a| crate::idle::heal(&a));
    let found = asked.clone().and_then(|a| Some((resolve(&a)?, a)));
    if let (None, Some(asked)) = (&found, asked) {
        let creator = crate::hub::client_id(req.headers());
        return match crate::reopen::from_history(&node, asked, creator).await {
            Some(answer) => answer,
            None => original::proxy(State(node), req).await,
        };
    }
    let Some((id, asked)) = found.filter(|(id, _)| card(id).is_some()) else {
        return original::proxy(State(node), req).await;
    };
    let client = req.headers().get("x-aasc-client-id");
    let central = client.is_some_and(|v| v.as_bytes().starts_with(b"mcp:"));
    // Opening a terminal blocks, and so does waiting for another resume of the card.
    let done = tokio::task::spawn_blocking(move || resume_card(id, asked, central)).await;
    done.unwrap_or_else(|_| error(500, "{\"error\":\"Failed to create new terminal\"}"))
}

fn resume_card(id: String, asked: String, central: bool) -> Response {
    // Held to the end, reconnects too: a second ask must see the terminal this one opened, not open its own.
    let _held = reconnects();
    let Some(mem) = card(&id) else {
        return error(500, "{\"error\":\"Session not found\"}");
    };
    // Before the kind is looked at: Node has no such card, and would open a second agent from its history.
    if text(&mem, "status").as_deref() != Some("ended")
        && text(&mem, "terminalId").is_some_and(|t| terminals::exists(&t))
    {
        let id = liteplus_jsjson::stringify(&Json::Str(units(&id)));
        let id = String::from_utf16_lossy(&id);
        return json(format!(
            "{{\"ok\":true,\"alreadyRunning\":true,\"sessionId\":{id}}}"
        ));
    }
    let line = relaunch::resume_line(&mem, &relaunch::resumable_id(&mem), &home());
    if liteplus_server::launch_line::js_trim(&line).is_empty() {
        return error(409, NO_LINE);
    }
    let last = text(&mem, "lastTerminalId").filter(|t| terminals::exists(t));
    if let Some(last) = last {
        if central {
            return error(
                409,
                "{\"ok\":false,\"code\":\"TERMINAL_OPEN\",\"error\":\"The session\u{2019}s terminal is still open.\"}",
            );
        }
        let keys = terminals::entered(&line);
        if keys.is_empty() {
            return error(409, NO_LINE);
        }
        // Node looks the card up by the id asked for, aliases not followed.
        let went = match STORE.lock() {
            Ok(mut s) => s.resume_in_place(&units(&asked), now_ms()),
            Err(_) => Err("Session not found"),
        };
        if let Err(why) = went {
            return error(400, &format!("{{\"error\":\"{why}\"}}"));
        }
        // Ctrl-U first: what a fast exit left in the shell's input line must not join the resume line.
        terminals::write_input(&last, "\x15");
        if line.starts_with("claude") && text(&mem, "effortLevel").as_deref() == Some("ultracode") {
            terminals::inject_when_ready(&last, "/effort ultracode", GIVE_UP);
        }
        terminals::type_line(&last, &keys);
        broadcast(&id);
        return json(format!("{{\"ok\":true,\"terminalId\":\"{last}\"}}"));
    }
    if asked != id {
        // Node opens a terminal before it finds no card under the old id; only its answer is kept.
        return error(500, "{\"error\":\"Session not found\"}");
    }
    if relaunch::on_remote(&mem) && relaunch::login(&mem).is_none() {
        return error(
            400,
            "{\"error\":\"No SSH config stored for this session \u{2014} cannot reconnect to remote host\"}",
        );
    }
    let dir = relaunch_dir(&mem);
    let Some(opened) = open_in(&dir, &mem, &line, marked(&mem), Quoting::Raw) else {
        return error(500, "{\"error\":\"Failed to create new terminal\"}");
    };
    consume_link(&dir);
    if !relink(&id, &opened.id, true) {
        terminals::close(&opened.id);
        return error(500, "{\"error\":\"Session not found\"}");
    }
    terminals::told_if_ended(&opened.id);
    let terminal = opened.type_it();
    broadcast(&id);
    json(format!(
        "{{\"ok\":true,\"terminalId\":\"{terminal}\",\"newTerminal\":true}}"
    ))
}

/// When a reconnect of a card opened a terminal, and which.
type Reconnects = HashMap<String, (std::time::Instant, String)>;
static RECONNECTS: LazyLock<Mutex<Reconnects>> = LazyLock::new(Default::default);

/// Held by whoever is bringing a card's terminal back.
fn reconnects() -> std::sync::MutexGuard<'static, Reconnects> {
    RECONNECTS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// `POST /api/sessions/:id/reconnect-terminal`.
pub async fn reconnect(State(node): State<Original>, req: Request) -> Response {
    let asked = path_id(&req).filter(|_| crate::closing::served(&req));
    if let Some(busy) = asked.as_deref().and_then(refuse_while_restarting) {
        return busy;
    }
    let found = asked.and_then(|a| resolve(&a));
    // A split card reconnects to its twin's thread, as one card.
    let found = found.map(|id| (crate::idle::heal(&id), id));
    let found = found.and_then(|(id, was)| Some((card(&id)?, id != was, id)));
    let Some((mem, healed, id)) = found else {
        return original::proxy(State(node), req).await;
    };
    // Opening a terminal blocks, and so does waiting for another reconnect's: never on a request worker.
    let opened = tokio::task::spawn_blocking(move || reconnect_card(mem, healed, id));
    match opened.await {
        Ok(answer) => answer,
        Err(_) => error(500, "{\"error\":\"Failed to reconnect terminal\"}"),
    }
}

/// `reconnectCardTerminal` for a held prompt: true once the card's terminal is open again. Blocks.
pub fn reconnect_now(asked: &str) -> bool {
    if refuse_while_restarting(asked).is_some() {
        return false;
    }
    let Some(was) = resolve(asked) else {
        return false;
    };
    let id = crate::idle::heal(&was);
    let Some(mem) = card(&id) else {
        return false;
    };
    reconnect_card(mem, id != was, id).status().is_success()
}

fn reconnect_card(mem: Object, healed: bool, id: String) -> Response {
    // Held to the end: a second ask meanwhile waits, then joins the terminal this one opened.
    let mut recent = reconnects();
    let mem = card(&id).unwrap_or(mem);
    recent.retain(|_, (at, _)| at.elapsed() < JOIN);
    let now_on = card(&id).and_then(|c| text(&c, "terminalId"));
    if let Some((_, t)) = recent.get(&id)
        && terminals::exists(t)
        && now_on.as_ref() == Some(t)
    {
        return json(format!("{{\"ok\":true,\"terminalId\":\"{t}\"}}"));
    }
    if text(&mem, "source").as_deref() != Some("ssh") && text(&mem, "startupCommand").is_none() {
        return error(
            400,
            "{\"error\":\"Reconnect requires SSH config or a known startup command\"}",
        );
    }
    let dir = relaunch_dir(&mem);
    let line = match healed {
        true => relaunch::resume_line(&mem, &id, &home()),
        false => relaunch::reconnect_line(&mem, &home()),
    };
    if liteplus_server::launch_line::js_trim(&line).is_empty() {
        return error(409, NO_LINE);
    }
    let opened = open_in(&dir, &mem, &line, marked(&mem), Quoting::Raw);
    let Some(opened) = opened else {
        return error(500, "{\"error\":\"Failed to reconnect terminal\"}");
    };
    consume_link(&dir);
    if !relink(&id, &opened.id, true) {
        terminals::close(&opened.id);
        return error(500, "{\"error\":\"Session not found\"}");
    }
    terminals::told_if_ended(&opened.id);
    let terminal = opened.type_it();
    recent.insert(id.clone(), (std::time::Instant::now(), terminal.clone()));
    drop(recent);
    broadcast(&id);
    json(format!("{{\"ok\":true,\"terminalId\":\"{terminal}\"}}"))
}

/// `POST /api/sessions/:id/restart-terminal` (`{confirm: true}`).
pub async fn restart(State(node): State<Original>, req: Request) -> Response {
    let asked = path_id(&req).filter(|id| crate::closing::served(&req) && plain_id(id));
    let (parts, body) = req.into_parts();
    let Ok(bytes) = crate::gate::read(body, MAX_BODY).await else {
        return axum::http::StatusCode::PAYLOAD_TOO_LARGE.into_response();
    };
    let sent = crate::closing::json_text(&parts.headers, &bytes);
    let confirmed = matches!(sent.and_then(|t| parse(&units(t))), Some(Json::Obj(o))
        if o.get(&units("confirm")) == Some(&Json::Bool(true)));
    let found = asked.filter(|_| confirmed).and_then(|a| resolve(&a));
    let found = found.filter(|id| plain_id(id));
    let found = found.and_then(|id| Some((card(&id)?, id)));
    let Some((mem, id)) = found else {
        return original::proxy(State(node), Request::from_parts(parts, Body::from(bytes))).await;
    };
    // Not tied to the request: a caller that hangs up must not leave the card half restarted.
    match tokio::spawn(restart_card(id, mem)).await {
        Ok(Ok(terminal)) => json(format!("{{\"ok\":true,\"terminalId\":\"{terminal}\"}}")),
        Ok(Err((status, why))) => refuse(status, why),
        Err(_) => refuse(500, "Failed to restart the session"),
    }
}

async fn restart_card(id: String, mem: Object) -> Result<String, (u16, &'static str)> {
    let resume_id = relaunch::resumable_id(&mem);
    if relaunch::no_resumable_id(&mem, &resume_id) {
        return Err((
            409,
            "This session has not reported its Claude session id yet (no hook has arrived), so a restart could not bring its conversation back",
        ));
    }
    if !RESTARTING.lock().is_ok_and(|mut r| r.insert(id.clone())) {
        return Err((409, "This session is already restarting"));
    }
    let _held = Restarting(id.clone());
    if CLOSING.lock().is_ok_and(|c| c.contains_key(&id)) {
        return Err((409, "This session is being closed"));
    }
    if truthy(&mem, "isFork") || truthy(&mem, "isFloating") {
        return Err((
            409,
            "Restart is not available for forked or floating sessions",
        ));
    }
    let old = text(&mem, "terminalId").filter(|t| terminals::exists(t));
    let Some(old) = old else {
        return Err((
            409,
            "This session has no live terminal to restart \u{2014} use RECONNECT to open one",
        ));
    };
    if terminals::in_tmux(&old) {
        return Err((
            409,
            "Restart is not available for tmux sessions: the agent lives in tmux, so closing this terminal would leave it running",
        ));
    }
    let line = relaunch::resume_line(&mem, &resume_id, &home());
    if liteplus_server::launch_line::js_trim(&line).is_empty() {
        return Err((
            409,
            "No launch command is known for this session, so there is nothing to restart it with",
        ));
    }
    let shared = STORE.lock().is_ok_and(|s| {
        s.list().any(|(k, o)| {
            *k != units(&id)
                && text(o, "status").as_deref() != Some("ended")
                && text(o, "terminalId").as_ref() == Some(&old)
        })
    });
    if shared {
        return Err((
            409,
            "This terminal is shared with another live session, so restarting it would stop that one too",
        ));
    }
    let cfg_dir = match mem.get(&units("sshConfig")) {
        Some(Json::Obj(c)) => text(c, "workingDir").filter(|d| !d.is_empty()),
        _ => None,
    };
    let remote = relaunch::on_remote(&mem);
    let login = relaunch::login(&mem);
    if remote && login.is_none() {
        return Err((
            409,
            "No SSH login is stored for this session, so it cannot be restarted on its remote host",
        ));
    }
    if remote && login.is_some_and(|l| l.auth_method == "password") {
        return Err((
            409,
            "Restart is not available for password-authenticated SSH sessions: the password is not stored, so the new connection could not log in",
        ));
    }
    let project = text(&mem, "projectPath").filter(|_| !remote);
    let dir = project.or(cfg_dir).unwrap_or_else(|| "~".into());
    let (remote_control, api_key) = terminals::launch_settings(&old);
    let keeps = Keeps {
        remote_control,
        api_key,
        ..marked(&mem)
    };
    // The replacement first: a folder or a spawn that fails leaves the running agent alone.
    let Some(opened) = open_in(&dir, &mem, &line, keeps, Quoting::Home) else {
        return Err((
            500,
            "Could not restart the session: the new terminal failed to open, and the running session was left untouched",
        ));
    };
    let begun = match STORE.lock() {
        Ok(mut s) => s.begin_restart(&units(&id), now_ms()),
        Err(_) => Err("Session not found"),
    };
    if let Err(why) = begun {
        terminals::close(&opened.id);
        return Err((409, why));
    }
    broadcast(&id);
    // The old agent must be gone before a second one resumes the same transcript.
    let stopping = old.clone();
    let stopped = tokio::task::spawn_blocking(move || terminals::close_and_wait(&stopping)).await;
    if !stopped.unwrap_or(false) {
        abandon(&id, &old, &opened, true);
        return Err((
            500,
            "The running session could not be stopped, so it was not restarted",
        ));
    }
    let now = card(&id);
    let still = now.is_some_and(|c| {
        text(&c, "status").as_deref() != Some("ended")
            && text(&c, "terminalId").as_ref() == Some(&old)
    });
    if !still {
        terminals::close(&opened.id);
        return Err((
            409,
            "The session was closed while it was restarting, so it was left closed",
        ));
    }
    if !relink(&id, &opened.id, false) {
        abandon(&id, &old, &opened, false);
        return Err((500, "Failed to restart the session: Session not found"));
    }
    let terminal = opened.type_it();
    broadcast(&id);
    Ok(terminal)
}

/// Gives up after the stop began: the new terminal closes and the card is left ended.
fn abandon(id: &str, old: &str, opened: &Opened, unpin: bool) {
    terminals::close(&opened.id);
    let Ok(mut s) = STORE.lock() else { return };
    if unpin {
        session_edits::apply(&mut s, &units(id), &Edit::Pinned(false));
    }
    let told = s.fail_restart(&units(id), &units(old), now_ms());
    drop(s);
    if told {
        broadcast(id);
    }
}

/// `startPendingResumeCleanup`.
pub fn start_resume_cleanup() {
    tokio::spawn(async {
        let mut every = tokio::time::interval(std::time::Duration::from_secs(15));
        loop {
            every.tick().await;
            let changed = STORE.lock().map(|mut s| s.expire_resumes(now_ms()));
            for id in changed.unwrap_or_default() {
                crate::broadcast::now(&id);
            }
        }
    });
}
