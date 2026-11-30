//! `claude -p` with the prompt on stdin (`server/claudePrint.ts`): found the way a terminal finds it, no tools
//! and no MCP servers, 1 MiB of output, a time limit. Blocking: callers run it off the async threads.
use std::io::{Read, Write};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{channel, RecvTimeoutError};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::launch_line::js_trim;

/// `SUMMARIZE_CLAUDE_ARGS`.
pub const SUMMARIZE_ARGS: [&str; 6] = [
    "-p",
    "--model",
    "haiku",
    "--tools",
    "",
    "--strict-mcp-config",
];
pub const SUMMARIZE_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_OUTPUT: usize = 1024 * 1024;
const LOOKUP_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, PartialEq)]
pub enum Failed {
    NotInstalled,
    TooLong,
    Other,
}

/// A run: the program and its arguments, what it reads, and how long it may take.
pub struct Run<'a> {
    pub program: &'a str,
    pub args: &'a [&'a str],
    pub input: String,
    pub limit: Duration,
}

/// Everything `from` says, until more than the cap.
fn drain(mut from: impl Read + Send + 'static) -> std::sync::mpsc::Receiver<Option<Vec<u8>>> {
    let (tx, rx) = channel();
    std::thread::spawn(move || {
        let mut all = Vec::new();
        let mut chunk = [0u8; 16384];
        loop {
            match from.read(&mut chunk) {
                Ok(0) => break,
                Ok(n) => all.extend_from_slice(&chunk[..n]),
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
            if all.len() > MAX_OUTPUT {
                let _ = tx.send(None);
                return;
            }
        }
        let _ = tx.send(Some(all));
    });
    rx
}

/// SIGTERM, then SIGKILL if it stays (Node sends only the first), and reaped.
fn stop(mut child: Child) {
    let pid = nix::unistd::Pid::from_raw(child.id().cast_signed());
    let _ = nix::sys::signal::kill(pid, nix::sys::signal::Signal::SIGTERM);
    std::thread::spawn(move || {
        let until = Instant::now() + Duration::from_secs(5);
        while Instant::now() < until {
            if !matches!(child.try_wait(), Ok(None)) {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let _ = child.kill();
        let _ = child.wait();
    });
}

/// `execFile`: the output, when it ended well inside its limits.
fn exec(run: Run) -> Result<String, Failed> {
    let until = Instant::now() + run.limit;
    let spawned = Command::new(run.program)
        .args(run.args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();
    let mut child = match spawned {
        Ok(c) => c,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(Failed::NotInstalled),
        Err(_) => return Err(Failed::Other),
    };
    if let Some(mut stdin) = child.stdin.take() {
        // A child that left without reading: its exit says what happened.
        std::thread::spawn(move || {
            let _ = stdin.write_all(run.input.as_bytes());
        });
    }
    let (Some(out), Some(err)) = (child.stdout.take(), child.stderr.take()) else {
        stop(child);
        return Err(Failed::Other);
    };
    let pipes = [drain(out), drain(err)];
    let mut texts = Vec::new();
    for pipe in &pipes {
        match pipe.recv_timeout(until.saturating_duration_since(Instant::now())) {
            Ok(Some(text)) => texts.push(text),
            Err(RecvTimeoutError::Timeout) => {
                stop(child);
                return Err(Failed::TooLong);
            }
            Ok(None) | Err(RecvTimeoutError::Disconnected) => {
                stop(child);
                return Err(Failed::Other);
            }
        }
    }
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(None) if Instant::now() < until => std::thread::sleep(Duration::from_millis(10)),
            Ok(None) => {
                stop(child);
                return Err(Failed::TooLong);
            }
            _ => return Err(Failed::Other),
        }
    }
    Ok(String::from_utf8_lossy(&texts[0]).into_owned())
}

/// `lastAbsolutePath`: a profile can print before it, an alias prints no path.
pub fn last_absolute_path(output: &str) -> Option<String> {
    let mut lines = output.split('\n').map(js_trim);
    lines.rfind(|l| l.starts_with('/')).map(String::from)
}

/// `resolveCli('claude')`: a found path is kept, a miss is asked again next time.
fn resolve_claude() -> String {
    static FOUND: Mutex<Option<String>> = Mutex::new(None);
    if let Some(known) = FOUND.lock().ok().and_then(|f| f.clone()) {
        return known;
    }
    let shell = std::env::var("SHELL").ok().filter(|s| !s.is_empty());
    let found = exec(Run {
        program: shell.as_deref().unwrap_or("/bin/sh"),
        args: &["-lc", "command -v -- \"$1\"", "aasc-lookup", "claude"],
        input: String::new(),
        limit: LOOKUP_TIMEOUT,
    });
    let Some(path) = found.ok().and_then(|o| last_absolute_path(&o)) else {
        return "claude".into();
    };
    if let Ok(mut f) = FOUND.lock() {
        *f = Some(path.clone());
    }
    path
}

/// `runPrint('claude', SUMMARIZE_CLAUDE_ARGS, prompt, 60000)`.
pub fn summarize(prompt: String) -> Result<String, Failed> {
    let program = resolve_claude();
    let run = Run {
        program: &program,
        args: &SUMMARIZE_ARGS,
        input: prompt,
        limit: SUMMARIZE_TIMEOUT,
    };
    exec(run).map(|out| js_trim(&out).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sh(script: &str, input: &str, ms: u64) -> Result<String, Failed> {
        exec(Run {
            program: "/bin/sh",
            args: &["-c", script],
            input: input.into(),
            limit: Duration::from_millis(ms),
        })
    }

    #[test]
    fn gives_the_input_and_takes_the_output() {
        let long = "标".repeat(60_000);
        assert_eq!(sh("cat", &long, 5000), Ok(long));
    }

    #[test]
    fn a_child_that_leaves_without_reading_is_only_its_exit() {
        let long = "x".repeat(400_000);
        assert_eq!(sh("exit 3", &long, 5000), Err(Failed::Other));
        assert_eq!(sh("echo ok", &long, 5000), Ok("ok\n".into()));
    }

    #[test]
    fn limits() {
        let began = Instant::now();
        assert_eq!(sh("exec sleep 20", "", 200), Err(Failed::TooLong));
        assert_eq!(
            sh("exec >&- 2>&-; exec sleep 20", "", 200),
            Err(Failed::TooLong)
        );
        assert_eq!(
            sh("head -c 1048577 /dev/zero", "", 5000),
            Err(Failed::Other)
        );
        assert_eq!(
            sh("head -c 1048577 /dev/zero >&2", "", 5000),
            Err(Failed::Other)
        );
        assert_eq!(
            sh("head -c 1048576 /dev/zero", "", 5000).map(|o| o.len()),
            Ok(1_048_576)
        );
        assert!(began.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn missing_program_and_paths() {
        let run = Run {
            program: "/nonexistent/claude",
            args: &[],
            input: String::new(),
            limit: LOOKUP_TIMEOUT,
        };
        assert_eq!(exec(run), Err(Failed::NotInstalled));
        assert_eq!(
            last_absolute_path("hi\n/a/x\n /b/claude \nalias"),
            Some("/b/claude".into())
        );
        assert_eq!(last_absolute_path("claude: aliased"), None);
    }
}
