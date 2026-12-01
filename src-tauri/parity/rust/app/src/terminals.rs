//! Switched mode (`LITEPLUS_SWITCHED=1`, tests only until every launch kind is ported): Rust owns
//! plain local `claude` terminals end to end. `POST /api/terminals` starts the PTY and the
//! connecting card here, hooks go to the Rust store only, and the WebSocket relay serves those
//! terminals' subscribe, input, resize and output itself. Any other launch is still Node's.
use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};

use axum::body::Body;
use axum::extract::{Request, State};
use axum::response::{IntoResponse, Response};
use base64::Engine;
use liteplus_jsjson::{Json, Object, Units, parse, units};
use liteplus_server::launch_queue::{
    LAUNCH_SLOT_TIMEOUT_MS, LaunchQueue, MAX_CONCURRENT_LAUNCHES, Started,
};
use liteplus_server::pty::{Launch, Pty, launch_env};
use liteplus_server::session_store::TerminalCard;
use liteplus_server::ssh::{self, Login, PasswordWatch, Quoting, ReadyWatch};
use tokio::sync::mpsc::UnboundedSender;

use crate::native::{STORE, json, now_ms};
use crate::original::{self, Original};

pub static SWITCHED: LazyLock<bool> =
    LazyLock::new(|| std::env::var("LITEPLUS_SWITCHED").is_ok_and(|v| v == "1"));

/// `POST /api/terminals` fields the switched path handles; any other field goes to Node.
const HANDLED: [&str; 21] = [
    "host",
    "port",
    "username",
    "password",
    "privateKeyPath",
    "authMethod",
    "useTmux",
    "tmuxSession",
    "restoreBatch",
    "startupCommand",
    "remoteControlName",
    "permissionMode",
    "model",
    "effortLevel",
    "resumeSessionId",
    "originalSessionId",
    "workingDir",
    "command",
    "sessionTitle",
    "forceNew",
    "requireExistingDir",
];
/// `restoreLaunches`: a workspace restore's launches, a few at a time. A start is its terminal's gate.
/// A relaunch's gate says when it was asked to type.
type Gate = tokio::sync::oneshot::Sender<Option<tokio::time::Instant>>;
static RESTORE_QUEUE: LazyLock<Mutex<LaunchQueue<Gate>>> =
    LazyLock::new(|| Mutex::new(LaunchQueue::new(MAX_CONCURRENT_LAUNCHES)));
/// The runtime, for slot timers started from a PTY's exit thread.
static RUNTIME: std::sync::OnceLock<tokio::runtime::Handle> = std::sync::OnceLock::new();

fn restore_queue<R: Default>(f: impl FnOnce(&mut LaunchQueue<Gate>) -> R) -> R {
    RESTORE_QUEUE
        .lock()
        .map(|mut q| f(&mut q))
        .unwrap_or_default()
}

/// Opens each started launch's gate and times its slot; a launch whose terminal is gone frees its
/// slot at once (`startOne`'s catch).
fn start_launches(started: Vec<Started<Gate>>) {
    let mut todo = std::collections::VecDeque::from(started);
    while let Some((id, generation, gate)) = todo.pop_front() {
        if gate.send(None).is_err() {
            todo.extend(restore_queue(|q| q.release(&id)));
            continue;
        }
        if let Some(rt) = RUNTIME.get() {
            rt.spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(LAUNCH_SLOT_TIMEOUT_MS)).await;
                start_launches(restore_queue(|q| q.expire(&id, generation)));
            });
        }
    }
}

/// `releaseRestoreLaunch`: the terminal's CLI reported (`handleEvent`) or the terminal is gone.
pub fn release_restore_launch(terminal_id: &str) {
    start_launches(restore_queue(|q| q.release(terminal_id)));
}

/// The replay buffer of terminals opened from now on (`setReplayBufferBytes`).
static RING_BYTES: std::sync::atomic::AtomicUsize =
    std::sync::atomic::AtomicUsize::new(1024 * 1024);
const MAX_BODY: usize = 1024 * 1024;

struct Term {
    pty: Pty,
    subs: Mutex<Vec<UnboundedSender<String>>>,
    /// Kept for a restart (`getTerminalRelaunchSettings`, `isTmuxBackedTerminal`).
    tmux: bool,
    remote_control: Option<String>,
    ops: bool,
    /// `noteTerminalOutput`.
    last_output: std::sync::atomic::AtomicU64,
}

static TERMS: LazyLock<Mutex<HashMap<String, Arc<Term>>>> = LazyLock::new(Default::default);

fn term(id: &str) -> Option<Arc<Term>> {
    TERMS.lock().ok()?.get(id).cloned()
}

pub fn exists(id: &str) -> bool {
    term(id).is_some()
}

/// The replay ring's bytes.
pub fn snapshot(id: &str) -> Option<Vec<u8>> {
    Some(term(id)?.pty.snapshot())
}

/// `getTerminalOutputTail`.
pub fn output_tail(id: &[u16]) -> Option<String> {
    output_end(
        &String::from_utf16_lossy(id),
        liteplus_server::screen::TAIL_BYTES,
    )
}

/// Its last `max` bytes.
pub fn output_end(id: &str, max: usize) -> Option<String> {
    let bytes = term(id)?.pty.snapshot();
    let from = bytes.len().saturating_sub(max);
    (!bytes.is_empty()).then(|| String::from_utf8_lossy(&bytes[from..]).into_owned())
}

/// `terminalLastOutputAt`.
pub fn last_output(id: &[u16]) -> Option<f64> {
    let t = term(&String::from_utf16_lossy(id))?;
    let at = t.last_output.load(std::sync::atomic::Ordering::Relaxed);
    (at > 0).then_some(at as f64)
}

/// `writeToTerminal`: what the user typed, without xterm's own replies.
pub fn write_input(id: &str, data: &str) {
    let data = liteplus_server::pty::clean_input(data);
    if let Some(t) = term(id).filter(|_| !data.is_empty()) {
        let _ = t.pty.write(data.as_bytes());
    }
}

