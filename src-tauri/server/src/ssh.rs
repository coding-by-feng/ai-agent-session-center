//! SSH sessions: the parts of `createTerminal`, `detectShellReady` and the relaunch routes that differ for
//! a card on another computer. Nothing here opens a connection; the caller runs the system's own `ssh`.
use std::sync::LazyLock;

use crate::launch_line::{is_js_space, strip_ansi_esc, JS_SPACE};
use crate::shell_words;

/// A stored login (`sshConfig`). The password is never part of it: only a new launch has one.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Login {
    pub host: String,
    pub port: f64,
    pub username: String,
    /// `key` or `password`.
    pub auth_method: String,
    pub key_path: Option<String>,
}

/// `isRemote` in the relaunch routes: any host but the two names of this computer.
pub fn is_remote(host: &str) -> bool {
    !["", "localhost", "127.0.0.1"].contains(&host)
}

/// `isLocal`: no host, or one of this computer's own names and addresses.
pub fn is_this_computer(host: &str) -> bool {
    static NAMES: LazyLock<Vec<String>> = LazyLock::new(own_names);
    host.is_empty() || NAMES.iter().any(|n| n == host)
}

fn own_names() -> Vec<String> {
    let mut names: Vec<String> = ["localhost", "127.0.0.1", "::1", "0.0.0.0"]
        .map(String::from)
        .into();
    if let Ok(h) = nix::unistd::gethostname() {
        let h = h.to_string_lossy().into_owned();
        names.push(format!("{h}.local"));
        names.push(h);
    }
    for a in nix::ifaddrs::getifaddrs().into_iter().flatten() {
        let Some(addr) = a.address else { continue };
        if let Some(v4) = addr.as_sockaddr_in() {
            names.push(v4.ip().to_string());
        } else if let Some(v6) = addr.as_sockaddr_in6() {
            names.push(v6.ip().to_string());
        }
    }
    names
}

/// `userInfo().username`.
pub fn account() -> Option<String> {
    let user = nix::unistd::User::from_uid(nix::unistd::getuid()).ok()??;
    Some(user.name)
}

/// `buildSshArgs` with a PTY.
pub fn args(login: &Login, home: &str) -> Vec<String> {
    let mut out = vec!["-t".to_string()];
    if login.port != 0.0 && login.port != 22.0 {
        out.extend(["-p".into(), login.port.to_string()]);
    }
    if let Some(key) = login.key_path.as_deref().filter(|k| !k.is_empty()) {
        let key = match key.strip_prefix('~') {
            Some(rest) => format!("{home}{rest}"),
            None => key.into(),
        };
        out.extend(["-i".into(), key]);
    }
    out.extend([
        "-o".into(),
        "StrictHostKeyChecking=accept-new".into(),
        format!("{}@{}", login.username, login.host),
    ]);
    out
}

/// `shellEscapeSingleQuote`.
fn sq(text: &str) -> String {
    text.replace('\'', r"'\''")
}

const CLASSIC: &str = r#"export CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN="${CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN:-1}" && "#;

/// `buildLaunchCmd` for a fresh launch on another computer: SSH passes no environment on, so the line
/// enters the folder and exports what a local PTY would have had. `tmux` as `local_tmux_line` takes it.
pub fn launch_line(
    command: &str,
    terminal_id: &str,
    work_dir: &str,
    tmux_session: Option<&str>,
    use_tmux: bool,
    api_key: Option<(&str, &str)>,
    now_ms: u64,
) -> String {
    if let Some(name) = tmux_session {
        return format!("tmux attach -t '{}'", sq(name));
    }
    let key = api_key.map(|(name, key)| format!("export {name}='{}' && ", sq(key)));
    let key = key.unwrap_or_default();
    let inner = format!("{}{CLASSIC}{key}{command}", entering(terminal_id, work_dir));
    match use_tmux {
        true => crate::launch_line::tmux_session_line(&inner, now_ms),
        false => inner,
    }
}

fn entering(terminal_id: &str, work_dir: &str) -> String {
    let (dir, id) = (sq(work_dir), sq(terminal_id));
    format!("cd '{dir}' && export AGENT_MANAGER_TERMINAL_ID='{id}' && ")
}

/// What `launch_line` puts before the command outside tmux, as it is typed. `CLASSIC` has an expansion that the shell
/// must read, so the rest is encoded around it.
pub fn launch_prefix(terminal_id: &str, work_dir: &str, api_key: Option<(&str, &str)>) -> String {
    let key = api_key.map(|(name, key)| format!("export {name}='{}' && ", sq(key)));
    ascii(&entering(terminal_id, work_dir)) + CLASSIC + &ascii(&key.unwrap_or_default())
}

