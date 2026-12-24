//! Dashboard terminals (`server/sshManager.ts` `createTerminal` / `writeToTerminal` /
//! `resizeTerminal` / `closeTerminal`, local shells only): a PTY with the launcher's environment
//! scrubbed, its output kept in the replay ring and handed to a listener, and a close that reaps
//! the shell's child process groups before the shell (the agent runs in its own group, so killing
//! only the shell would orphan it). Signals only ever go to this PTY's own descendants.
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};

use crate::pty_ring::Ring;

/// `INHERITED_CLAUDE_SESSION_ENV_KEYS` + `INHERITED_SERVER_ENV_KEYS` (`server/config.ts`): an
/// inherited `CLAUDE_CODE_CHILD_SESSION` turns off transcript saving in every agent started here.
pub const STRIPPED_ENV: [&str; 9] = [
    "CLAUDECODE",
    "CLAUDE_CODE_CHILD_SESSION",
    "CLAUDE_CODE_SESSION_ID",
    "CLAUDE_CODE_ENTRYPOINT",
    "CLAUDE_CODE_EXECPATH",
    "AASC_HEADLESS",
    "AASC_NO_PORT_KILL",
    "AASC_TEST_QUEUE_DIR",
    "APP_USER_DATA",
];

/// `CLAUDE_TUI_ENV_DEFAULTS`: set only when absent (a user's own value wins).
pub const TUI_DEFAULTS: [(&str, &str); 3] = [
    ("CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN", "1"),
    ("DISABLE_AUTO_UPDATE", "true"),
    ("CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION", "true"),
];

/// The Automation mark (`HOOK_LEVEL_ENV`): only a launch's own, never the server's.
pub const HOOK_LEVEL_ENV: &str = "AASC_HOOK_LEVEL";

/// A central's bearer token (`MCP_TOKEN_ENV`): never inherited, only given by its own launch.
pub const MCP_TOKEN_ENV: &str = "AASC_MCP_TOKEN";

/// A local terminal's environment: the parent's without the stripped keys and the MCP token, with
/// `AGENT_MANAGER_TERMINAL_ID`, then the TUI defaults for keys not already set, then the launch's
/// own token when it has one.
pub fn launch_env(
    parent: impl IntoIterator<Item = (String, String)>,
    terminal_id: &str,
    mcp_token: Option<&str>,
    lite: bool,
) -> Vec<(String, String)> {
    let mut env: Vec<(String, String)> = parent
        .into_iter()
        .filter(|(k, _)| !STRIPPED_ENV.contains(&k.as_str()) && k != MCP_TOKEN_ENV)
        // The server's own names for its data: a server started in a terminal must not open them.
        .filter(|(k, _)| !k.starts_with("LITEPLUS_"))
        .filter(|(k, _)| k != "AGENT_MANAGER_TERMINAL_ID" && k != HOOK_LEVEL_ENV)
        .collect();
    env.push(("AGENT_MANAGER_TERMINAL_ID".into(), terminal_id.into()));
    if lite {
        env.push((HOOK_LEVEL_ENV.into(), "lite".into()));
    }
    for (k, v) in TUI_DEFAULTS {
        if !env.iter().any(|(key, _)| key == k) {
            env.push((k.into(), v.into()));
        }
    }
    // Without one, bash's line editor takes the bytes of a letter for its keys.
    let says = |k: &str| env.iter().any(|(key, v)| key == k && !v.is_empty());
    if !["LC_ALL", "LC_CTYPE", "LANG"].into_iter().any(says) {
        let locale = if cfg!(target_os = "macos") {
            "en_US.UTF-8"
        } else {
            "C.UTF-8"
        };
        env.push(("LC_CTYPE".into(), locale.into()));
    }
    if let Some(token) = mcp_token {
        env.push((MCP_TOKEN_ENV.into(), token.into()));
    }
    env
}

/// `RESTORED_OUTPUT_DIVIDER`.
const RESTORED_OUTPUT_DIVIDER: &str =
    "\x1b[0m\r\n\x1b[2m──── restored output above · this session continues below ────\x1b[0m\r\n";

/// `data.replace(TERMINAL_RESPONSE_RE, '')`: focus events and device-attribute replies are xterm's own.
pub fn clean_input(data: &str) -> String {
    static RE: std::sync::LazyLock<Option<regex::Regex>> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"\x1b\[I|\x1b\[O|\x1b\[\?[0-9;]*c|\x1b\[>[0-9;]*c").ok()
    });
    match RE.as_ref() {
        Some(re) => re.replace_all(data, "").into_owned(),
        None => data.into(),
    }
}