/// `prefillTerminalOutput`.
pub fn prefill(id: &str, base64: &str) {
    let saved = liteplus_server::pty::node_base64(base64);
    if let Some(t) = term(id) {
        t.pty.prefill(&saved);
    }
}

/// Is this process one of the terminal's own (its PTY session)?
pub fn owns_process(id: &str, pid: u32) -> bool {
    term(id).is_some_and(|t| t.pty.owns(pid))
}

/// `closeTerminal`: the terminal leaves the list (its clients hear nothing, and its card keeps its id,
/// as in Node, where the exit callback is disposed before the PTY dies), and the PTY and what runs in it are ended in the background.
pub fn close(id: &str) {
    if let Some(t) = take(id) {
        std::thread::spawn(move || t.pty.close());
    }
}

/// `closeTerminalAndWait`: false when something in it outlived SIGKILL. Blocks.
pub fn close_and_wait(id: &str) -> bool {
    take(id).is_none_or(|t| t.pty.close())
}

/// Takes a terminal off the list.
fn take(id: &str) -> Option<Arc<Term>> {
    let t = TERMS.lock().ok().and_then(|mut t| t.remove(id))?;
    if let Ok(mut store) = STORE.lock() {
        store.matching.drop_terminal(&units(id));
    }
    release_restore_launch(id);
    Some(t)
}

/// A terminal off the list, for the store it is asked under: nothing can be typed into it from here on.
/// The caller lets the store go, then `end`s it.
pub struct Taken(String, Arc<Term>);

pub fn take_under(store: &mut liteplus_server::session_store::Store, id: &str) -> Option<Taken> {
    let t = TERMS.lock().ok().and_then(|mut t| t.remove(id))?;
    store.matching.drop_terminal(&units(id));
    Some(Taken(id.into(), t))
}

impl Taken {
    /// Blocks.
    pub fn end(self) {
        release_restore_launch(&self.0);
        self.1.pty.close();
    }
}

/// The terminal-exit callback, for a PTY that ended by itself (Node announces nothing here either).
fn let_go(id: &str) {
    release_restore_launch(id);
    if let Ok(mut store) = STORE.lock() {
        store.matching.drop_terminal(&units(id));
        store.terminal_exited(id);
    }
}

/// For a terminal just put on a card: one that ended before that had no card to tell, so it is told now.
pub fn told_if_ended(id: &str) {
    if !exists(id) {
        let_go(id);
    }
}

/// `getTerminals()` names it.
pub fn is_live(id: &[u16]) -> bool {
    term(&String::from_utf16_lossy(id)).is_some()
}

/// `getTerminalShellPids`.
pub fn shells() -> HashMap<liteplus_jsjson::Units, i64> {
    let Ok(terms) = TERMS.lock() else {
        return HashMap::new();
    };
    let pid = |t: &Arc<Term>| t.pty.pid().map(i64::from);
    let each = terms
        .iter()
        .filter_map(|(id, t)| Some((units(id), pid(t)?)));
    each.collect()
}

/// `getTerminalByPtyPid`: the terminal whose shell this is.
pub fn terminal_of_shell(pid: i64) -> Option<liteplus_jsjson::Units> {
    let pid = u32::try_from(pid).ok()?;
    let terms = TERMS.lock().ok()?;
    let found = terms.iter().find(|(_, t)| t.pty.pid() == Some(pid));
    found.map(|(id, _)| units(id))
}

/// `getTerminalByPtyChild`: the terminal whose shell is this pid's parent (`ps`, as Node asks it).
pub fn terminal_of_child(pid: i64) -> Option<liteplus_jsjson::Units> {
    let by_shell: HashMap<u32, String> = TERMS
        .lock()
        .ok()?
        .iter()
        .filter_map(|(id, t)| Some((t.pty.pid()?, id.clone())))
        .collect();
    if by_shell.is_empty() {
        return None;
    }
    let out = std::process::Command::new("ps")
        .args(["-o", "ppid=", "-p", &pid.to_string()])
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;
    let parent: u32 = String::from_utf8_lossy(&out.stdout).trim().parse().ok()?;
    by_shell.get(&parent).map(|id| units(id))
}

fn output_frame(id: &str, bytes: &[u8]) -> String {
    let data = base64::engine::general_purpose::STANDARD.encode(bytes);
    format!("{{\"type\":\"terminal_output\",\"terminalId\":\"{id}\",\"data\":\"{data}\"}}")
}

fn str_field(o: &Object, key: &str) -> Option<String> {
    match o.get(&units(key)) {
        Some(Json::Str(t)) => Some(String::from_utf16_lossy(t)),
        _ => None,
    }
}

pub fn home() -> String {
    std::env::var("HOME").unwrap_or_else(|_| "/".into())
}

/// `getTerminalGeometry`: columns and rows.
pub fn geometry(id: &str) -> Option<(u16, u16)> {
    term(id).map(|t| t.pty.geometry())
}

/// `findActiveSessionByConfig`: a live card for the same folder, host and command (and title,
/// when one is asked for).
fn active_by_config(
    work_dir: &str,
    host: &str,
    command: &str,
    title: Option<&str>,
) -> Option<(Units, bool)> {
    let store = STORE.lock().ok()?;
    let text = |o: &Object, k: &str| str_field(o, k);
    store.ids().into_iter().find_map(|id| {
        let o = store.get(&id)?;
        let archived = !matches!(
            o.get(&units("archived")),
            None | Some(Json::Num(0.0)) | Some(Json::Bool(false)) | Some(Json::Null)
        );
        let same = text(o, "status").as_deref() != Some("ended")
            && !archived
            && text(o, "projectPath").as_deref() == Some(work_dir)
            && text(o, "sshHost")
                .filter(|h| !h.is_empty())
                .as_deref()
                .unwrap_or("localhost")
                == host
            && text(o, "sshCommand")
                .filter(|c| !c.is_empty())
                .as_deref()
                .unwrap_or("claude")
                == command
            && title.is_none_or(|t| text(o, "title").as_deref() == Some(t));
        same.then(|| (id.clone(), text(o, "terminalId").is_some()))
    })
}

