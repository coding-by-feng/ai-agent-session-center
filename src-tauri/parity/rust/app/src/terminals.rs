//! Switched mode (`LITEPLUS_SWITCHED=1`, tests only until the WebSocket is ported): Rust owns
//! the terminals end to end, whatever runs in them. `POST /api/terminals` starts the PTY and the
//! connecting card here, hooks go to the Rust store only, and the WebSocket relay serves those
//! terminals' subscribe, input, resize and output itself. A central is started as a plain session.
use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};

use axum::body::Body;
use axum::extract::{Request, State};
use axum::response::{IntoResponse, Response};
use base64::Engine;
use liteplus_jsjson::{Json, Object, parse, units};
use liteplus_server::launch_kinds::{api_key_env, strip_central};
use liteplus_server::launch_line;
use liteplus_server::launch_queue::{
    LAUNCH_SLOT_TIMEOUT_MS, LaunchQueue, MAX_CONCURRENT_LAUNCHES, Started,
};
use liteplus_server::pty::{Decoder, Launch, Pty, launch_env};
use liteplus_server::shell_words;
use liteplus_server::ssh::{self, Login, PasswordWatch, Quoting, ReadyWatch};
use tokio::sync::mpsc::UnboundedSender;

use crate::native::{STORE, json, now_ms};
use crate::original::{self, Original};

pub static SWITCHED: LazyLock<bool> =
    LazyLock::new(|| std::env::var("LITEPLUS_SWITCHED").is_ok_and(|v| v == "1"));

/// `restoreLaunches`: a workspace restore's launches, a few at a time. A start is its terminal's gate.
/// A relaunch's gate says when it was asked to type.
pub type Gate = tokio::sync::oneshot::Sender<Option<tokio::time::Instant>>;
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

/// Runs it on the server's runtime, from any thread.
pub fn run(work: impl Future<Output = ()> + Send + 'static) {
    match tokio::runtime::Handle::try_current()
        .ok()
        .or_else(|| RUNTIME.get().cloned())
    {
        Some(rt) => drop(rt.spawn(work)),
        None => eprintln!("[front door] no runtime to work on"),
    }
}

/// Remembers the runtime this is called on.
pub fn enter_runtime() {
    let _ = RUNTIME.set(tokio::runtime::Handle::current());
}

/// `enqueueRestoreLaunch`: the gate opens when the launch has its slot.
pub fn pace(id: &str, gate: Gate) {
    start_launches(restore_queue(|q| q.enqueue(id, gate)));
}

/// `releaseRestoreLaunch`: the terminal's CLI reported (`handleEvent`) or the terminal is gone.
pub fn release_restore_launch(terminal_id: &str) {
    start_launches(restore_queue(|q| q.release(terminal_id)));
}

/// The replay buffer of terminals opened from now on (`setReplayBufferBytes`).
static RING_BYTES: std::sync::atomic::AtomicUsize =
    std::sync::atomic::AtomicUsize::new(1024 * 1024);
const MAX_BODY: usize = 1024 * 1024;

/// A socket that asked for a terminal, and what it has of its output already.
struct Sub {
    tx: UnboundedSender<String>,
    from: u64,
}

/// Where the answer to a timed keystroke goes, its number and when it was typed.
type Probe = (UnboundedSender<String>, f64, std::time::Instant);
/// `PROBE_EXPIRE_MS`.
const PROBE_MS: f64 = 2000.0;

struct Term {
    pty: Pty,
    subs: Mutex<Vec<Sub>>,
    probe: Mutex<Option<Probe>>,
    /// Kept for a restart (`getTerminalRelaunchSettings`, `isTmuxBackedTerminal`).
    tmux: bool,
    remote_control: Option<String>,
    api_key: Option<String>,
    ops: bool,
    /// What `getTerminals` lists: in the order they were opened.
    listed: Listed,
    /// `tapTerminalOutput`: the raw output from now on.
    taps: Mutex<Vec<tokio::sync::mpsc::Sender<Vec<u8>>>>,
    readers: Mutex<crate::readers::Readers>,
    /// `noteTerminalOutput`.
    last_output: std::sync::atomic::AtomicU64,
}

