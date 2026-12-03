//! Typing a prompt into an agent's terminal and hearing it taken (`server/promptSubmit.ts`, `hookSignals.ts`): each
//! terminal's hooks are told to whoever waits on them, at most two prompts stand in one terminal's line, a prompt is
//! typed, its Enter pressed after a pause, and pressed again while the agent sits idle, until a hook says it was
//! taken, the agent got busy, or it is given up on. A slash command is watched for the CLI's "Unknown command".
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

use liteplus_jsjson::{Json, Units, units};
use liteplus_server::prompt_rules::{self as rules, Mode, Retry};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};
use tokio::sync::watch;
use tokio::time::{Instant, sleep, sleep_until};

use crate::native::{STORE, now_ms};
use crate::terminals;

const ESC: &str = "\x1b";
const ENTER: &str = "\r";

/// `HookSignal`: one hook of a terminal, with its card as the hook left it.
#[derive(Clone, Debug)]
pub struct Signal {
    pub event: String,
    pub status: String,
}

type Listeners = HashMap<String, Vec<(u64, UnboundedSender<Signal>)>>;
static LISTENERS: LazyLock<Mutex<Listeners>> = LazyLock::new(Default::default);
static NEXT: AtomicU64 = AtomicU64::new(1);

/// `onTerminalHook`: its hooks, until it is dropped.
pub struct Listener {
    terminal: String,
    id: u64,
    pub rx: UnboundedReceiver<Signal>,
}

impl Drop for Listener {
    fn drop(&mut self) {
        if let Ok(mut all) = LISTENERS.lock()
            && let Some(set) = all.get_mut(&self.terminal)
        {
            set.retain(|(id, _)| *id != self.id);
            if set.is_empty() {
                all.remove(&self.terminal);
            }
        }
    }
}

pub fn listen(terminal: &str) -> Listener {
    let (tx, rx) = unbounded_channel();
    let id = NEXT.fetch_add(1, Ordering::SeqCst);
    if let Ok(mut all) = LISTENERS.lock() {
        all.entry(terminal.to_string()).or_default().push((id, tx));
    }
    Listener {
        terminal: terminal.to_string(),
        id,
        rx,
    }
}

/// `emitTerminalHook(event, session)`: the card's terminal hears it, with the card's status now.
pub fn emit(event: &str, session: &[u16]) {
    let Some(card) = session_view(session) else {
        return;
    };
    let Some(terminal) = card.terminal else {
        return;
    };
    let signal = Signal {
        event: event.to_string(),
        status: card.status,
    };
    if let Ok(all) = LISTENERS.lock()
        && let Some(set) = all.get(&terminal)
    {
        for (_, tx) in set {
            let _ = tx.send(signal.clone());
        }
    }
}

/// `PromptSessionView`.
#[derive(Clone, Debug)]
pub struct View {
    pub id: String,
    pub terminal: Option<String>,
    pub status: String,
    pub user_cancelled_at: f64,
}

pub fn session_view(id: &[u16]) -> Option<View> {
    let store = STORE.lock().ok()?;
    let o = store.get(id)?;
    let text = |k: &str| match o.get(&units(k)) {
        Some(Json::Str(t)) if !t.is_empty() => Some(String::from_utf16_lossy(t)),
        _ => None,
    };
    Some(View {
        id: String::from_utf16_lossy(id),
        terminal: text("terminalId"),
        status: text("status").unwrap_or_default(),
        user_cancelled_at: match o.get(&units("userCancelledAt")) {
            Some(Json::Num(n)) => *n,
            _ => 0.0,
        },
    })
}

/// `PromptOutcome`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Submitted,
    Unconfirmed,
    UnknownCommand,
    Stopped,
    GaveUp,
    Failed,
}

impl Outcome {
    pub fn name(self) -> &'static str {
        match self {
            Outcome::Submitted => "submitted",
            Outcome::Unconfirmed => "unconfirmed",
            Outcome::UnknownCommand => "unknown-command",
            Outcome::Stopped => "stopped",
            Outcome::GaveUp => "gave-up",
            Outcome::Failed => "failed",
        }
    }
}

/// `PromptResult`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Sent {
    pub outcome: Outcome,
    pub typed: bool,
}

/// May the asker still drive this session (a remote device's: its sign-in alive, the session still shared)?
pub type MayDrive = Arc<dyn Fn(&str) -> bool + Send + Sync>;