/// `getSession(id)` (aliases followed, as `followSessionAlias`) when the card is live: not ended,
/// not archived.
fn live_by_id(id: &str) -> Option<(Units, bool)> {
    let aliases = crate::native::ALIASES.lock().ok()?.clone();
    let store = STORE.lock().ok()?;
    let found = liteplus_server::session_alias::follow(
        id,
        |k| store.get(&units(k)).is_some(),
        |k| aliases.get(k).cloned(),
    )?;
    let o = store.get(&units(&found))?;
    let archived = !matches!(
        o.get(&units("archived")),
        None | Some(Json::Num(0.0)) | Some(Json::Bool(false)) | Some(Json::Null)
    );
    let live = str_field(o, "status").as_deref() != Some("ended") && !archived;
    live.then(|| (units(&found), str_field(o, "terminalId").is_some()))
}

/// `projectNameCounters`: the auto-title count per project name (`autoSessionName`).
static NAME_COUNTERS: LazyLock<Mutex<HashMap<String, u64>>> = LazyLock::new(Default::default);

/// `autoSessionName`: `<project> #<n>`, counting launches per project name.
fn auto_session_name(work_dir: &str, home: &str) -> String {
    let project = if work_dir == home {
        "Home".to_string()
    } else {
        work_dir
            .split('/')
            .rfind(|p| !p.is_empty())
            .unwrap_or("Session")
            .to_string()
    };
    let n = NAME_COUNTERS.lock().map_or(1, |mut c| {
        let n = c.entry(project.clone()).or_insert(0);
        *n += 1;
        *n
    });
    format!("{project} #{n}")
}

/// What the PTY is typed, as Node builds it for a plain local `claude`: a fresh launch is named
/// (`-n`, the title or an auto name), a resume is `buildResumeCommand`'s line; then the
/// status-line tap when it is on (`withStatusLineTap`).
/// The launch's flags: `permissionMode`, `model`, `effortLevel`.
struct Flags<'a> {
    permission_mode: Option<&'a str>,
    model: Option<&'a str>,
    effort: Option<&'a str>,
}

fn launch_line(
    startup: Option<&str>,
    resume: Option<&str>,
    title: Option<&str>,
    work_dir: &str,
    home: &str,
    f: &Flags,
) -> String {
    use liteplus_server::launch_line as ll;
    // `createTerminal` names every launch, a resume too, so the folder's count moves on either way.
    let name = title.map_or_else(|| auto_session_name(work_dir, home), str::to_string);
    match (startup, resume) {
        // `buildStartupLaunchCommand`: the title only (an auto name is taken, never typed), no flags.
        (Some(line), _) => ll::append_session_name(line, title),
        (None, Some(id)) => ll::claude_resume_line(id, f.permission_mode, f.model, f.effort),
        (None, None) => ll::apply_claude_launch_flags(
            &ll::append_session_name("claude", Some(&name)),
            f.model,
            f.effort,
        ),
    }
}

/// `withStatusLineTap`.
fn tapped(line: String, home: &str) -> String {
    use liteplus_server::launch_line as ll;
    let disabled = std::env::var("AASC_DISABLE_STATUSLINE_TAP").is_ok_and(|v| v == "1");
    if ll::status_line_tap_on(std::path::Path::new(home), disabled) {
        ll::apply_status_line_tap(&line)
    } else {
        line
    }
}

fn random_tail() -> String {
    let n = uuid::Uuid::new_v4().as_u128();
    let mut out = String::new();
    let mut v = n;
    for _ in 0..6 {
        out.push(char::from_digit((v % 36) as u32, 36).unwrap_or('0'));
        v /= 36;
    }
    out
}

/// Starts the login shell, then types the launch once the shell has printed and gone quiet
/// (Node's `detectShellReady`, 2 s at most for a local shell).
/// What to type once `Claude Code` shows, and when to stop waiting for it (never, for a fresh launch).
struct AfterStart {
    commands: Vec<String>,
    give_up: Option<std::time::Duration>,
    /// The wait starts once the line is typed, not at the request.
    from_gate: bool,
    /// Launch settings the terminal keeps, and the Automation mark for its environment.
    tmux: bool,
    remote_control: Option<String>,
    lite: bool,
    ops: bool,
    /// The connection to make instead of a login shell, and a password login's password (kept nowhere else).
    login: Option<Login>,
    password: Option<String>,
}

/// Where a relaunch runs when that is another computer, and who types its line there.
pub struct Place {
    pub login: Login,
    pub quoting: Quoting,
}

/// `detectShellReady` for a remote shell: its prompt, after 50 ms of quiet, or 10 s; false when it ended.
async fn remote_ready(rx: &mut tokio::sync::mpsc::UnboundedReceiver<Vec<u8>>) -> bool {
    use tokio::time::{Duration, Instant, timeout_at};
    let deadline = Instant::now() + Duration::from_millis(ssh::READY_TIMEOUT_MS);
    let mut watch = ReadyWatch::default();
    let mut check_at = None;
    loop {
        match timeout_at(check_at.unwrap_or(deadline).min(deadline), rx.recv()).await {
            Ok(Some(bytes)) => {
                watch.feed(&String::from_utf8_lossy(&bytes));
                check_at = Some(Instant::now() + Duration::from_millis(ssh::READY_QUIET_MS));
            }
            Ok(None) => return false,
            Err(_) if Instant::now() >= deadline || watch.at_prompt() => return true,
            Err(_) => check_at = None,
        }
    }
}

/// Feeds a password login's output to its watch and types the password when it is asked for.
fn watch_password(
    slot: &Mutex<Option<(std::time::Instant, PasswordWatch, String)>>,
    id: &str,
    bytes: &[u8],
) {
    let Ok(mut held) = slot.lock() else { return };
    let Some((since, watch, password)) = held.as_mut() else {
        return;
    };
    let over = since.elapsed() >= std::time::Duration::from_millis(ssh::PASSWORD_WATCH_MS);
    if !over && watch.feed(&String::from_utf8_lossy(bytes)) {
        let (id, line) = (id.to_string(), format!("{password}\r"));
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(ssh::PASSWORD_DELAY_MS));
            if let Some(t) = term(&id) {
                let _ = t.pty.write(line.as_bytes());
            }
        });
    }
    if over || watch.is_done() {
        *held = None;
    }
}