/// `Buffer.from(text, 'base64')`: either alphabet, anything else skipped, up to the first `=`.
pub fn node_base64(text: &str) -> Vec<u8> {
    let (mut out, mut acc, mut bits) = (Vec::new(), 0u32, 0u32);
    for b in text.bytes().take_while(|b| *b != b'=') {
        let v = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            _ => continue,
        };
        acc = (acc << 6 | u32::from(v)) & 0xff_ffff;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits & 0xff) as u8);
        }
    }
    out
}

/// What to start.
pub struct Launch {
    pub program: String,
    pub args: Vec<String>,
    pub cwd: std::path::PathBuf,
    pub env: Vec<(String, String)>,
    pub cols: u16,
    pub rows: u16,
    /// The replay ring's size in bytes.
    pub ring_bytes: usize,
}

/// One running terminal.
pub struct Pty {
    pid: Option<u32>,
    /// To the thread that writes: a program that reads nothing blocks that thread and nobody else.
    input: std::sync::mpsc::Sender<Vec<u8>>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    child: Arc<Mutex<Box<dyn Child + Send + Sync>>>,
    ring: Arc<Mutex<Ring>>,
    /// How many bytes it has printed; changed with the ring held.
    printed: Arc<AtomicU64>,
    geometry: Mutex<(u16, u16)>,
    exited: Arc<AtomicBool>,
}

const OPEN_TRIES: u32 = 3;
const OPEN_WAIT_MS: u64 = 25;
const REAP_MS: u64 = 100;

/// Text out of a stream of bytes: a character split between two reads is given with the second.
#[derive(Default)]
pub struct Decoder(Vec<u8>);

impl Decoder {
    pub fn push(&mut self, bytes: &[u8]) -> String {
        self.0.extend_from_slice(bytes);
        let whole = match std::str::from_utf8(&self.0) {
            // Only an end that more bytes could complete waits.
            Err(e) if e.error_len().is_none() => e.valid_up_to(),
            Ok(_) => self.0.len(),
            Err(_) => {
                let tail = self.0.utf8_chunks().last().map_or(0, |c| {
                    let cut = c.invalid();
                    let open = std::str::from_utf8(cut).is_err_and(|e| e.error_len().is_none());
                    if open {
                        cut.len()
                    } else {
                        0
                    }
                });
                self.0.len() - tail
            }
        };
        let rest = self.0.split_off(whole);
        let text = String::from_utf8_lossy(&std::mem::replace(&mut self.0, rest)).into_owned();
        text
    }
}