/// `PromptRequest`.
#[derive(Clone)]
pub struct Ask {
    pub session: String,
    pub terminal: String,
    pub text: Units,
    pub images: Vec<String>,
    pub mode: Mode,
    pub may_drive: Option<MayDrive>,
}

const RETRYABLE: [&str; 2] = ["waiting", "idle"];
const BUSY: [&str; 2] = ["prompting", "working"];
const INTERRUPTIBLE: [&str; 4] = ["prompting", "working", "approval", "input"];
const TURN_OVER_STATUSES: [&str; 3] = ["waiting", "idle", "ended"];
const TURN_OVER_EVENTS: [&str; 3] = ["Stop", "agent-turn-complete", "SessionEnd"];

fn typable(status: &str) -> bool {
    RETRYABLE.contains(&status) || BUSY.contains(&status)
}

/// `isAgentProcessName(getForegroundProcess(id))`, off the request workers.
pub async fn agent_in_front(terminal: &str) -> bool {
    let id = terminal.to_string();
    let name = tokio::task::spawn_blocking(move || terminals::foreground(&id));
    let home = crate::restart::home();
    let name = name.await.ok().flatten();
    name.is_some_and(|n| liteplus_server::codex_ready::is_agent_process(&n, &home))
}

/// `write`: false when the terminal is gone.
fn write(terminal: &str, data: &str) -> bool {
    if !terminals::exists(terminal) {
        return false;
    }
    terminals::write_input(terminal, data);
    true
}

/// `current(req)`: the card, while it is still on this terminal.
fn current(ask: &Ask) -> Option<View> {
    session_view(&units(&ask.session)).filter(|v| v.terminal.as_deref() == Some(&ask.terminal))
}

async fn still_ours(ask: &Ask, view: &View) -> bool {
    agent_in_front(&ask.terminal).await && ask.may_drive.as_ref().is_none_or(|f| f(&view.id))
}

async fn may_type(ask: &Ask) -> bool {
    match current(ask) {
        Some(v) => typable(&v.status) && still_ours(ask, &v).await,
        None => false,
    }
}

/// `interrupt`: Esc, then the turn's end or ten seconds. False when it was not the time for one.
pub async fn interrupt(ask: &Ask) -> bool {
    let Some(view) = current(ask).filter(|v| INTERRUPTIBLE.contains(&v.status.as_str())) else {
        return false;
    };
    if !still_ours(ask, &view).await {
        return false;
    }
    let mut heard = listen(&ask.terminal);
    if !write(&ask.terminal, ESC) {
        return false;
    }
    let until = Instant::now() + Duration::from_millis(rules::INTERRUPT_WAIT_MS);
    loop {
        tokio::select! {
            signal = heard.rx.recv() => match signal {
                Some(s) if TURN_OVER_EVENTS.contains(&s.event.as_str())
                    || TURN_OVER_STATUSES.contains(&s.status.as_str()) => return true,
                Some(_) => {}
                None => return true,
            },
            _ = sleep_until(until) => return true,
        }
    }
}