/// Words of quoted text, with nothing a line editor acts on.
fn ascii(line: &str) -> String {
    shell_words::typed(&shell_words::plain(line))
}

/// Who types a relaunch line, which decides how its folder is quoted.
#[derive(Clone, Copy, PartialEq)]
pub enum Quoting {
    /// Resume, reconnect, fork and clone: the folder as it is stored.
    Raw,
    /// A workspace restore.
    Escaped,
    /// An AI popup (`shellEscapeSingle`).
    Popup,
    /// Restart: `~` stays outside the quotes (`cdInto`).
    Home,
}

/// What goes before a relaunch line typed on another computer.
pub fn prefix(terminal_id: &str, working_dir: &str, quoting: Quoting) -> String {
    let id = format!("export AGENT_MANAGER_TERMINAL_ID='{terminal_id}' && ");
    if working_dir.is_empty() {
        return id;
    }
    let cd = match quoting {
        // Node leaves a quote in the folder's name as it is, and the shell runs what follows it.
        Quoting::Raw | Quoting::Escaped => format!("cd '{}'", sq(working_dir)),
        Quoting::Popup => format!("cd '{}'", working_dir.replace('\'', r#"'"'"'"#)),
        Quoting::Home => match (working_dir, working_dir.strip_prefix("~/")) {
            ("~", _) => "cd ~".into(),
            (_, Some(rest)) => format!("cd ~ && cd './{}'", sq(rest)),
            _ => format!("cd '{}'", sq(working_dir)),
        },
    };
    // By itself: the line that follows may be one that cannot be read.
    ascii(&format!("{id}{cd}")) + " && "
}

/// The last `max` UTF-16 units of `buffer`, as `slice(-max)` (a half pair becomes U+FFFD, which no test reads).
fn keep_last(buffer: &mut String, max: usize) {
    let over = buffer.encode_utf16().count().saturating_sub(max);
    if over > 0 {
        let tail: Vec<u16> = buffer.encode_utf16().skip(over).collect();
        *buffer = String::from_utf16_lossy(&tail);
    }
}

static PROMPT_RE: LazyLock<Option<regex::Regex>> =
    LazyLock::new(|| regex::Regex::new(&format!(r"[#$%>]{JS_SPACE}*\z")).ok());

fn ends_in_prompt(line: &str) -> bool {
    PROMPT_RE.as_ref().is_some_and(|r| r.is_match(line))
}

fn last_line(text: &str) -> Option<&str> {
    text.split(['\r', '\n'])
        .rfind(|l| !l.trim_matches(is_js_space).is_empty())
}

/// `detectShellReady`'s test, asked once the output has been quiet for `READY_QUIET_MS`.
#[derive(Default)]
pub struct ReadyWatch {
    buffer: String,
}

pub const READY_QUIET_MS: u64 = 50;
/// When a remote shell that showed no prompt is typed into anyway.
pub const READY_TIMEOUT_MS: u64 = 10_000;
/// The same, a shell on this computer.
pub const LOCAL_READY_TIMEOUT_MS: u64 = 2_000;

impl ReadyWatch {
    pub fn feed(&mut self, data: &str) {
        self.buffer.push_str(data);
        keep_last(&mut self.buffer, 4096);
    }

    pub fn at_prompt(&self) -> bool {
        let text = strip_ansi_esc(&self.buffer);
        let last = last_line(&text).map(|l| l.trim_matches(is_js_space));
        last.is_some_and(|l| l.encode_utf16().count() < 200 && ends_in_prompt(l))
    }
}

/// The password watch of a password login: types it at most twice, and stops at the shell.
#[derive(Default)]
pub struct PasswordWatch {
    buffer: String,
    attempts: u32,
    done: bool,
}

/// How long the watch runs, and the pause before it types.
pub const PASSWORD_WATCH_MS: u64 = 30_000;
pub const PASSWORD_DELAY_MS: u64 = 100;

impl PasswordWatch {
    /// Takes one chunk of output; true when the password is to be typed.
    pub fn feed(&mut self, data: &str) -> bool {
        if self.done {
            return false;
        }
        self.buffer.push_str(data);
        keep_last(&mut self.buffer, 4096);
        let text = strip_ansi_esc(&self.buffer).to_lowercase();
        let mut types = false;
        if text.contains("password:") || text.contains("password for") {
            self.attempts += 1;
            if self.attempts > 2 {
                self.done = true;
                return false;
            }
            types = true;
            self.buffer.clear();
        }
        self.done = text.contains("last login") || ends_in_prompt(last_line(&text).unwrap_or(""));
        types
    }

    pub fn is_done(&self) -> bool {
        self.done
    }
}

/// The login part of `terminalCreateSchema`, for a body whose values are strings: false is Node's 400.
pub fn valid_username(u: &str) -> bool {
    (1..=128).contains(&u.len())
        && u.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
}

/// `noShellMeta(max)`.
pub fn no_shell_meta(text: &str, max: usize) -> bool {
    text.encode_utf16().count() <= max && !text.contains(|c| ";|&$`\\!><()\n\r{}[]".contains(c))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_goes_before_a_line_is_plain() {
        let keys = |t: &str| {
            t.chars()
                .any(|c| !c.is_ascii() || c.is_control() || c == '!')
        };
        for dir in ["/x/\u{15}touch y #", "/x/£!\n\u{1b}#", "~/é\u{3}", "/w/密"] {
            for q in [
                Quoting::Raw,
                Quoting::Escaped,
                Quoting::Popup,
                Quoting::Home,
            ] {
                assert!(!keys(&prefix("term-1", dir, q)), "{dir:?}");
            }
            let line = launch_prefix("term-1", dir, Some(("K", "k\u{3}é'")));
            assert!(!keys(&line), "{line:?}");
            assert!(line.contains(CLASSIC));
        }
        assert_eq!(
            launch_prefix("t", "/w/a b", Some(("K", "k'ey"))) + "claude",
            launch_line("claude", "t", "/w/a b", None, false, Some(("K", "k'ey")), 0)
        );
    }

    #[test]
    fn a_password_is_typed_twice_at_most_and_never_after_the_shell() {
        let mut w = PasswordWatch::default();
        assert!(w.feed("me@h's password: "));
        assert!(w.feed("\r\nPermission denied, please try again.\r\nme@h's password: "));
        assert!(!w.feed("\r\nme@h's password: "));
        assert!(w.is_done());
        let mut w = PasswordWatch::default();
        assert!(!w.feed("Last login: today\r\nbox$ "));
        assert!(!w.feed("[sudo] password for me: "));
    }

    #[test]
    fn a_password_prompt_is_no_shell_prompt() {
        let mut r = ReadyWatch::default();
        r.feed("me@h's password: ");
        assert!(!r.at_prompt());
        r.feed("\r\nWelcome\r\n\x1b[32mbox\x1b[0m % ");
        assert!(r.at_prompt());
        r.feed(&format!("\r\n{}$ ", "x".repeat(200)));
        assert!(!r.at_prompt());
    }

    #[test]
    fn the_login_becomes_one_argument_each() {
        let login = Login {
            host: "box".into(),
            port: 2222.0,
            username: "me".into(),
            auth_method: "key".into(),
            key_path: Some("~/.ssh/id".into()),
        };
        let want = "-t -p 2222 -i /h/.ssh/id -o StrictHostKeyChecking=accept-new me@box";
        assert_eq!(args(&login, "/h").join(" "), want);
    }

    #[test]
    fn each_relaunch_quotes_its_folder_as_node_does() {
        let cd = |dir: &str, q| {
            let all = prefix("t", dir, q);
            all["export AGENT_MANAGER_TERMINAL_ID='t' && ".len()..].to_string()
        };
        assert_eq!(cd("/a'b", Quoting::Raw), r"cd '/a'\''b' && ");
        assert_eq!(cd("/a'b", Quoting::Escaped), r"cd '/a'\''b' && ");
        assert_eq!(cd("/a'b", Quoting::Popup), r#"cd '/a'"'"'b' && "#);
        assert_eq!(cd("~/a'b", Quoting::Home), r"cd ~ && cd './a'\''b' && ");
        assert_eq!(cd("~", Quoting::Home), "cd ~ && ");
        assert_eq!(cd("~", Quoting::Raw), "cd '~' && ");
        assert_eq!(cd("", Quoting::Home), "");
        assert_eq!(
            cd("/é", Quoting::Escaped),
            "cd \"$(printf '/\\303\\251')\" && "
        );
    }

    #[test]
    fn this_computer_knows_its_own_names() {
        assert!(
            is_this_computer("") && is_this_computer("::1") && !is_this_computer("box.example")
        );
        assert!(is_remote("::1") && !is_remote("127.0.0.1"));
    }
}