impl Pty {
    /// Starts it (`xterm-256color`, the environment exactly as given). Output goes to the ring,
    /// then to `on_output` with how many bytes were printed by its end, on a reader thread; `on_exit` runs once when the PTY closes.
    pub fn spawn(
        launch: Launch,
        on_output: impl Fn(&[u8], u64) + Send + 'static,
        on_exit: impl FnOnce() + Send + 'static,
    ) -> std::io::Result<Pty> {
        let io = |e: Box<dyn std::error::Error + Send + Sync>| std::io::Error::other(e.to_string());
        let size = PtySize {
            rows: launch.rows,
            cols: launch.cols,
            pixel_width: 0,
            pixel_height: 0,
        };
        // macOS refuses one now and then (ENXIO) while other programs open theirs.
        let mut tries = 0;
        let pair = loop {
            match native_pty_system().openpty(size) {
                Ok(pair) => break pair,
                Err(e) if tries == OPEN_TRIES => return Err(io(e.into())),
                Err(_) => tries += 1,
            }
            std::thread::sleep(Duration::from_millis(OPEN_WAIT_MS));
        };
        let mut cmd = CommandBuilder::new(&launch.program);
        cmd.args(&launch.args);
        cmd.cwd(&launch.cwd);
        cmd.env_clear();
        for (k, v) in &launch.env {
            cmd.env(k, v);
        }
        cmd.env("TERM", "xterm-256color");
        let child = pair.slave.spawn_command(cmd).map_err(|e| io(e.into()))?;
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().map_err(|e| io(e.into()))?;
        let mut writer = pair.master.take_writer().map_err(|e| io(e.into()))?;
        let (input, typed) = std::sync::mpsc::channel::<Vec<u8>>();
        std::thread::spawn(move || {
            // It ends with the PTY: the sender goes with it, and a closed terminal refuses the write.
            while let Ok(data) = typed.recv() {
                if writer
                    .write_all(&data)
                    .and_then(|()| writer.flush())
                    .is_err()
                {
                    break;
                }
            }
        });
        let ring = Arc::new(Mutex::new(Ring::new(launch.ring_bytes)));
        let exited = Arc::new(AtomicBool::new(false));
        let pid = child.process_id();
        let child = Arc::new(Mutex::new(child));
        let child2 = Arc::clone(&child);
        let (ring2, exited2) = (Arc::clone(&ring), Arc::clone(&exited));
        let printed = Arc::new(AtomicU64::new(0));
        let printed2 = Arc::clone(&printed);
        std::thread::spawn(move || {
            let mut buf = [0u8; 16 * 1024];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let mut end = 0;
                        if let Ok(mut r) = ring2.lock() {
                            r.write(&buf[..n]);
                            end = printed2.fetch_add(n as u64, Ordering::SeqCst) + n as u64;
                        }
                        on_output(&buf[..n], end);
                    }
                }
            }
            exited2.store(true, Ordering::SeqCst);
            on_exit();
            // A shell that ended by itself is collected here; `close` collects its own.
            while child2
                .lock()
                .is_ok_and(|mut c| matches!(c.try_wait(), Ok(None)))
            {
                std::thread::sleep(Duration::from_millis(REAP_MS));
            }
        });
        Ok(Pty {
            pid,
            input,
            master: Mutex::new(pair.master),
            child,
            ring,
            printed,
            geometry: Mutex::new((launch.cols, launch.rows)),
            exited,
        })
    }

    /// Does the kernel still edit what is typed, line by line (no line editor has started)? It drops what a line has
    /// beyond 1,024 bytes, its Enter too.
    pub fn edits_lines(&self) -> bool {
        let icanon = nix::sys::termios::LocalFlags::ICANON.bits();
        let master = self.master.lock().ok();
        let state = master.and_then(|m| m.get_termios());
        state.is_some_and(|t| t.local_flags.bits() & icanon != 0)
    }

    /// The shell's pid.
    pub fn pid(&self) -> Option<u32> {
        self.pid
    }

    /// node-pty's `process`: the name of the program in front. Blocks.
    pub fn foreground(&self) -> Option<String> {
        let leader = self.master.lock().ok()?.process_group_leader()?;
        if cfg!(target_os = "linux") {
            let line = std::fs::read(format!("/proc/{leader}/cmdline")).ok()?;
            let name = line.split(|b| *b == 0).next()?;
            return Some(String::from_utf8_lossy(name).into_owned());
        }
        // `p_comm`, which the kernel keeps to 16 bytes.
        let mut ps = std::process::Command::new("/bin/ps");
        let out = ps.args(["-o", "ucomm=", "-p", &leader.to_string()]);
        let out = out.stderr(std::process::Stdio::null()).output().ok()?;
        let name = String::from_utf8_lossy(&out.stdout).trim().to_string();
        (!name.is_empty()).then_some(name)
    }

    /// Queues it, in order (`pty.write`, which never waits for the program to read).
    pub fn write(&self, data: &[u8]) -> std::io::Result<()> {
        let gone = |_| std::io::Error::other("terminal closed");
        self.input.send(data.to_vec()).map_err(gone)
    }

    /// `resizeTerminal`: `Err` with the reason when the PTY refuses (its process may be gone).
    pub fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
        let size = PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        };
        let master = self.master.lock().map_err(|_| "pty poisoned".to_string())?;
        master.resize(size).map_err(|e| e.to_string())?;
        if let Ok(mut g) = self.geometry.lock() {
            *g = (cols, rows);
        }
        Ok(())
    }

    /// `getTerminalGeometry`: (cols, rows).
    pub fn geometry(&self) -> (u16, u16) {
        self.geometry.lock().map_or((0, 0), |g| *g)
    }

    /// What a joining client is replayed.
    pub fn snapshot(&self) -> Vec<u8> {
        self.ring
            .lock()
            .map_or_else(|_| Vec::new(), |r| r.snapshot())
    }

    /// The same, with how many bytes were printed by then.
    pub fn snapshot_at(&self) -> (Vec<u8>, u64) {
        let ring = self.ring.lock();
        let at = self.printed.load(Ordering::SeqCst);
        (ring.map_or_else(|_| Vec::new(), |r| r.snapshot()), at)
    }

    /// `clearTerminalOutput`: nothing printed so far is replayed; how many bytes that was.
    pub fn clear(&self) -> u64 {
        let ring = self.ring.lock();
        if let Ok(mut r) = ring {
            r.reset(&[]);
            return self.printed.load(Ordering::SeqCst);
        }
        0
    }

    pub fn has_exited(&self) -> bool {
        self.exited.load(Ordering::SeqCst)
    }

    /// `prefillTerminalOutput`: saved output goes before what is there, the newest kept.
    pub fn prefill(&self, saved: &[u8]) {
        if let Ok(mut r) = self.ring.lock() {
            let mut all = saved.to_vec();
            if !saved.is_empty() {
                all.extend_from_slice(RESTORED_OUTPUT_DIVIDER.as_bytes());
            }
            all.extend(r.snapshot());
            r.reset(&all);
        }
    }

    /// Is this process in the PTY's own session (the shell leads it)?
    pub fn owns(&self, pid: u32) -> bool {
        let (Ok(pid), Some(shell)) = (i32::try_from(pid), self.pid) else {
            return false;
        };
        let leader = nix::unistd::getsid(Some(nix::unistd::Pid::from_raw(pid)));
        pid > 1 && leader.is_ok_and(|l| u32::try_from(l.as_raw()) == Ok(shell))
    }

    /// `closeTerminal`: each child of the shell is group-terminated (SIGTERM, then SIGKILL after
    /// 2 s) and the shell is hung up at once, before it can run what follows the stopped command
    /// (`claude --resume x || claude`): it is held with SIGSTOP while the children are signalled.
    /// Returns once every child has gone, or false when one outlived SIGKILL (`closeTerminalAndWait`).
    pub fn close(&self) -> bool {
        use nix::sys::signal::{kill, Signal};
        // A reaped shell's pid may be another process by now.
        let running = self
            .child
            .lock()
            .is_ok_and(|mut c| matches!(c.try_wait(), Ok(None)));
        let shell = self.pid.filter(|_| running);
        let raw = shell.and_then(|p| i32::try_from(p).ok()).filter(|p| *p > 1);
        let raw = raw.map(nix::unistd::Pid::from_raw);
        if let Some(p) = raw {
            let _ = kill(p, Signal::SIGSTOP);
        }
        let children = shell.map(child_pids).unwrap_or_default();
        let targets: Vec<Target> = children.into_iter().filter_map(Target::of).collect();
        targets.iter().for_each(|t| t.signal(Signal::SIGTERM));
        if let Some(p) = raw {
            let _ = kill(p, Signal::SIGHUP);
            let _ = kill(p, Signal::SIGCONT);
        }
        if let Ok(mut child) = self.child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
        // Every child is waited for, even after one outlives SIGKILL.
        let results: Vec<bool> = targets.iter().map(Target::finish).collect();
        results.iter().all(|ok| *ok)
    }
}