/// `confirm`: after the Enter, until the prompt is taken, refused or given up on.
async fn confirm(ask: &Ask, enter_at: f64, mut heard: Listener) -> Outcome {
    let grace = match ask.mode {
        Mode::Interrupt => rules::INTERRUPT_CANCEL_GRACE_MS,
        Mode::Now => 0.0,
    };
    let mut parked = current(ask).is_some_and(|v| BUSY.contains(&v.status.as_str()));
    let parked_at = now_ms();
    let mut clock_from = enter_at;
    let mut cancel_floor = enter_at + grace;
    let mut attempts = 0usize;
    let after = |attempts: usize| {
        rules::SUBMIT_RETRY_AFTER_MS
            .get(attempts)
            .copied()
            .unwrap_or(
                rules::SUBMIT_RETRY_AFTER_MS[rules::SUBMIT_RETRY_AFTER_MS.len() - 1]
                    + rules::SUBMIT_GIVE_UP_GRACE_MS,
            )
    };
    let at = |ms: f64| Instant::now() + Duration::from_millis(ms.max(0.0) as u64);
    let mut wake = match parked {
        true => at(rules::BUSY_PARK_CHECK_MS as f64),
        false => at(clock_from + after(attempts) - now_ms()),
    };
    loop {
        tokio::select! {
            signal = heard.rx.recv() => {
                let Some(s) = signal else { return Outcome::Stopped };
                if s.event == "UserPromptSubmit" {
                    return Outcome::Submitted;
                }
                if parked {
                    if s.status == "ended" {
                        return Outcome::Stopped;
                    }
                    if RETRYABLE.contains(&s.status.as_str()) {
                        parked = false;
                        clock_from = now_ms();
                        if grace > 0.0 {
                            cancel_floor = clock_from + grace;
                        }
                        wake = at(clock_from + after(attempts) - now_ms());
                    }
                    continue;
                }
                if !RETRYABLE.contains(&s.status.as_str()) {
                    return match BUSY.contains(&s.status.as_str()) {
                        true => Outcome::Submitted,
                        false => Outcome::Stopped,
                    };
                }
            }
            _ = sleep_until(wake) => {
                let view = current(ask);
                if parked {
                    let Some(v) = view.filter(|v| v.status != "ended") else { return Outcome::Stopped };
                    if !still_ours(ask, &v).await {
                        return Outcome::Stopped;
                    }
                    if RETRYABLE.contains(&v.status.as_str()) {
                        parked = false;
                        clock_from = now_ms();
                        if grace > 0.0 {
                            cancel_floor = clock_from + grace;
                        }
                        wake = at(clock_from + after(attempts) - now_ms());
                    } else if now_ms() - parked_at >= rules::BUSY_PARK_MAX_MS {
                        return Outcome::GaveUp;
                    } else {
                        wake = at(rules::BUSY_PARK_CHECK_MS as f64);
                    }
                    continue;
                }
                let Some(v) = view else { return Outcome::Stopped };
                if !still_ours(ask, &v).await {
                    return Outcome::Stopped;
                }
                let now = now_ms();
                let cancelled = v.user_cancelled_at > cancel_floor;
                match rules::submit_retry_decision(clock_from, attempts, now, &v.status, true, cancelled) {
                    Retry::Done => {
                        return match BUSY.contains(&v.status.as_str()) {
                            true => Outcome::Submitted,
                            false => Outcome::Stopped,
                        };
                    }
                    Retry::GiveUp => return Outcome::GaveUp,
                    Retry::Retry => {
                        attempts = rules::retries_elapsed(now - clock_from);
                        if !write(&ask.terminal, ENTER) {
                            return Outcome::Failed;
                        }
                    }
                    Retry::Wait => {}
                }
                wake = at(clock_from + after(attempts) - now_ms());
            }
        }
    }
}

/// What the unknown-command watch heard.
#[derive(PartialEq)]
enum Heard {
    Unknown,
    Hook,
    Quiet,
}

/// `watchUnknownCommand(...).wait()`: the output read since the tap began, then for 1.5 s more.
async fn watch_unknown(
    needle: &str,
    tap: &mut tokio::sync::mpsc::Receiver<Vec<u8>>,
    heard: &mut Listener,
) -> Heard {
    let mut raw = String::new();
    let until = Instant::now() + Duration::from_millis(rules::UNKNOWN_COMMAND_WAIT_MS);
    loop {
        tokio::select! {
            biased;
            chunk = tap.recv() => {
                let Some(chunk) = chunk else { continue };
                raw.push_str(&String::from_utf8_lossy(&chunk));
                let units_now: Vec<u16> = raw.encode_utf16().collect();
                if units_now.len() > rules::UNKNOWN_WATCH_MAX_CHARS {
                    let cut = units_now.len() - rules::UNKNOWN_WATCH_MAX_CHARS;
                    raw = String::from_utf16_lossy(&units_now[cut..]);
                }
                if rules::output_says(&raw, needle) {
                    return Heard::Unknown;
                }
            }
            signal = heard.rx.recv() => {
                if signal.is_some() {
                    return Heard::Hook;
                }
            }
            _ = sleep_until(until) => return Heard::Quiet,
        }
    }
}

struct Progress {
    typed: bool,
    settled_ms: f64,
    hook_seen: bool,
}