fn spawn(
    id: &str,
    cwd: &str,
    command: &str,
    after_start: AfterStart,
    gate: Option<tokio::sync::oneshot::Receiver<Option<tokio::time::Instant>>>,
) -> std::io::Result<Arc<Term>> {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into());
    let remote = after_start.login.is_some();
    let (program, args, cwd) = match &after_start.login {
        Some(login) => ("ssh".into(), ssh::args(login, &home()), home()),
        None => (shell, vec!["-l".into()], cwd.to_string()),
    };
    let launch = Launch {
        program,
        args,
        cwd: cwd.into(),
        // The Automation mark lives in this computer's environment: a remote agent never has it.
        env: launch_env(std::env::vars(), id, None, after_start.lite && !remote),
        cols: 120,
        rows: 40,
        ring_bytes: RING_BYTES.load(std::sync::atomic::Ordering::Relaxed),
    };
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Vec<u8>>();
    let out_id = id.to_string();
    let exit_id = id.to_string();
    // Auto-confirm Claude Code's folder-trust prompt (createTerminal, every launch): the last 8192
    // characters of output, answered with Enter once, watched for 60 s.
    let trust: Mutex<Option<(std::time::Instant, String)>> =
        Mutex::new(Some((std::time::Instant::now(), String::new())));
    let trust_id = id.to_string();
    let password = after_start
        .password
        .clone()
        .filter(|p| remote && !p.is_empty());
    let password =
        Mutex::new(password.map(|p| (std::time::Instant::now(), PasswordWatch::default(), p)));
    let pty = Pty::spawn(
        launch,
        move |bytes| {
            watch_password(&password, &trust_id, bytes);
            if let Ok(mut watch) = trust.lock()
                && let Some((since, buffer)) = watch.as_mut()
            {
                if since.elapsed() > std::time::Duration::from_secs(60) {
                    *watch = None;
                } else {
                    buffer.push_str(&String::from_utf8_lossy(bytes));
                    let extra = buffer.chars().count().saturating_sub(8192);
                    if extra > 0 {
                        *buffer = buffer.chars().skip(extra).collect();
                    }
                    if liteplus_server::launch_line::shows_trust_prompt(buffer) {
                        *watch = None;
                        if let Some(t) = term(&trust_id) {
                            let _ = t.pty.write(b"\r");
                        }
                    }
                }
            }
            // Read until the line is typed and, when something waits for Claude Code, until its banner.
            if !tx.is_closed() {
                let _ = tx.send(bytes.to_vec());
            }
            if let Some(t) = term(&out_id) {
                t.last_output
                    .store(now_ms() as u64, std::sync::atomic::Ordering::Relaxed);
                let frame = output_frame(&out_id, bytes);
                if let Ok(mut subs) = t.subs.lock() {
                    subs.retain(|s| s.send(frame.clone()).is_ok());
                }
            }
        },
        move || {
            if let Some(t) = term(&exit_id) {
                let frame = format!(
                    "{{\"type\":\"terminal_closed\",\"terminalId\":\"{exit_id}\",\"reason\":\"exited\"}}"
                );
                if let Ok(subs) = t.subs.lock() {
                    for s in subs.iter() {
                        let _ = s.send(frame.clone());
                    }
                }
            }
            let gone = TERMS.lock().ok().and_then(|mut t| t.remove(&exit_id));
            if gone.is_none() {
                return; // closed on purpose: `close` did the rest, and the card is not told
            }
            let_go(&exit_id);
        },
    )?;
    let t = Arc::new(Term {
        pty,
        subs: Mutex::new(Vec::new()),
        tmux: after_start.tmux,
        remote_control: after_start.remote_control.clone(),
        ops: after_start.ops,
        last_output: std::sync::atomic::AtomicU64::new(0),
    });
    if let Ok(mut terms) = TERMS.lock() {
        terms.insert(id.to_string(), Arc::clone(&t));
    }
    // A shell that ended before it was listed found nothing to take off the list.
    if t.pty.has_exited() && TERMS.lock().is_ok_and(|mut l| l.remove(id).is_some()) {
        let_go(id);
    }
    let typed = Arc::clone(&t);
    let typed_id = id.to_string();
    let line = format!("{command}\r");
    // `maybeInjectUltracode` starts its 30 s at the request, before any wait for a restore slot.
    let mut give_up_at = after_start
        .give_up
        .map(|limit| tokio::time::Instant::now() + limit);
    tokio::spawn(async move {
        let quiet = std::time::Duration::from_millis(300);
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(2);
        let mut seen = false;
        if remote && !remote_ready(&mut rx).await {
            return;
        }
        if !remote {
            loop {
                match tokio::time::timeout_at(
                    deadline.min(tokio::time::Instant::now() + quiet),
                    rx.recv(),
                )
                .await
                {
                    Ok(Some(_)) => seen = true,
                    Ok(None) => return,
                    Err(_) if seen || tokio::time::Instant::now() >= deadline => break,
                    Err(_) => {}
                }
            }
        }
        // A paced restore types once it has a slot (`typeRestoredLaunch` → `enqueueRestoreLaunch`);
        // a terminal dropped from the line types nothing.
        if let Some(gate) = gate {
            let Ok(asked) = gate.await else { return };
            // `injectClaudeCommandsWhenReady` is called as the line is handed over, ready shell or not.
            if let (Some(limit), Some(at)) = (after_start.give_up, asked) {
                give_up_at = Some(at + limit);
            }
        }
        if after_start.from_gate {
            give_up_at = after_start
                .give_up
                .map(|limit| tokio::time::Instant::now() + limit);
        }
        let _ = typed.pty.write(line.as_bytes());
        if after_start.commands.is_empty() {
            return;
        }
        // The output after the line, last 16 KiB, until `Claude Code` shows once escapes are removed.
        let banner = async {
            let mut buffer: Vec<u8> = Vec::new();
            while let Some(chunk) = rx.recv().await {
                buffer.extend(chunk);
                if buffer.len() > 16384 {
                    buffer.drain(..buffer.len() - 16384);
                }
                let text = String::from_utf8_lossy(&buffer);
                if liteplus_server::launch_line::strip_ansi_esc(&text).contains("Claude Code") {
                    return true;
                }
            }
            false
        };
        let seen = match give_up_at {
            Some(at) => tokio::time::timeout_at(at, banner).await.unwrap_or(false),
            None => banner.await,
        };
        drop(rx);
        if !seen {
            return;
        }
        // Node waits 2.5 s for the prompt, then types each 800 ms apart, while the terminal lives.
        tokio::time::sleep(std::time::Duration::from_millis(2500)).await;
        for (i, cmd) in after_start.commands.iter().enumerate() {
            if i > 0 {
                tokio::time::sleep(std::time::Duration::from_millis(800)).await;
            }
            if let Some(t) = term(&typed_id) {
                let _ = t.pty.write(format!("{cmd}\r").as_bytes());
            }
        }
    });
    Ok(t)
}