/// `process.kill(pid, 0)`: a process that may not be signalled counts as gone, as there.
pub fn process_alive(pid: i64) -> bool {
    i32::try_from(pid)
        .is_ok_and(|p| p > 0 && nix::sys::signal::kill(nix::unistd::Pid::from_raw(p), None).is_ok())
}

/// `listChildPids`: `pgrep -P <pid>`.
pub fn child_pids(pid: u32) -> Vec<u32> {
    let Ok(out) = std::process::Command::new("pgrep")
        .args(["-P", &pid.to_string()])
        .output()
    else {
        return Vec::new();
    };
    String::from_utf8_lossy(&out.stdout)
        .split_whitespace()
        .filter_map(|s| s.parse().ok())
        .filter(|n| *n > 0)
        .collect()
}

fn alive(pid: i32) -> bool {
    // Signal 0 only checks that the process exists.
    nix::sys::signal::kill(nix::unistd::Pid::from_raw(pid), None).is_ok()
}

/// `terminateProcessTree`: SIGTERM to the pid's group (never a group of 1 or less, nor this
/// server's own group), else to the pid; SIGKILL after 2 s. True once it is gone.
pub fn terminate_tree(pid: u32) -> bool {
    let Some(target) = Target::of(pid) else {
        return true;
    };
    target.signal(nix::sys::signal::Signal::SIGTERM);
    target.finish()
}

/// A live process to end, with its group as it was when it was found.
struct Target {
    pid: nix::unistd::Pid,
    group: Option<nix::unistd::Pid>,
}