/// `run`: interrupt first if asked, type it, then its Enter.
async fn run(ask: &Ask, progress: &mut Progress) -> Outcome {
    if ask.mode == Mode::Interrupt {
        interrupt(ask).await;
    }
    if !may_type(ask).await {
        return Outcome::Stopped;
    }
    let text = String::from_utf16_lossy(&ask.text);
    let typed = match ask.images.is_empty() {
        true => text.clone(),
        false => {
            let mut all: Vec<String> = Vec::new();
            if !text.is_empty() {
                all.push(text.clone());
            }
            all.extend(ask.images.iter().cloned());
            all.join("\n")
        }
    };
    if !write(&ask.terminal, &typed) {
        return Outcome::Failed;
    }
    progress.typed = true;
    sleep(Duration::from_millis(rules::submit_delay_for(
        ask.images.len(),
    )))
    .await;
    if !may_type(ask).await {
        return Outcome::Stopped;
    }
    let slash = !rules::may_confirm_submit(&ask.text);
    let needle = slash
        .then(|| rules::unknown_command_needle(&text))
        .flatten();
    // The tap and the hooks are heard from before the Enter.
    let mut watch =
        needle.and_then(|n| Some((n, terminals::tap(&ask.terminal)?, listen(&ask.terminal))));
    let heard = (!slash).then(|| listen(&ask.terminal));
    if !write(&ask.terminal, ENTER) {
        return Outcome::Failed;
    }
    let enter_at = now_ms();
    if let Some(heard) = heard {
        return confirm(ask, enter_at, heard).await;
    }
    let Some((needle, tap, hooks)) = watch.as_mut() else {
        return Outcome::Unconfirmed;
    };
    let said = watch_unknown(needle, tap, hooks).await;
    progress.settled_ms = now_ms() - enter_at;
    progress.hook_seen = said == Heard::Hook;
    match said {
        Heard::Unknown => Outcome::UnknownCommand,
        _ => Outcome::Unconfirmed,
    }
}

/// One terminal's line of prompts: each one's result, once it is known.
type Slot = watch::Sender<Option<Sent>>;
type Lines = HashMap<String, Vec<(u64, Slot)>>;
static LINES: LazyLock<Mutex<Lines>> = LazyLock::new(Default::default);

/// `hasRoom`.
pub fn has_room(terminal: &str) -> bool {
    LINES
        .lock()
        .map(|l| l.get(terminal).map_or(0, Vec::len) < rules::MAX_PER_TERMINAL)
        .unwrap_or(false)
}

fn leave(terminal: &str, id: u64) {
    if let Ok(mut lines) = LINES.lock()
        && let Some(line) = lines.get_mut(terminal)
    {
        line.retain(|(i, _)| *i != id);
        if line.is_empty() {
            lines.remove(terminal);
        }
    }
}

/// `mayFollow`: the prompt before it was typed and taken, or never typed.
async fn may_follow(mut before: watch::Receiver<Option<Sent>>) -> bool {
    let wait = Duration::from_millis(rules::PREVIOUS_PROMPT_WAIT_MS);
    let got = tokio::time::timeout(wait, before.wait_for(Option::is_some)).await;
    let Ok(Ok(got)) = got else {
        return false;
    };
    let Some(sent) = *got else { return false };
    matches!(
        sent.outcome,
        Outcome::Submitted | Outcome::Unconfirmed | Outcome::UnknownCommand
    ) || !sent.typed
}

/// `submit`.
pub async fn submit(ask: Ask) -> Sent {
    let id = NEXT.fetch_add(1, Ordering::SeqCst);
    let (slot, _) = watch::channel(None);
    let previous = {
        let Ok(mut lines) = LINES.lock() else {
            return Sent {
                outcome: Outcome::Failed,
                typed: false,
            };
        };
        let line = lines.entry(ask.terminal.clone()).or_default();
        if line.len() >= rules::MAX_PER_TERMINAL {
            return Sent {
                outcome: Outcome::Stopped,
                typed: false,
            };
        }
        let previous = line.last().map(|(_, s)| s.subscribe());
        line.push((id, slot.clone()));
        previous
    };
    let mut progress = Progress {
        typed: false,
        settled_ms: 0.0,
        hook_seen: false,
    };
    let follows = match previous {
        Some(before) => may_follow(before).await,
        None => true,
    };
    let outcome = match follows {
        true => run(&ask, &mut progress).await,
        false => Outcome::Stopped,
    };
    let sent = Sent {
        outcome,
        typed: progress.typed,
    };
    // An unconfirmed slash command holds the line until its next hook, or three seconds after its Enter.
    if outcome == Outcome::Unconfirmed && !progress.hook_seen {
        let mut heard = listen(&ask.terminal);
        let wait = (rules::SLASH_SETTLE_MS - progress.settled_ms).max(0.0) as u64;
        let terminal = ask.terminal.clone();
        tokio::spawn(async move {
            let _ = tokio::time::timeout(Duration::from_millis(wait), heard.rx.recv()).await;
            let _ = slot.send(Some(sent));
            leave(&terminal, id);
        });
    } else {
        let _ = slot.send(Some(sent));
        leave(&ask.terminal, id);
    }
    sent
}