#[derive(Clone, Default)]
pub struct Listed {
    pub host: String,
    pub work_dir: String,
    pub command: String,
    pub seq: u64,
    pub created_at: f64,
}
static OPENED: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

static TERMS: LazyLock<Mutex<HashMap<String, Arc<Term>>>> = LazyLock::new(Default::default);

fn term(id: &str) -> Option<Arc<Term>> {
    TERMS.lock().ok()?.get(id).cloned()
}

/// `isOpsTerminal`: a session's ops shell (a plain command prompt, no agent).
pub fn is_ops(id: &str) -> bool {
    term(id).is_some_and(|t| t.ops)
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
        crate::readers::written(id, &data);
    }
}

/// What its screen is read for.
pub fn readers<R>(id: &str, f: impl FnOnce(&mut crate::readers::Readers) -> R) -> Option<R> {
    let t = term(id)?;
    let mut readers = t.readers.lock().ok()?;
    Some(f(&mut readers))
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

pub fn str_field(o: &Object, key: &str) -> Option<String> {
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

/// What a terminal is typed once its shell is ready.
pub enum Typed {
    /// `command: ''` with nothing to follow: a plain shell.
    Nothing,
    /// `writeWhenReady`.
    Line(String),
    /// The same on another computer, with what goes before it (`ssh::prefix`, encoded already).
    After(String, String),
    /// `createTerminal`'s own launch, still to be wrapped for tmux or the other computer.
    Fresh(Box<Fresh>),
    /// `writeWhenReady(…, { raw: true })`: a fixed line typed exactly as given, its Enter included (a CLI's login).
    Raw(String),
}

pub struct Fresh {
    pub command: String,
    pub work_dir: String,
    pub tmux_session: Option<String>,
    pub use_tmux: bool,
    pub lite: bool,
    pub api_key: Option<String>,
}

/// A line as it is typed into a shell, with the Enter; nothing when it cannot be told to be safe to type.
pub fn entered(line: &str) -> String {
    match shell_words::enterable(line) {
        Some(line) => line + "\r",
        None => {
            eprintln!("a line that cannot be read was not typed");
            String::new()
        }
    }
}

/// The longest line the kernel takes whole from a terminal no line editor reads yet.
const MAX_CANON: usize = 1000;
/// How long such a line waits for the editor, after the shell's own time is up.
const EDITOR_WAIT: std::time::Duration = std::time::Duration::from_secs(30);

/// May `line` be typed into `id` now? A line the kernel would cut, its Enter with it, waits for the shell's line editor.
async fn takes_whole(id: &str, line: &str) -> bool {
    let end = tokio::time::Instant::now() + EDITOR_WAIT;
    loop {
        let Some(t) = term(id) else { return false };
        if line.len() <= MAX_CANON || !t.pty.edits_lines() {
            return true;
        }
        if tokio::time::Instant::now() >= end {
            eprintln!("terminal {id}: its shell did not start in time, nothing typed");
            return false;
        }
        drop(t);
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
}

/// Types a line into an open terminal, a long one once the shell that comes back there reads for itself.
pub fn type_line(id: &str, line: &str) {
    if line.len() <= MAX_CANON {
        write_input(id, line);
        return;
    }
    let (id, line) = (id.to_string(), line.to_string());
    tokio::spawn(async move {
        if takes_whole(&id, &line).await {
            write_input(&id, &line);
        }
    });
}

/// A command as it is typed into an agent: one line, whatever the name in it holds.
fn command_entered(command: &str) -> String {
    shell_words::typed(command).replace('\n', " ") + "\r"
}

impl Fresh {
    fn key(&self) -> Option<(&'static str, &str)> {
        let key = self.api_key.as_deref().filter(|k| !k.is_empty());
        key.map(|k| (api_key_env(&self.command), k))
    }
}

impl Typed {
    /// The bytes to write, with the Enter. A Codex line may wait for `codex --help`.
    async fn text(self, id: &str, remote: bool) -> Option<String> {
        if let Typed::Raw(raw) = self {
            return Some(raw);
        }
        let (before, typed) = match self {
            Typed::After(before, line) => (before, Typed::Line(line)),
            Typed::Fresh(f) if remote && !f.use_tmux && f.tmux_session.is_none() => {
                let before = ssh::launch_prefix(id, &f.work_dir, f.key());
                (before, Typed::Line(f.command))
            }
            typed => (String::new(), typed),
        };
        let line = entered(&typed.line(id, remote).await?);
        (!line.is_empty()).then(|| before + &line)
    }

    async fn line(self, id: &str, remote: bool) -> Option<String> {
        match self {
            Typed::Nothing | Typed::Raw(_) => None,
            Typed::Line(line) | Typed::After(_, line) => {
                let line = match remote {
                    true => line,
                    false => tapped(crate::codex::with_flags(line).await, &home()),
                };
                Some(strip_central(&line))
            }
            Typed::Fresh(f) => {
                let now = now_ms() as u64;
                let tmux = f.tmux_session.as_deref();
                let line = match remote {
                    true => {
                        let key = f.key();
                        ssh::launch_line(&f.command, id, &f.work_dir, tmux, f.use_tmux, key, now)
                    }
                    false => {
                        let line = crate::codex::with_flags(f.command).await;
                        launch_line::local_tmux_line(&line, id, tmux, f.use_tmux, f.lite, now)
                    }
                };
                Some(line)
            }
        }
    }
}

/// This process's own environment; what is not UTF-8 is taken as Node takes it.
fn inherited() -> impl Iterator<Item = (String, String)> {
    let text = |s: std::ffi::OsString| s.to_string_lossy().into_owned();
    std::env::vars_os().map(move |(k, v)| (text(k), text(v)))
}

/// `withStatusLineTap`.
pub fn tapped(line: String, home: &str) -> String {
    let disabled = std::env::var("AASC_DISABLE_STATUSLINE_TAP").is_ok_and(|v| v == "1");
    if launch_line::status_line_tap_on(std::path::Path::new(home), disabled) {
        launch_line::apply_status_line_tap(&line)
    } else {
        line
    }
}

pub fn random_tail() -> String {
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
pub struct AfterStart {
    pub commands: Vec<String>,
    pub give_up: Option<std::time::Duration>,
    /// The wait starts once the line is typed, not at the request.
    pub from_gate: bool,
    /// Launch settings the terminal keeps, and the Automation mark for its environment.
    pub tmux: bool,
    pub remote_control: Option<String>,
    pub api_key: Option<String>,
    pub lite: bool,
    pub ops: bool,
    /// Answer Claude Code's folder-trust question (`autoConfirmTrust`).
    pub confirm_trust: bool,
    pub listed: Listed,
    /// The connection to make instead of a login shell, and a password login's password (kept nowhere else).
    pub login: Option<Login>,
    pub password: Option<String>,
}

/// Where a relaunch runs when that is another computer, and who types its line there.
pub struct Place {
    pub login: Login,
    pub quoting: Quoting,
}

/// `detectShellReady`: the shell's prompt, after 50 ms of quiet, or the time is up (`false`); `None` when it ended.
async fn shell_ready(rx: &mut tokio::sync::mpsc::Receiver<Vec<u8>>, limit_ms: u64) -> Option<bool> {
    use tokio::time::{Duration, Instant, timeout_at};
    let deadline = Instant::now() + Duration::from_millis(limit_ms);
    let mut watch = ReadyWatch::default();
    let mut decoder = Decoder::default();
    let mut check_at = None;
    loop {
        match timeout_at(check_at.unwrap_or(deadline).min(deadline), rx.recv()).await {
            Ok(Some(bytes)) => {
                watch.feed(&decoder.push(&bytes));
                check_at = Some(Instant::now() + Duration::from_millis(ssh::READY_QUIET_MS));
            }
            Ok(None) => return None,
            Err(_) if watch.at_prompt() => return Some(true),
            Err(_) if Instant::now() >= deadline => return Some(false),
            Err(_) => check_at = None,
        }
    }
}

/// Feeds a password login's output to its watch and types the password when it is asked for.
fn watch_password(
    slot: &Mutex<Option<(std::time::Instant, PasswordWatch, String)>>,
    id: &str,
    said: &str,
) {
    let Ok(mut held) = slot.lock() else { return };
    let Some((since, watch, password)) = held.as_mut() else {
        return;
    };
    let over = since.elapsed() >= std::time::Duration::from_millis(ssh::PASSWORD_WATCH_MS);
    if !over && watch.feed(said) {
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

pub fn spawn(
    id: &str,
    cwd: &str,
    typed: Typed,
    after_start: AfterStart,
    gate: Option<tokio::sync::oneshot::Receiver<Option<tokio::time::Instant>>>,
) -> std::io::Result<()> {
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
        env: {
            let lite = after_start.lite && !remote && !after_start.tmux;
            let mut env = launch_env(inherited(), id, None, lite);
            if let Some(key) = after_start.api_key.clone().filter(|k| !k.is_empty()) {
                let name = match &typed {
                    Typed::Fresh(f) => api_key_env(&f.command),
                    Typed::Line(line) | Typed::After(_, line) => api_key_env(line),
                    Typed::Nothing | Typed::Raw(_) => api_key_env("claude"),
                };
                env.retain(|(k, _)| k != name);
                env.push((name.into(), key));
            }
            env
        },
        cols: 120,
        rows: 40,
        ring_bytes: RING_BYTES.load(std::sync::atomic::Ordering::Relaxed),
    };
    let (tx, mut rx) = tokio::sync::mpsc::channel::<Vec<u8>>(UNREAD);
    let out_id = id.to_string();
    let exit_id = id.to_string();
    // Auto-confirm Claude Code's folder-trust prompt (createTerminal, every launch): the last 8192
    // characters of output, answered with Enter once, watched for 60 s.
    let watch_trust = || (std::time::Instant::now(), String::new());
    let decoder = Mutex::new(Decoder::default());
    let trust: Mutex<Option<(std::time::Instant, String)>> =
        Mutex::new(after_start.confirm_trust.then(watch_trust));
    let trust_id = id.to_string();
    let password = after_start
        .password
        .clone()
        .filter(|p| remote && !p.is_empty());
    let password =
        Mutex::new(password.map(|p| (std::time::Instant::now(), PasswordWatch::default(), p)));
    let pty = Pty::spawn(
        launch,
        move |bytes, end| {
            let said = decoder
                .lock()
                .map(|mut d| d.push(bytes))
                .unwrap_or_default();
            watch_password(&password, &trust_id, &said);
            if let Ok(mut watch) = trust.lock()
                && let Some((since, buffer)) = watch.as_mut()
            {
                if since.elapsed() > std::time::Duration::from_secs(60) {
                    *watch = None;
                } else {
                    buffer.push_str(&said);
                    let extra = buffer.chars().count().saturating_sub(8192);
                    if extra > 0 {
                        *buffer = buffer.chars().skip(extra).collect();
                    }
                    if launch_line::shows_trust_prompt(buffer) {
                        *watch = None;
                        if let Some(t) = term(&trust_id) {
                            let _ = t.pty.write(b"\r");
                        }
                    }
                }
            }
            // Read until the line is typed and, when something waits for Claude Code, until its banner.
            hand(&tx, bytes);
            crate::readers::output(&out_id, &said);
            if let Some(t) = term(&out_id) {
                t.last_output
                    .store(now_ms() as u64, std::sync::atomic::Ordering::Relaxed);
                if let Ok(mut taps) = t.taps.lock() {
                    taps.retain(|s| hand(s, bytes));
                }
                let frame = output_frame(&out_id, bytes);
                t.answer_probe(&out_id);
                if let Ok(subs) = t.subs.lock() {
                    for s in subs.iter().filter(|s| end > s.from) {
                        let _ = s.tx.send(frame.clone());
                    }
                }
            }
        },
        move || {
            let gone = TERMS.lock().ok().and_then(|mut t| t.remove(&exit_id));
            let Some(t) = gone else {
                return; // closed on purpose: `close` did the rest, and the card is not told
            };
            let frame = format!(
                "{{\"type\":\"terminal_closed\",\"terminalId\":\"{exit_id}\",\"reason\":\"exited\"}}"
            );
            if let Ok(subs) = t.subs.lock() {
                for s in subs.iter() {
                    let _ = s.tx.send(frame.clone());
                }
            }
            let_go(&exit_id);
        },
    )?;
    let t = Arc::new(Term {
        pty,
        subs: Mutex::new(Vec::new()),
        probe: Mutex::new(None),
        tmux: after_start.tmux,
        remote_control: after_start.remote_control.clone(),
        api_key: after_start.api_key.clone(),
        ops: after_start.ops,
        listed: Listed {
            seq: OPENED.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
            created_at: now_ms(),
            ..after_start.listed.clone()
        },
        taps: Mutex::new(Vec::new()),
        readers: Mutex::default(),
        last_output: std::sync::atomic::AtomicU64::new(0),
    });
    if let Ok(mut terms) = TERMS.lock() {
        terms.insert(id.to_string(), Arc::clone(&t));
    }
    // A shell that ended before it was listed found nothing to take off the list.
    if t.pty.has_exited() && TERMS.lock().is_ok_and(|mut l| l.remove(id).is_some()) {
        let_go(id);
    }
    let typed_id = id.to_string();
    // A Codex line's `codex --help` runs while the shell starts.
    let line_id = id.to_string();
    let line = tokio::spawn(async move { typed.text(&line_id, remote).await });
    // `maybeInjectUltracode` starts its 30 s at the request, before any wait for a restore slot.
    let mut give_up_at = after_start
        .give_up
        .map(|limit| tokio::time::Instant::now() + limit);
    tokio::spawn(async move {
        let limit = match remote {
            true => ssh::READY_TIMEOUT_MS,
            false => ssh::LOCAL_READY_TIMEOUT_MS,
        };
        let Some(at_prompt) = shell_ready(&mut rx, limit).await else {
            return;
        };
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
        let Ok(Some(line)) = line.await else { return };
        // Another computer's kernel cuts a long line too, as long as no shell reads it.
        if remote && !at_prompt && line.len() > MAX_CANON {
            eprintln!("terminal {typed_id}: no prompt, so its long line was not typed");
            return;
        }
        if !takes_whole(&typed_id, &line).await {
            return;
        }
        // Not into a terminal that was closed meanwhile.
        let Some(t) = term(&typed_id) else { return };
        let _ = t.pty.write(line.as_bytes());
        drop(t);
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
                let _ = t.pty.write(command_entered(cmd).as_bytes());
            }
        }
    });
    Ok(())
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
    keeps: Keeps,
    place: Option<Place>,
) -> Option<Opened> {
    open_with(dir, line, commands, give_up, keeps, false, place)
}

/// What a relaunch takes over from its card or its old terminal.
#[derive(Default)]
pub struct Keeps {
    pub lite: bool,
    pub remote_control: Option<String>,
    pub api_key: Option<String>,
    /// The person answers the folder-trust question (a phone's new folder).
    pub ask_trust: bool,
}

fn open_with(
    dir: &str,
    line: &str,
    commands: Vec<String>,
    give_up: std::time::Duration,
    keeps: Keeps,
    ops: bool,
    place: Option<Place>,
) -> Option<Opened> {
    let home = home();
    let work_dir = match dir.strip_prefix('~') {
        Some(rest) => format!("{home}{rest}"),
        None => dir.to_string(),
    };
    let id = format!("term-{}-{}", now_ms() as u64, random_tail());
    enter_runtime();
    // Every terminal takes an auto name, though a relaunch never types it.
    let _ = crate::launch::auto_session_name(&work_dir, &home);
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
        api_key: keeps.api_key,
        lite: keeps.lite,
        ops,
        confirm_trust: !keeps.ask_trust,
        listed: Listed {
            host: place
                .as_ref()
                .map_or_else(|| "localhost".into(), |p| p.login.host.clone()),
            work_dir: work_dir.clone(),
            ..Listed::default()
        },
        login: place
            .as_ref()
            .map(|p| p.login.clone())
            .filter(|l| !ssh::is_this_computer(&l.host)),
        password: None,
    };
    let line = match &place {
        Some(p) if !ops => Typed::After(ssh::prefix(&id, dir, p.quoting), line.to_string()),
        _ => Typed::Line(line.to_string()),
    };
    let (gate, opens) = tokio::sync::oneshot::channel();
    match spawn(&id, cwd, line, after, Some(opens)) {
        Ok(_) => Some(Opened { id, gate }),
        Err(e) => {
            eprintln!("[front door] terminal {id} failed: {e}");
            None
        }
    }
}

/// A session's extra shell (`isOps`): nothing is typed into it and it takes no session slot.
pub fn open_ops(dir: &str, login: Option<Login>, ask_trust: bool) -> Option<String> {
    let quoting = Quoting::Raw;
    let place = login.map(|login| Place { login, quoting });
    let opened = open_with(
        dir,
        "",
        Vec::new(),
        std::time::Duration::ZERO,
        Keeps {
            ask_trust,
            ..Keeps::default()
        },
        true,
        place,
    )?;
    Some(opened.id)
}

/// Held from a check of what is open to the card of what it lets open.
static OPENING: Mutex<()> = Mutex::new(());
pub fn opening() -> std::sync::MutexGuard<'static, ()> {
    OPENING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// `checkTerminalCapacity` over this server's terminals.
pub fn capacity(sessions: usize, ops: usize) -> Result<(), String> {
    let open: Vec<bool> = TERMS
        .lock()
        .map(|t| t.values().map(|t| t.ops).collect())
        .unwrap_or_default();
    liteplus_server::terminal_capacity::check(&open, sessions, ops)
}

/// In tmux: closing it would leave its agent running.
pub fn in_tmux(id: &str) -> bool {
    term(id).is_some_and(|t| t.tmux)
}

/// What a restart takes over from a terminal (`getTerminalRelaunchSettings`): its Remote Control name, its API key.
pub fn launch_settings(id: &str) -> (Option<String>, Option<String>) {
    term(id).map_or((None, None), |t| {
        (t.remote_control.clone(), t.api_key.clone())
    })
}

/// How many pieces of output a watcher may fall behind by; what comes after that it does not see.
const UNREAD: usize = 256;

/// False once nobody watches any more.
fn hand(tx: &tokio::sync::mpsc::Sender<Vec<u8>>, bytes: &[u8]) -> bool {
    use tokio::sync::mpsc::error::TrySendError;
    !matches!(tx.try_send(bytes.to_vec()), Err(TrySendError::Closed(_)))
}

/// `tapTerminalOutput`.
pub fn tap(id: &str) -> Option<tokio::sync::mpsc::Receiver<Vec<u8>>> {
    let (tx, rx) = tokio::sync::mpsc::channel(UNREAD);
    term(id)?.taps.lock().ok()?.push(tx);
    Some(rx)
}

/// `getForegroundProcess` (node-pty's `process`): the program its terminal is showing. Blocks.
pub fn foreground(id: &str) -> Option<String> {
    term(id)?.pty.foreground()
}

/// `GET /api/terminals`.
pub async fn list(State(node): State<Original>, req: Request) -> Response {
    if !*SWITCHED || !crate::local::is_served(&req) {
        return original::proxy(State(node), req).await;
    }
    // A remote client lists only the terminals of sessions shared with it (AASC-25).
    let remote = crate::local::is_gated_remote(&req);
    let mut open: Vec<(String, Listed, bool)> = TERMS
        .lock()
        .map(|t| {
            let each = t.iter();
            each.map(|(id, t)| (id.clone(), t.listed.clone(), t.ops))
                .collect()
        })
        .unwrap_or_default();
    open.sort_by_key(|(_, l, _)| l.seq);
    if remote {
        open.retain(|(id, _, _)| {
            crate::visibility::session_of_terminal(id)
                .is_some_and(|s| crate::visibility::can_see(&s))
        });
    }
    let linked = STORE
        .lock()
        .map(|s| s.matching.linked.clone())
        .unwrap_or_default();
    let rows = open.into_iter().map(|(id, l, ops)| {
        let mut row = Object::default();
        let session = linked.get(&units(&id)).cloned();
        for (key, value) in [
            ("sessionId", session.map_or(Json::Null, Json::Str)),
            ("host", Json::Str(units(&l.host))),
            ("workingDir", Json::Str(units(&l.work_dir))),
            ("command", Json::Str(units(&l.command))),
            ("createdAt", Json::Num(l.created_at)),
            ("isOps", Json::Bool(ops)),
        ] {
            if key == "sessionId" {
                row.set(units("terminalId"), Json::Str(units(&id)));
            }
            row.set(units(key), value);
        }
        Json::Obj(row)
    });
    let mut out = Object::default();
    out.set(units("terminals"), Json::Arr(rows.collect()));
    json(String::from_utf16_lossy(&liteplus_jsjson::stringify(
        &Json::Obj(out),
    )))
}

/// `injectClaudeCommandsWhenReady` on a terminal already running: the output from now on.
pub fn inject_when_ready(id: &str, command: &str, give_up: std::time::Duration) {
    let Some(mut rx) = tap(id) else { return };
    let (id, command) = (id.to_string(), command.to_string());
    tokio::spawn(async move {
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
        if tokio::time::timeout(give_up, banner).await != Ok(true) {
            return;
        }
        drop(rx);
        tokio::time::sleep(std::time::Duration::from_millis(2500)).await;
        if let Some(t) = term(&id) {
            let _ = t.pty.write(command_entered(&command).as_bytes());
        }
    });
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

impl Term {
    /// `flushOutputProbe`: how long the keystroke took, just before what it printed.
    fn answer_probe(&self, id: &str) {
        let waiting = self.probe.lock().ok().and_then(|mut p| p.take());
        let Some((tx, number, typed)) = waiting else {
            return;
        };
        let took = typed.elapsed().as_secs_f64() * 1000.0;
        if took <= PROBE_MS {
            let _ = tx.send(format!(
                "{{\"type\":\"terminal_probe\",\"terminalId\":\"{id}\",\"id\":{number},\"serverMs\":{took}}}"
            ));
        }
    }
}

/// `noteInputProbe`.
pub fn probe(id: &str, tx: &UnboundedSender<String>, number: f64) {
    if let Some(t) = term(id)
        && let Ok(mut p) = t.probe.lock()
    {
        *p = Some((tx.clone(), number, std::time::Instant::now()));
    }
}

/// `setWsClient`: the terminal is ready, then what it printed so far. False when there is no such terminal.
pub fn subscribe(id: &str, tx: &UnboundedSender<String>) -> bool {
    let Some(t) = term(id) else { return false };
    let Ok(mut subs) = t.subs.lock() else {
        return false;
    };
    // Its end is, or was, told to those already here.
    if t.pty.has_exited() && !subs.iter().any(|s| s.tx.same_channel(tx)) {
        return false;
    }
    let (replay, from) = t.pty.snapshot_at();
    let _ = tx.send(format!(
        "{{\"type\":\"terminal_ready\",\"terminalId\":\"{id}\"}}"
    ));
    if !replay.is_empty() {
        let _ = tx.send(output_frame(id, &replay));
    }
    match subs.iter_mut().find(|s| s.tx.same_channel(tx)) {
        Some(s) => s.from = from,
        None => subs.push(Sub {
            tx: tx.clone(),
            from,
        }),
    }
    true
}

/// `removeWsClient`.
pub fn unsubscribe(id: &str, tx: &UnboundedSender<String>) {
    if let Some(t) = term(id)
        && let Ok(mut subs) = t.subs.lock()
    {
        subs.retain(|s| !s.tx.same_channel(tx));
    }
}

/// A restored card still waiting for its launch slot starts now that someone is looking at it.
pub fn promote(id: &str) {
    if let Some(started) = restore_queue(|q| q.promote(id)) {
        start_launches(vec![started]);
    }
}

/// `resizeTerminal`.
pub fn resize(id: &str, cols: u16, rows: u16) -> Result<(), String> {
    let t = term(id).ok_or("terminal not found")?;
    t.pty.resize(cols, rows)
}

/// `clearTerminalOutput`: what was printed so far is gone, and `told` says so before anything newer is sent.
pub fn clear(id: &str, told: impl FnOnce()) -> bool {
    let Some(t) = term(id) else { return false };
    let Ok(mut subs) = t.subs.lock() else {
        return false;
    };
    let from = t.pty.clear();
    for s in subs.iter_mut() {
        s.from = from;
    }
    told();
    true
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