/// A relaunch's terminal, open with nothing typed yet. Dropped without `type_it`, it never types.
pub struct Opened {
    pub id: String,
    gate: Gate,
}

impl Opened {
    /// Types the line once the shell is ready (`writeWhenReady`); the terminal's id.
    pub fn type_it(self) -> String {
        let _ = self.gate.send(Some(tokio::time::Instant::now()));
        self.id
    }
}

/// `createTerminal` with `command: ''`, for a relaunch that types `line` later, then `commands` once
/// Claude Code shows.
pub fn open(
    dir: &str,
    line: &str,
    commands: Vec<String>,
    give_up: std::time::Duration,
    lite: bool,
    place: Option<Place>,
) -> Option<Opened> {
    open_with(dir, line, commands, give_up, lite, false, place)
}

fn open_with(
    dir: &str,
    line: &str,
    commands: Vec<String>,
    give_up: std::time::Duration,
    lite: bool,
    ops: bool,
    place: Option<Place>,
) -> Option<Opened> {
    let home = home();
    let work_dir = match dir.strip_prefix('~') {
        Some(rest) => format!("{home}{rest}"),
        None => dir.to_string(),
    };
    let id = format!("term-{}-{}", now_ms() as u64, random_tail());
    let _ = RUNTIME.set(tokio::runtime::Handle::current());
    // Every terminal takes an auto name, though a relaunch never types it.
    let _ = auto_session_name(&work_dir, &home);
    let cwd = match std::path::Path::new(&work_dir).exists() {
        true => work_dir.as_str(),
        false => home.as_str(),
    };
    let after = AfterStart {
        commands,
        give_up: Some(give_up),
        from_gate: false,
        tmux: false,
        remote_control: None,
        lite,
        ops,
        login: place
            .as_ref()
            .map(|p| p.login.clone())
            .filter(|l| !ssh::is_this_computer(&l.host)),
        password: None,
    };
    let line = match &place {
        Some(p) if !ops => format!("{}{line}", ssh::prefix(&id, dir, p.quoting)),
        _ => line.to_string(),
    };
    let line = match &after.login {
        Some(_) => line,
        None => tapped(line, &home),
    };
    let (gate, opens) = tokio::sync::oneshot::channel();
    match spawn(&id, cwd, &line, after, Some(opens)) {
        Ok(_) => Some(Opened { id, gate }),
        Err(e) => {
            eprintln!("[front door] terminal {id} failed: {e}");
            None
        }
    }
}

/// A session's extra shell (`isOps`): nothing is typed into it and it takes no session slot.
pub fn open_ops(dir: &str, login: Option<Login>) -> Option<String> {
    let quoting = Quoting::Raw;
    let place = login.map(|login| Place { login, quoting });
    let opened = open_with(
        dir,
        "",
        Vec::new(),
        std::time::Duration::ZERO,
        false,
        true,
        place,
    )?;
    Some(opened.id)
}

/// `checkTerminalCapacity` over this server's terminals.
pub fn capacity(sessions: usize, ops: usize) -> Result<(), String> {
    let open: Vec<bool> = TERMS
        .lock()
        .map(|t| t.values().map(|t| t.ops).collect())
        .unwrap_or_default();
    liteplus_server::terminal_capacity::check(&open, sessions, ops)
}

/// What a restart takes over from a terminal: in tmux, and its Remote Control name.
pub fn launch_settings(id: &str) -> (bool, Option<String>) {
    term(id).map_or((false, None), |t| (t.tmux, t.remote_control.clone()))
}

/// `injectClaudeCommandsWhenReady` on a terminal already running: the output from now on.
pub fn inject_when_ready(id: &str, command: &str, give_up: std::time::Duration) {
    let Some(t) = term(id) else { return };
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<String>();
    if let Ok(mut subs) = t.subs.lock() {
        subs.push(tx);
    }
    let (id, command) = (id.to_string(), command.to_string());
    tokio::spawn(async move {
        let banner = async {
            let mut buffer: Vec<u8> = Vec::new();
            while let Some(frame) = rx.recv().await {
                let Some(Json::Obj(m)) = parse(&units(&frame)) else {
                    continue;
                };
                let data = str_field(&m, "data").unwrap_or_default();
                buffer.extend(liteplus_server::pty::node_base64(&data));
                if buffer.len() > 16384 {
                    buffer.drain(..buffer.len() - 16384);
                }
                let text = String::from_utf8_lossy(&buffer);
                if liteplus_server::launch_line::strip_ansi_esc(&text).contains("Claude Code") {
                    return true;
                }
            }
            false
        };
        if tokio::time::timeout(give_up, banner).await != Ok(true) {
            return;
        }
        drop(rx);
        tokio::time::sleep(std::time::Duration::from_millis(2500)).await;
        if let Some(t) = term(&id) {
            let _ = t.pty.write(format!("{command}\r").as_bytes());
        }
    });
}