impl Target {
    fn of(pid: u32) -> Option<Target> {
        use nix::unistd::{getpgid, Pid};
        let raw = i32::try_from(pid).ok().filter(|p| *p > 1 && alive(*p))?;
        let pid = Pid::from_raw(raw);
        let own = getpgid(None).ok();
        let group = getpgid(Some(pid)).ok();
        Some(Target {
            pid,
            group: group.filter(|g| g.as_raw() > 1 && Some(*g) != own),
        })
    }

    fn signal(&self, sig: nix::sys::signal::Signal) {
        use nix::sys::signal::{kill, killpg};
        if !self.group.is_some_and(|g| killpg(g, sig).is_ok()) {
            let _ = kill(self.pid, sig);
        }
    }

    /// Gone within 2 s of its SIGTERM, or of a SIGKILL 1 s later.
    fn finish(&self) -> bool {
        let wait = |limit: Duration| {
            let start = Instant::now();
            while start.elapsed() < limit {
                if !alive(self.pid.as_raw()) {
                    return true;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            !alive(self.pid.as_raw())
        };
        if wait(Duration::from_secs(2)) {
            return true;
        }
        self.signal(nix::sys::signal::Signal::SIGKILL);
        wait(Duration::from_secs(1))
    }
}

/// This process's user id (`process.getuid()`).
pub fn own_uid() -> u32 {
    nix::unistd::getuid().as_raw()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_split_character_waits_for_its_end() {
        let mut d = Decoder::default();
        let prompt = "a \u{203a} b".as_bytes();
        assert_eq!(d.push(&prompt[..3]), "a ");
        assert_eq!(d.push(&prompt[3..]), "\u{203a} b");
        assert_eq!(d.push(b"x\xffy\xe2\x80"), "x\u{fffd}y");
        assert_eq!(d.push(b"\xba"), "\u{203a}");
        assert_eq!(d.push(b"\xe2("), "\u{fffd}(");
    }

    use std::sync::mpsc;

    fn sh(script: &str, out: mpsc::Sender<Vec<u8>>) -> Pty {
        let launch = Launch {
            program: "/bin/sh".into(),
            args: vec!["-c".into(), script.into()],
            cwd: std::env::temp_dir(),
            env: launch_env(
                [
                    ("PATH".to_string(), "/usr/bin:/bin".to_string()),
                    ("CLAUDE_CODE_CHILD_SESSION".into(), "1".into()),
                    ("AASC_MCP_TOKEN".into(), "inherited".into()),
                    ("AASC_HOOK_LEVEL".into(), "lite".into()),
                    ("DISABLE_AUTO_UPDATE".into(), "mine".into()),
                ],
                "term-test",
                None,
                false,
            ),
            cols: 100,
            rows: 30,
            ring_bytes: 4096,
        };
        Pty::spawn(
            launch,
            move |b, _| {
                let _ = out.send(b.to_vec());
            },
            || {},
        )
        .unwrap()
    }

    fn until(rx: &mpsc::Receiver<Vec<u8>>, seen: &mut String, needle: &str) -> bool {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !seen.contains(needle) && Instant::now() < deadline {
            if let Ok(b) = rx.recv_timeout(Duration::from_millis(100)) {
                seen.push_str(&String::from_utf8_lossy(&b));
            }
        }
        seen.contains(needle)
    }

    #[test]
    fn cleans_input_and_reads_base64_like_node() {
        assert_eq!(
            clean_input("a\x1b[Ib\x1b[?1;2c\x1b[>0;1cc\x1b[A"),
            "abc\x1b[A"
        );
        // Node: Buffer.from(x, 'base64').toString()
        for (b64, want) in [
            ("aGk=", "hi"),
            ("aGk", "hi"),
            ("a G\nk=", "hi"),
            ("aGk=aGk=", "hi"),
            ("a", ""),
        ] {
            assert_eq!(String::from_utf8_lossy(&node_base64(b64)), want, "{b64}");
        }
        assert_eq!(node_base64("-_8"), [0xfb, 0xff]);
    }

    #[test]
    fn closing_never_starts_the_fallback_command() {
        // `claude --resume x || claude`: the shell must not go on when its agent is stopped.
        for n in 0..5 {
            let (tx, rx) = mpsc::channel();
            let marker =
                std::env::temp_dir().join(format!("aasc-fallback-{}-{n}", std::process::id()));
            let line = format!(
                "set -m; echo up; sleep 30 || echo ran > '{}'",
                marker.display()
            );
            let pty = sh(&line, tx);
            let mut seen = String::new();
            assert!(until(&rx, &mut seen, "up"), "{seen}");
            std::thread::sleep(Duration::from_millis(200));
            assert!(pty.close());
            std::thread::sleep(Duration::from_millis(100));
            let ran = marker.exists();
            let _ = std::fs::remove_file(&marker);
            assert!(!ran, "the fallback ran");
        }
    }

    #[test]
    fn owns_only_its_own_session() {
        let (tx, rx) = mpsc::channel();
        let pty = sh("set -m; sleep 30 & echo child:$!; wait", tx);
        let mut seen = String::new();
        assert!(until(&rx, &mut seen, "\n"), "{seen}");
        let kid = child_pids(pty.pid().unwrap())[0];
        assert!(pty.owns(kid));
        assert!(!pty.owns(std::process::id()));
        assert!(!pty.owns(1) && !pty.owns(0));
        pty.close();
    }

    #[test]
    fn scrubs_the_environment() {
        let env = launch_env(
            [
                ("CLAUDECODE".to_string(), "1".to_string()),
                ("APP_USER_DATA".into(), "/x".into()),
                ("AASC_MCP_TOKEN".into(), "old".into()),
                ("AASC_HOOK_LEVEL".into(), "lite".into()),
                ("HOME".into(), "/h".into()),
                ("CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN".into(), "0".into()),
            ],
            "term-1",
            Some("new"),
            false,
        );
        let get = |k: &str| {
            env.iter()
                .find(|(key, _)| key == k)
                .map(|(_, v)| v.as_str())
        };
        assert_eq!(get("CLAUDECODE"), None);
        assert_eq!(get("APP_USER_DATA"), None);
        assert_eq!(get("HOME"), Some("/h"));
        assert_eq!(get("AGENT_MANAGER_TERMINAL_ID"), Some("term-1"));
        assert_eq!(get("CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN"), Some("0"));
        assert_eq!(get("DISABLE_AUTO_UPDATE"), Some("true"));
        assert_eq!(get("AASC_MCP_TOKEN"), Some("new"));
        assert_eq!(get("AASC_HOOK_LEVEL"), None);
        assert_eq!(env.iter().filter(|(k, _)| k == "AASC_MCP_TOKEN").count(), 1);
        let marked = launch_env([], "t", None, true);
        assert!(marked.contains(&("AASC_HOOK_LEVEL".to_string(), "lite".to_string())));
    }

    #[test]
    fn runs_writes_resizes_and_replays() {
        let (tx, rx) = mpsc::channel();
        let pty = sh(
            r#"echo "env:${CLAUDE_CODE_CHILD_SESSION:-none}:${AASC_MCP_TOKEN:-none}:$AGENT_MANAGER_TERMINAL_ID:$DISABLE_AUTO_UPDATE"; read line; echo "got:$line"; read again; stty size"#,
            tx,
        );
        let mut seen = String::new();
        assert!(
            until(&rx, &mut seen, "env:none:none:term-test:mine"),
            "{seen}"
        );
        pty.write(b"hello\r").unwrap();
        assert!(until(&rx, &mut seen, "got:hello"), "{seen}");
        pty.resize(132, 50).unwrap();
        assert_eq!(pty.geometry(), (132, 50));
        pty.write(b"\r").unwrap();
        assert!(until(&rx, &mut seen, "50 132"), "{seen}");
        assert!(String::from_utf8_lossy(&pty.snapshot()).contains("got:hello"));
        pty.close();
    }

    #[test]
    fn a_program_that_reads_nothing_never_holds_up_the_writer() {
        let (tx, _rx) = mpsc::channel();
        let pty = sh("sleep 20", tx);
        let started = Instant::now();
        // A finished line and more than a terminal's input queue holds.
        pty.write(format!("\r{}\r", "x".repeat(20_000)).as_bytes())
            .unwrap();
        pty.write(b"more").unwrap();
        assert!(started.elapsed() < Duration::from_secs(2));
        pty.close();
        assert!(started.elapsed() < Duration::from_secs(15));
    }

    #[test]
    fn close_reaps_the_agent_group() {
        let (tx, rx) = mpsc::channel();
        // The "agent": a child in its own process group, as an interactive shell starts it.
        let pty = sh("set -m; sleep 300 & echo child:$!; wait", tx);
        let mut seen = String::new();
        assert!(until(&rx, &mut seen, "\n"), "{seen}");
        let shell = pty.pid().unwrap();
        let kids = child_pids(shell);
        assert_eq!(kids.len(), 1, "{seen}");
        assert!(pty.close());
        assert!(!alive(kids[0] as i32));
        assert!(!alive(shell as i32));
        assert!(alive(std::process::id() as i32));
    }
}
