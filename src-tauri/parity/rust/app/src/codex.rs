//! What a local Codex launch needs of this computer: which launch flags the installed Codex takes
//! (`createCodexLaunchFlagProbe`), and when a new card's Codex waits at its input (`codexAtItsInput`).
use std::path::PathBuf;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime};

use liteplus_server::codex_ready as ready;
use liteplus_server::launch_kinds::{self as kinds, CODEX_FLAGS, CODEX_OPT_OUTS};

use crate::native::now_ms;
use crate::{restart, terminals};

const HELP_TIMEOUT: Duration = Duration::from_secs(10);
const HELP_MAX: usize = 1024 * 1024;
const KNOWN_FOR_MS: f64 = 10.0 * 60_000.0;
const UNKNOWN_FOR_MS: f64 = 30_000.0;

/// Which flags the installed Codex takes, when its help could be read.
type Support = Option<[bool; 2]>;

/// Held while one caller asks, so a restore's launches share one `codex --help`.
static SUPPORT: LazyLock<tokio::sync::Mutex<Option<(f64, Support)>>> =
    LazyLock::new(Default::default);

/// `runCodexHelp`: through a login shell, as a terminal would find it.
async fn help() -> Option<String> {
    use tokio::io::AsyncReadExt;
    let shell = std::env::var("SHELL").ok().filter(|s| !s.is_empty());
    let mut child = tokio::process::Command::new(shell.unwrap_or_else(|| "/bin/sh".into()))
        .args(["-lc", "exec codex --help"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let out = child.stdout.take()?;
    let read = async {
        let mut said = Vec::new();
        out.take(HELP_MAX as u64 + 1)
            .read_to_end(&mut said)
            .await
            .ok()?;
        if said.len() > HELP_MAX {
            return None;
        }
        let ended = child.wait().await.ok()?;
        ended.success().then_some(said)
    };
    let said = tokio::time::timeout(HELP_TIMEOUT, read).await.ok()??;
    Some(String::from_utf8_lossy(&said).into_owned())
}

async fn support() -> Support {
    let mut kept = SUPPORT.lock().await;
    if let Some((at, answer)) = *kept {
        let fresh_for = if answer.is_some() {
            KNOWN_FOR_MS
        } else {
            UNKNOWN_FOR_MS
        };
        if now_ms() - at < fresh_for {
            return answer;
        }
    }
    let help = help().await;
    if help.is_none() {
        eprintln!("[front door] could not read codex --help: Codex lines are typed as built");
    }
    let answer = help.map(|h| CODEX_FLAGS.map(|f| kinds::help_advertises(&h, f)));
    *kept = Some((now_ms(), answer));
    answer
}

/// `withCodexLaunchFlags`, for a line typed on this computer.
pub async fn with_flags(line: String) -> String {
    if liteplus_server::session_store::agent_kind_of_command(&line) == Some("opencode") {
        return kinds::with_opencode_standalone(&line);
    }
    let on = CODEX_OPT_OUTS
        .map(|name| std::env::var(name).is_ok_and(|v| v == "1"))
        .map(|off| !off);
    if on == [false; 2] || !kinds::has_codex_launch(&line) {
        return line;
    }
    match support().await {
        Some(has) => {
            let add = [on[0] && has[0], on[1] && has[1]];
            let remove = [on[0] && !has[0], on[1] && !has[1]];
            kinds::apply_codex_flags(&line, add, remove)
        }
        None => line,
    }
}

// ---- codexTrust ----

/// The config's path and when it was written, and the folders it trusts.
type Trusted = (PathBuf, SystemTime, Vec<String>);
static TRUST: Mutex<Option<Trusted>> = Mutex::new(None);

fn config_path() -> PathBuf {
    let home = std::env::var_os("CODEX_HOME").filter(|h| !h.is_empty());
    let home = home.map_or_else(|| restart::home().join(".codex"), PathBuf::from);
    home.join("config.toml")
}

/// `codexTrust.trusts`: the folder's real path is listed, exactly as written.
fn trusts(folder: &str) -> bool {
    let path = config_path();
    let Ok(changed) = std::fs::metadata(&path).and_then(|m| m.modified()) else {
        return false;
    };
    let Ok(real) = std::fs::canonicalize(folder) else {
        return false;
    };
    let Ok(mut kept) = TRUST.lock() else {
        return false;
    };
    let current = matches!(&*kept, Some((p, at, _)) if *p == path && *at == changed);
    if !current {
        let Ok(text) = std::fs::read(&path) else {
            return false;
        };
        let folders = ready::trusted_folders(&String::from_utf8_lossy(&text));
        *kept = Some((path, changed, folders));
    }
    let folders = kept.as_ref().map(|(_, _, f)| f.as_slice());
    let real = real.to_str();
    folders.is_some_and(|all| all.iter().any(|f| Some(f.as_str()) == real))
}

fn is_codex(command: &str) -> bool {
    liteplus_server::session_store::is_codex_command(command)
}

/// `codexAtItsInput`. Blocks.
fn at_input_now(terminal: &str, command: &str, folder: &str) -> bool {
    is_codex(command)
        && !ready::moves_folder(command)
        && terminals::foreground(terminal)
            .is_some_and(|name| ready::is_agent_process(&name, &restart::home()))
        && trusts(folder)
}

/// `codexAtItsInput`; `folder` is the card's when it is on this computer.
pub async fn at_input(terminal: &str, command: &str, folder: Option<&str>) -> bool {
    let Some(folder) = folder.filter(|_| is_codex(command)) else {
        return false;
    };
    let (terminal, command, folder) = (
        terminal.to_string(),
        command.to_string(),
        folder.to_string(),
    );
    tokio::task::spawn_blocking(move || at_input_now(&terminal, &command, &folder))
        .await
        .unwrap_or(false)
}

fn still_connecting(terminal: &str) -> bool {
    let status = crate::closing::card(terminal).and_then(|c| crate::closing::text(&c, "status"));
    status.as_deref() == Some("connecting")
}

/// `watchCodexReady`: returns once the terminal's output has settled on Codex's input row in a folder it trusts.
/// The caller drops it when the card leaves `connecting` some other way.
pub async fn until_ready(
    mut output: tokio::sync::mpsc::Receiver<Vec<u8>>,
    terminal: &str,
    command: &str,
    folder: &str,
) {
    let mut seen = String::new();
    let mut decoder = liteplus_server::pty::Decoder::default();
    let mut last: Option<Instant> = None;
    let mut every = tokio::time::interval(Duration::from_millis(ready::POLL_MS));
    every.tick().await;
    let mut open = true;
    loop {
        tokio::select! {
            chunk = output.recv(), if open => match chunk {
                Some(bytes) => {
                    ready::keep(&mut seen, &decoder.push(&bytes));
                    last = Some(Instant::now());
                }
                None => open = false,
            },
            _ = every.tick() => {
                if !still_connecting(terminal) {
                    return;
                }
                let quiet = Duration::from_millis(ready::QUIET_MS);
                let still = last.is_some_and(|at| at.elapsed() >= quiet);
                if still
                    && ready::shows_input(&seen)
                    && at_input(terminal, command, Some(folder)).await
                {
                    return;
                }
            }
        }
    }
}