/// The launch kinds Rust types itself: plain `claude` (`command` absent or `claude`), or a workspace
/// restore's `command: ''` with a `startupCommand`, which Node types as it is (named, then tapped).
/// A startup line Node would rewrite further (Codex and OpenCode launch flags, a central's MCP keys),
/// one over the schema's 1024, one beside a resume (whose line is built from it) or a blank one stays Node's.
fn launch_kind_is_plain(o: &Object) -> bool {
    let startup = o.get(&units("startupCommand"));
    match o.get(&units("command")) {
        None => startup.is_none(),
        Some(Json::Str(c)) if *c == units("claude") => startup.is_none(),
        Some(Json::Str(c)) if c.is_empty() => {
            let Some(Json::Str(line)) = startup else {
                return false;
            };
            let text = String::from_utf16_lossy(line).to_lowercase();
            !line.is_empty()
                && line.len() <= 1024
                && match o.get(&units("resumeSessionId")) {
                    None => true,
                    Some(Json::Str(r)) => r.is_empty(),
                    Some(_) => false,
                }
                && !["codex", "opencode", "aasc_mcp_token", "mcp_servers."]
                    .iter()
                    .any(|w| text.contains(w))
        }
        _ => false,
    }
}

/// The schema's checks on the folder, the names and the login; a body that fails one is Node's 400.
fn fields_are_valid(o: &Object) -> bool {
    let text = |k: &str, ok: &dyn Fn(&str) -> bool| match o.get(&units(k)) {
        None => true,
        Some(Json::Str(t)) => ok(&String::from_utf16_lossy(t)),
        Some(_) => false,
    };
    let short = |max: usize| move |t: &str| t.encode_utf16().count() <= max;
    let id = |t: &str| {
        (1..=200).contains(&t.len())
            && t.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    };
    text("host", &|t| ssh::no_shell_meta(t, 255))
        && text("username", &ssh::valid_username)
        && text("password", &short(256))
        && text("privateKeyPath", &|_| true)
        && text("authMethod", &|t| ["key", "password"].contains(&t))
        && text("workingDir", &|t| {
            t.encode_utf16().count() <= 1024
                && ssh::no_shell_meta(t.strip_prefix('~').unwrap_or(t), usize::MAX)
        })
        && text("sessionTitle", &short(500))
        && text("originalSessionId", &short(200))
        && text("resumeSessionId", &id)
        && match o.get(&units("port")) {
            None => true,
            Some(Json::Num(n)) => n.fract() == 0.0 && (1.0..=65535.0).contains(n),
            Some(_) => false,
        }
        && ["forceNew", "requireExistingDir"]
            .iter()
            .all(|k| matches!(o.get(&units(k)), None | Some(Json::Bool(_))))
}

fn working_dir_absent(o: &Object) -> bool {
    str_field(o, "workingDir").is_none_or(|d| d.is_empty())
}

fn quoted(text: &str) -> String {
    String::from_utf16_lossy(&liteplus_jsjson::stringify(&Json::Str(units(text))))
}

/// `_lastUsedUsername`, or this computer's own.
static LAST_USERNAME: Mutex<Option<String>> = Mutex::new(None);

fn username_for(asked: Option<String>) -> String {
    // `userInfo().username`: the account, whatever `$USER` says.
    let own = || liteplus_server::ssh::account().unwrap_or_else(|| "local".into());
    let Ok(mut last) = LAST_USERNAME.lock() else {
        return asked.unwrap_or_else(own);
    };
    let name = asked.or_else(|| last.clone()).unwrap_or_else(own);
    *last = Some(name.clone());
    name
}

/// `POST /api/terminals` for a plain `claude` launch, here or over SSH, in switched mode.
pub async fn create(State(node): State<Original>, req: Request) -> Response {
    if !*SWITCHED || !crate::local::is_plain_local(&req) {
        return original::proxy(State(node), req).await;
    }
    let (parts, body) = req.into_parts();
    let Ok(bytes) = crate::gate::read(body, MAX_BODY).await else {
        return (
            axum::http::StatusCode::PAYLOAD_TOO_LARGE,
            "payload too large",
        )
            .into_response();
    };
    let parsed = crate::closing::json_text(&parts.headers, &bytes).and_then(|t| parse(&units(t)));
    let plain = match &parsed {
        Some(Json::Obj(o)) => {
            o.iter()
                .all(|(k, _)| HANDLED.iter().any(|h| units(h) == *k))
                && launch_kind_is_plain(o)
                && fields_are_valid(o)
                // `useTmux: z.boolean()`; `tmuxSession` in `[a-zA-Z0-9_.-]+` and, for createTerminal, at most 128.
                && matches!(o.get(&units("useTmux")), None | Some(Json::Bool(_)))
                && match o.get(&units("tmuxSession")) {
                    None => true,
                    Some(Json::Str(t)) => {
                        let t = String::from_utf16_lossy(t);
                        !t.is_empty()
                            && t.len() <= 128
                            && t.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
                    }
                    Some(_) => false,
                }
                // Zod's `permissionMode: z.string().max(100)`: anything else is Node's 400.
                && match o.get(&units("permissionMode")) {
                    None => true,
                    Some(Json::Str(t)) => t.len() <= 100,
                    Some(_) => false,
                }
                // Zod's remoteControlName: a string of at most 100, `[a-zA-Z0-9_.-]+`; anything else is a 400.
                && match o.get(&units("remoteControlName")) {
                    None => true,
                    Some(Json::Str(t)) => {
                        let t = String::from_utf16_lossy(t);
                        !t.is_empty()
                            && t.len() <= 100
                            && t.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
                    }
                    Some(_) => false,
                }
        }
        _ => false,
    };
    let Some(Json::Obj(body)) = parsed.filter(|_| plain) else {
        return original::proxy(State(node), Request::from_parts(parts, Body::from(bytes))).await;
    };
    if let Err(why) = capacity(1, 0) {
        let body = format!("{{\"success\":false,\"error\":{}}}", quoted(&why));
        return (axum::http::StatusCode::TOO_MANY_REQUESTS, json(body)).into_response();
    }
    let host = str_field(&body, "host").filter(|h| !ssh::is_this_computer(h));
    let remote = host.is_some();
    let working_dir = str_field(&body, "workingDir")
        .filter(|d| !d.is_empty())
        .unwrap_or_else(|| "~".into());
    let home = home();
    let work_dir = match working_dir.strip_prefix('~') {
        Some(rest) => format!("{home}{rest}"),
        None => working_dir.clone(),
    };
    if matches!(
        body.get(&units("requireExistingDir")),
        Some(Json::Bool(true))
    ) && !remote
        && !working_dir_absent(&body)
        && !std::path::Path::new(&work_dir).is_dir()
    {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            json(format!(
                "{{\"success\":false,\"error\":{}}}",
                quoted(&format!("Directory not found: {working_dir}"))
            )),
        )
            .into_response();
    }
    let login = Login {
        host: host.unwrap_or_else(|| "localhost".into()),
        port: match body.get(&units("port")) {
            Some(Json::Num(n)) => *n,
            _ => 22.0,
        },
        username: username_for(str_field(&body, "username")),
        auth_method: str_field(&body, "authMethod").unwrap_or_else(|| "key".into()),
        key_path: str_field(&body, "privateKeyPath"),
    };
    let title = str_field(&body, "sessionTitle").filter(|t| !t.is_empty());
    // The schema's `.catch(undefined)`: an effort outside the enum, or a model outside its charset, is dropped.
    let effort = str_field(&body, "effortLevel").filter(|e| {
        [
            "minimal",
            "low",
            "medium",
            "high",
            "xhigh",
            "max",
            "ultracode",
        ]
        .contains(&e.as_str())
    });
    let model = str_field(&body, "model").filter(|m| {
        m.encode_utf16().count() <= 100
            && !m.is_empty()
            && m.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    });
    let permission_mode = str_field(&body, "permissionMode").filter(|p| !p.is_empty());
    let force = matches!(body.get(&units("forceNew")), Some(Json::Bool(true)));
    let original = str_field(&body, "originalSessionId").filter(|o| !o.is_empty());
    let resume = str_field(&body, "resumeSessionId").filter(|r| !r.is_empty());
    if !force
        && let Some(orig) = &original
        && let Some((id, has_terminal)) = live_by_id(orig)
    {
        // `getSession(originalSessionId)` (aliases followed): a live card is reused.
        let id = String::from_utf16_lossy(&id);
        return json(format!(
            "{{\"ok\":true,\"terminalId\":\"{id}\",\"deduplicated\":true,\"hasTerminal\":{has_terminal}}}"
        ));
    }
    if !force
        && original.is_none()
        && let Some((id, has_terminal)) =
            active_by_config(&work_dir, &login.host, "claude", title.as_deref())
    {
        let id = String::from_utf16_lossy(&id);
        return json(format!(
            "{{\"ok\":true,\"terminalId\":\"{id}\",\"deduplicated\":true,\"hasTerminal\":{has_terminal}}}"
        ));
    }
    let id = format!("term-{}-{}", now_ms() as u64, random_tail());
    let flags = Flags {
        permission_mode: permission_mode.as_deref(),
        model: model.as_deref(),
        effort: effort.as_deref(),
    };
    // `stripCentralLaunch(sanitizeModelInCommand(startupCommand))`: the strip is a no-op here, as lines
    // naming a central's keys went to Node.
    let startup = str_field(&body, "startupCommand")
        .map(|c| liteplus_server::launch_line::sanitize_model_in_command(&c));
    let line = launch_line(
        startup.as_deref(),
        resume.as_deref(),
        title.as_deref(),
        &work_dir,
        &home,
        &flags,
    );
    // A fresh launch runs in tmux when asked (`buildLaunchCmd`); a restore's typed line never does.
    let tmux_session = str_field(&body, "tmuxSession");
    let use_tmux = matches!(body.get(&units("useTmux")), Some(Json::Bool(true)));
    let fresh = startup.is_none() && resume.is_none();
    let line = if remote && fresh {
        ssh::launch_line(
            &line,
            &id,
            &work_dir,
            tmux_session.as_deref(),
            use_tmux,
            now_ms() as u64,
        )
    } else if remote {
        format!("{}{line}", ssh::prefix(&id, &working_dir, Quoting::Escaped))
    } else if fresh {
        let line = tapped(line, &home);
        liteplus_server::launch_line::local_tmux_line(
            &line,
            &id,
            tmux_session.as_deref(),
            use_tmux,
            now_ms() as u64,
        )
    } else {
        tapped(line, &home)
    };
    // A fresh launch: createTerminal's own step (`baseCommand` is `claude`), given up 30 s after it was typed. A resume
    // spawns blank and types its line later, so only `maybeInjectUltracode` runs: `/effort ultracode` alone,
    // given up after 30 s without the banner.
    let remote_control = str_field(&body, "remoteControlName");
    let after_start = AfterStart {
        commands: if startup.is_some() {
            Vec::new()
        } else {
            liteplus_server::launch_line::after_start_commands(
                "claude",
                effort.as_deref(),
                if resume.is_some() {
                    None
                } else {
                    remote_control.as_deref()
                },
            )
        },
        give_up: Some(std::time::Duration::from_secs(30)),
        from_gate: fresh,
        tmux: tmux_session.is_some() || use_tmux,
        remote_control: remote_control.clone(),
        lite: false,
        ops: false,
        login: remote.then(|| login.clone()),
        password: str_field(&body, "password"),
    };
    let _ = RUNTIME.set(tokio::runtime::Handle::current());
    // `restoreBatch` paces only the lines a restore types (a resume or a startup command).
    let paced = matches!(body.get(&units("restoreBatch")), Some(Json::Bool(true)))
        && (startup.is_some() || resume.is_some());
    let (gate_tx, gate) = match paced {
        true => {
            let (tx, rx) = tokio::sync::oneshot::channel();
            (Some(tx), Some(rx))
        }
        false => (None, None),
    };
    if let Err(e) = spawn(&id, &work_dir, &line, after_start, gate) {
        eprintln!("[front door] terminal {id} failed: {e}");
        return (
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            json("{\"success\":false,\"error\":\"Failed to create terminal\"}".into()),
        )
            .into_response();
    }
    let card = TerminalCard {
        terminal_id: id.clone(),
        host: login.host,
        username: login.username,
        port: login.port,
        auth_method: login.auth_method,
        key_path: login.key_path,
        working_dir,
        work_dir,
        home,
        title: title.as_deref().map(units),
        // `effectiveCommand`: `command || startupCommand || 'claude'`.
        command: startup.clone().unwrap_or_else(|| "claude".into()),
        startup_command: startup.clone(),
        fork_of: None,
        floating: false,
        character_model: None,
        permission_mode: permission_mode.clone(),
        model: model.clone(),
        effort_level: effort.clone(),
    };
    // `addPendingLink`: of the command's agent; a resume's blank shell names none.
    let cli = match (&startup, &resume) {
        (Some(line), _) => liteplus_server::session_store::agent_kind_of_command(line),
        (None, Some(_)) => None,
        (None, None) => Some("claude"),
    };
    crate::copies::register(&card, Some(cli.map(units)));
    if let Some(orig) = &original
        && let Ok(mut aliases) = crate::native::ALIASES.lock()
    {
        aliases.insert(orig.clone(), id.clone());
    }
    // `setLaunchResumeId`: the card remembers which conversation its launch resumed.
    if let Some(r) = resume.filter(|r| *r != id) {
        if let Ok(mut store) = STORE.lock()
            && let Some(o) = store.get_mut(&units(&id))
        {
            o.set(units("launchResumeId"), Json::Str(units(&r)));
        }
        crate::broadcast::now(&units(&id));
    }
    if let Some(tx) = gate_tx {
        start_launches(restore_queue(|q| q.enqueue(&id, tx)));
    }
    json(format!("{{\"ok\":true,\"terminalId\":\"{id}\"}}"))
}

/// `POST /api/config/terminal-buffer`: Node checks and clamps it (it still opens the other CLIs'
/// terminals), and the size it answers is this side's too.
pub async fn set_buffer(State(node): State<Original>, req: Request) -> Response {
    let res = original::proxy(State(node), req).await;
    if !res.status().is_success() {
        return res;
    }
    let (head, body) = res.into_parts();
    let Ok(bytes) = crate::gate::read(body, MAX_BODY).await else {
        return axum::http::StatusCode::BAD_GATEWAY.into_response();
    };
    let said = std::str::from_utf8(&bytes)
        .ok()
        .and_then(|t| parse(&units(t)));
    if let Some(Json::Obj(o)) = said
        && let Some(Json::Obj(data)) = o.get(&units("data"))
        && let Some(Json::Num(n)) = data.get(&units("bytes"))
    {
        RING_BYTES.store(*n as usize, std::sync::atomic::Ordering::Relaxed);
    }
    Response::from_parts(head, Body::from(bytes))
}

/// A browser frame for a Rust-owned terminal, handled here; `false` sends it on to Node.
/// `to_browser` is that socket's own outgoing queue.
pub fn browser_frame(text: &str, to_browser: &UnboundedSender<String>) -> bool {
    if !*SWITCHED {
        return false;
    }
    let Some(Json::Obj(m)) = parse(&units(text)) else {
        return false;
    };
    let (Some(kind), Some(id)) = (str_field(&m, "type"), str_field(&m, "terminalId")) else {
        return false;
    };
    let Some(t) = term(&id) else { return false };
    let subscribed = t
        .subs
        .lock()
        .is_ok_and(|subs| subs.iter().any(|s| s.same_channel(to_browser)));
    match kind.as_str() {
        "terminal_subscribe" => {
            let _ = to_browser.send(format!(
                "{{\"type\":\"terminal_ready\",\"terminalId\":\"{id}\"}}"
            ));
            let replay = t.pty.snapshot();
            if !replay.is_empty() {
                let _ = to_browser.send(output_frame(&id, &replay));
            }
            if let Ok(mut subs) = t.subs.lock()
                && !subscribed
            {
                subs.push(to_browser.clone());
            }
            // A restored card still waiting for its launch slot starts now that someone is looking at it.
            if let Some(started) = restore_queue(|q| q.promote(&id)) {
                start_launches(vec![started]);
            }
            true
        }
        "terminal_disconnect" => {
            if let Ok(mut subs) = t.subs.lock() {
                subs.retain(|s| !s.same_channel(to_browser));
            }
            true
        }
        // Only for a socket subscribed to the terminal.
        "terminal_input" => {
            let data = str_field(&m, "data").filter(|d| d.encode_utf16().count() <= 262_144);
            if let Some(data) = data.filter(|_| subscribed) {
                write_input(&id, &data);
                crate::dialogs::note_input(&id, &data);
            }
            true
        }
        "terminal_resize" => {
            let n = |k: &str, max: f64| match m.get(&units(k)) {
                Some(Json::Num(v)) if *v >= 1.0 && *v <= max && v.fract() == 0.0 && subscribed => {
                    Some(*v as u16)
                }
                _ => None,
            };
            if let (Some(c), Some(r)) = (n("cols", 500.0), n("rows", 200.0)) {
                let _ = t.pty.resize(c, r);
            }
            true
        }
        _ => false,
    }
}

/// Closes every Rust-owned terminal (the front door is stopping).
pub fn close_all() {
    let all: Vec<Arc<Term>> = TERMS
        .lock()
        .map(|t| t.values().cloned().collect())
        .unwrap_or_default();
    let closing: Vec<_> = all
        .into_iter()
        .map(|t| std::thread::spawn(move || t.pty.close()))
        .collect();
    for c in closing {
        let _ = c.join();
    }
}
